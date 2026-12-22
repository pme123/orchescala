package orchescala.engine.rest

import orchescala.engine.EngineRuntime
import sttp.capabilities.zio.ZioStreams
import sttp.client3.SttpBackend
import sttp.client3.httpclient.zio.HttpClientZioBackend
import zio.{Task, Unsafe, ZIO, ZLayer}

import java.net.http.HttpClient
import java.time.Duration
import java.util.concurrent.{ExecutorService, Executors}
import java.util.concurrent.atomic.AtomicInteger

// streams (the gateway passes the UI of the apps through), no web sockets - and ZIO cannot have a
// service of an intersection type (ZioStreams & WebSockets)
type SttpClientBackend = SttpBackend[Task, ZioStreams]

/** The HTTP client of everything that uses sttp: the C8 engine services (all gateway calls to the
  * cluster), token flows, worker forwarding and the service calls of the workers.
  *
  * It is the `java.net.http.HttpClient` of the JDK - no Netty, no other library to keep up to date.
  * Timeouts: 30 seconds to connect; each request sets its own `readTimeout` (sttp's default is 1
  * minute), which is the time until the response headers arrive.
  */
object HttpClientProvider:

  val connectTimeout: Duration = Duration.ofSeconds(30)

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

  // The threads that send the requests and read the responses. Daemon threads: they must not keep
  // a test JVM alive after the tests finished - the application itself is kept alive by its main thread.
  private lazy val executor: ExecutorService =
    val count = AtomicInteger(0)
    Executors.newCachedThreadPool: (runnable: Runnable) =>
      val thread = Thread(runnable, s"sttp-http-client-${count.incrementAndGet()}")
      thread.setDaemon(true)
      thread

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
          .executor(executor)
          .build()

  lazy val createBackend: ZIO[Any, Throwable, SttpClientBackend] =
    ZIO.logInfo("Creating STTP client backend using shared HTTP client") *>
      ZIO.attempt:
        HttpClientZioBackend.usingClient(sharedHttpClient)

  // Keep the layer for compatibility
  lazy val live: ZLayer[Any, Throwable, SttpClientBackend] = ZLayer
    .succeed(cachedBackend)

end HttpClientProvider
