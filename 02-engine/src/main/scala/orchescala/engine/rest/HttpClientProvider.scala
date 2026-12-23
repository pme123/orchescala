package orchescala.engine.rest

import orchescala.engine.EngineRuntime
import sttp.capabilities.Effect
import sttp.capabilities.zio.ZioStreams
import sttp.client3.{DelegateSttpBackend, Request, Response, SttpBackend, SttpClientException}
import sttp.client3.httpclient.zio.HttpClientZioBackend
import zio.{Semaphore, Task, Unsafe, ZIO, ZLayer}

import java.net.http.HttpClient
import java.time.Duration
import java.util.concurrent.{ConcurrentHashMap, LinkedBlockingQueue, ThreadPoolExecutor, TimeUnit, TimeoutException}
import java.util.concurrent.atomic.AtomicInteger
import scala.concurrent.duration.FiniteDuration

// streams (the gateway passes the UI of the apps through), no web sockets - and ZIO cannot have a
// service of an intersection type (ZioStreams & WebSockets)
type SttpClientBackend = SttpBackend[Task, ZioStreams]

/** The HTTP client of everything that uses sttp: the C8 engine services (all gateway calls to the
  * cluster), token flows, worker forwarding and the service calls of the workers.
  *
  * It is the `java.net.http.HttpClient` of the JDK - no Netty, no other library to keep up to date.
  * The requests are asynchronous (`sendAsync`): waiting for an answer holds no thread.
  *
  *   - Timeouts: 30 seconds to connect; each request sets its own `readTimeout` (sttp's default is 1
  *     minute), which is the time for the whole answer. The JDK client alone stops counting at the
  *     response headers: an answer that gets stuck after them would never end.
  *   - At most `maxRequestsPerHost` requests to one host at the same time - more wait for a free one.
  *     The JDK client has no such limit: it would open a connection for each of them.
  *   - No proxy, also if the JVM has one (`-Dhttp.proxyHost`): the calls go to internal systems.
  */
