package orchescala.engine.rest

import com.sun.net.httpserver.HttpServer
import sttp.capabilities.zio.ZioStreams
import sttp.client3.*
import zio.*
import zio.test.*

import java.net.{InetSocketAddress, ServerSocket}
import java.util.concurrent.ConcurrentLinkedQueue
import scala.concurrent.duration as scalaDuration
import scala.jdk.CollectionConverters.*
import scala.util.Using

/** The shared backend against a real HTTP server - what the stubs of the other tests cannot show. */
object HttpClientProviderSpec extends ZIOSpecDefault:

  private val headers = ConcurrentLinkedQueue[Map[String, String]]()

  private lazy val server =
    val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    server.createContext(
      "/",
      exchange =>
        headers.add(exchange.getRequestHeaders.asScala.map((k, v) => k.toLowerCase -> v.asScala.mkString(",")).toMap)
        val path = exchange.getRequestURI.getPath
        if path == "/slow" then Thread.sleep(3000)
        val body = (if path == "/big" then "x" * 100000 else s"hello $path").getBytes
        exchange.sendResponseHeaders(if path == "/error" then 500 else 200, body.length)
        exchange.getResponseBody.write(body)
        exchange.close()
    )
    server.setExecutor(java.util.concurrent.Executors.newCachedThreadPool())
    server.start()
    server

  private def url(path: String) = uri"http://127.0.0.1:${server.getAddress.getPort}".withWholePath(path.stripPrefix("/"))

  private def send[T](request: Request[T, ZioStreams & sttp.capabilities.Effect[Task]]) =
    ZIO.serviceWithZIO[SttpClientBackend](request.send(_)).provideLayer(HttpClientProvider.live)

  def spec = suite("HttpClientProvider")(
    test("sends a request and reads the answer - also an error status") {
      for
        ok    <- send(basicRequest.get(url("/ping")))
        error <- send(basicRequest.get(url("/error")))
      yield assertTrue(ok.body == Right("hello /ping"), error.code.code == 500)
    },
    test("HTTP/1.1 only: no `Upgrade: h2c` on a plain http request") {
      for _ <- send(basicRequest.get(url("/upgrade")))
      yield assertTrue(headers.asScala.forall(h => !h.contains("upgrade")))
    },
    test("the readTimeout of the request ends a call that gets no answer") {
      for result <- send(basicRequest.get(url("/slow")).readTimeout(scalaDuration.Duration(500, "millis"))).exit
      yield assertTrue(result match
        case Exit.Failure(cause) => cause.failureOption.exists(_.isInstanceOf[SttpClientException.ReadException])
        case _                   => false)
    },
    test("a server that is not there is a ConnectException") {
      val port = Using(ServerSocket(0))(_.getLocalPort).get
      for result <- send(basicRequest.get(uri"http://127.0.0.1:$port/")).exit
      yield assertTrue(result match
        case Exit.Failure(cause) => cause.failureOption.exists(_.isInstanceOf[SttpClientException.ConnectException])
        case _                   => false)
    },
    test("streams an answer, as the gateway passes the UI of the apps through") {
      for response <- send(
                        basicRequest.get(url("/big")).response(asStreamAlways(ZioStreams)(_.runCount))
                      )
      yield assertTrue(response.body == 100000L)
    },
    test("its threads are daemon threads - they do not keep a JVM alive") {
      for _ <- send(basicRequest.get(url("/threads")))
      yield
        val threads = Thread.getAllStackTraces.keySet.asScala.filter(_.getName.startsWith("sttp-http-client-"))
        assertTrue(threads.nonEmpty, threads.forall(_.isDaemon))
    }
  ) @@ TestAspect.withLiveClock @@ TestAspect.sequential
end HttpClientProviderSpec