object HttpClientProvider:

  val connectTimeout: Duration = Duration.ofSeconds(30)
  val maxRequestsPerHost: Int  = 100
  // the threads that hand over the answers - they never wait for a server, so 2 are enough: with 2 or
  // 18 of them 1000 requests at the same time took equally long (the old client had 1 I/O thread)
  val threads: Int             = 2

  // A shared, cached instance of the backend
  lazy val cachedBackend: SttpClientBackend = Unsafe.unsafe:
    implicit unsafe =>
      EngineRuntime.zioRuntime.unsafe.run(createBackend.provideLayer(EngineRuntime.logger)).getOrThrow()

  // A shared, cached instance of the underlying HttpClient
  private lazy val sharedHttpClient: HttpClient =
    val client = Unsafe.unsafe:
      implicit unsafe =>
        EngineRuntime.zioRuntime.unsafe.run(createHttpClient.provideLayer(EngineRuntime.logger)).getOrThrow()
    // Closed on JVM exit only - closing the globally cached client at the end of each ZIO scope
    // would break later simulations in the same JVM.
    java.lang.Runtime.getRuntime.addShutdownHook(new Thread(() =>
      Unsafe.unsafe:
        implicit unsafe =>
          val _ = EngineRuntime.zioRuntime.unsafe.run(
            (cachedBackend.close() *> ZIO.attempt(client.shutdownNow()) *> ZIO.attempt(executor.shutdownNow()))
              .catchAll(ex => ZIO.logError(s"Error closing HTTP client.\n$ex"))
              .zipLeft(ZIO.logInfo("HTTP client closed via shutdown hook"))
              .provideLayer(EngineRuntime.logger)
          )
    ))
    client

  // The threads that hand over the answers - a fixed number: the JDK's default pool grows with
  // every answer that arrives at the same time. Daemon threads: they must not keep a test JVM alive
  // after the tests finished - the application itself is kept alive by its main thread.
  private[rest] lazy val executor: ThreadPoolExecutor =
    val count = AtomicInteger(0)
    ThreadPoolExecutor(
      threads,
      threads,
      60,
      TimeUnit.SECONDS,
      LinkedBlockingQueue[Runnable](),
      (runnable: Runnable) =>
        val thread = Thread(runnable, s"sttp-http-client-${count.incrementAndGet()}")
        thread.setDaemon(true)
        thread
    )

  private lazy val createHttpClient: ZIO[Any, Throwable, HttpClient] =
    ZIO.logInfo("Creating shared HttpClient") *>
      ZIO.attempt:
        HttpClient
          .newBuilder()
          // HTTP/1.1 only: with HTTP/2 the client sends an `Upgrade: h2c` on every plain http request,
          // which some servers and proxies refuse
          .version(HttpClient.Version.HTTP_1_1)
          .connectTimeout(connectTimeout)
          // sttp follows redirects itself (followRedirects of the request)
          .followRedirects(HttpClient.Redirect.NEVER)
          .proxy(HttpClient.Builder.NO_PROXY)
          .executor(executor)
          .build()

  lazy val createBackend: ZIO[Any, Throwable, SttpClientBackend] =
    ZIO.logInfo("Creating STTP client backend using shared HTTP client") *>
      ZIO.attempt:
        PerHostLimit(FullTimeout(HttpClientZioBackend.usingClient(sharedHttpClient)), maxRequestsPerHost)

  // Keep the layer for compatibility
  lazy val live: ZLayer[Any, Throwable, SttpClientBackend] = ZLayer
    .succeed(cachedBackend)

  /** At most `max` requests to one host (scheme and port) at the same time; more wait for their turn.
    * A redirect counts for the host of the request, not for the one it leads to. The time a request waits
    * does not count for its `readTimeout`. A stream that is read after `send` (`asStreamUnsafe`) counts
    * until the headers only, for the limit and the timeout.
    */
  private[rest] final class PerHostLimit(delegate: SttpClientBackend, max: Int)
      extends DelegateSttpBackend[Task, ZioStreams](delegate):
    private val limits = ConcurrentHashMap[String, Semaphore]()

    override def send[T, R >: ZioStreams & Effect[Task]](request: Request[T, R]): Task[Response[T]] =
      val uri       = request.uri
      val host      = s"${uri.scheme.getOrElse("")}://${uri.host.getOrElse("").toLowerCase}:${uri.port.getOrElse("")}"
      val semaphore = limits.computeIfAbsent(host, _ => Unsafe.unsafe(implicit unsafe => Semaphore.unsafe.make(max)))
      semaphore.withPermit(delegate.send(request))
  end PerHostLimit

  /** The `readTimeout` counts until the answer is read, and a header the JDK refuses is a normal error.
    * The JDK sends headers as ASCII: a value with an umlaut arrives with a `?` - so there is a warning.
    */
  private[rest] final class FullTimeout(delegate: SttpClientBackend)
      extends DelegateSttpBackend[Task, ZioStreams](delegate):

    override def send[T, R >: ZioStreams & Effect[Task]](request: Request[T, R]): Task[Response[T]] =
      val response = delegate
        .send(request)
        .catchSomeDefect:
          case ex: IllegalArgumentException if Option(ex.getMessage).exists(_.contains("header")) =>
            // without the message of the JDK: it has the value, which can be a token
            ZIO.fail(IllegalArgumentException(
              s"The HTTP client refuses a header of the request - a reserved name, e.g. Host, or a character that is not allowed: ${request.headers.map(_.name).mkString(", ")}"
            ))
          case ex: IllegalArgumentException                                                       =>
            ZIO.fail(ex)
      val notAscii = request.headers.filter(_.value.exists(_ > 127)).map(_.name)
      ZIO
        .logWarning(s"Characters that are not ASCII arrive as '?' in the header: ${notAscii.mkString(", ")}")
        .when(notAscii.nonEmpty) *>
        (request.options.readTimeout match
          case timeout: FiniteDuration =>
            response.timeoutFail(
              SttpClientException.TimeoutException(request, TimeoutException(s"No complete answer within $timeout"))
            )(zio.Duration.fromScala(timeout))
          case _                       => response)
  end FullTimeout

end HttpClientProvider
