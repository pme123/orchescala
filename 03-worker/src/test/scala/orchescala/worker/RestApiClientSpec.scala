package orchescala.worker

import orchescala.domain.*
import orchescala.worker.WorkerError.*
import zio.test.*
import zio.test.Assertion.*
import zio.test.TestAspect.*

object RestApiClientSpec extends ZIOSpecDefault with RestApiClient:

  type ServiceOut = NoOutput

  case class MyClass(value: Int = 12)
  object MyClass:
    given InOutCodec[MyClass] = deriveInOutCodec

  private lazy val request = sttp.client3.basicRequest.get(sttp.client3.UriContext(StringContext("http://service/x")).uri())

  def spec = suite("RestApiClientTest")(
    test("_remoteServiceMock goes along as header (Base64 of the JSON)") {
      val mock = Json.obj("respStatus" -> Json.fromInt(404), "respBody" -> Json.obj("ä" -> Json.Null))
      val req  = RestApiClient.withRemoteServiceMock(request, Some(mock))
      val sent = req.header(RestApiClient.remoteServiceMockHeader)
        .map(v => String(java.util.Base64.getDecoder.decode(v), "UTF-8"))
      assertTrue(
        sent.contains("""{"respStatus":404,"respBody":{"ä":null}}"""),
        req.header(RestApiClient.remoteServiceMockStatusHeader).contains("404"),
        req.header(RestApiClient.remoteServiceMockBodyHeader)
          .map(v => String(java.util.Base64.getDecoder.decode(v), "UTF-8"))
          .contains("""{"ä":null}""")
      )
    },
    test("without _remoteServiceMock no header") {
      assertTrue(
        RestApiClient.withRemoteServiceMock(request, None)
          .header(RestApiClient.remoteServiceMockHeader).isEmpty
      )
    },
    test("NoOutput") {
      assertZIO(decodeResponse[ServiceOut](""))(
        equalTo(NoOutput())
      )
    },

    test("NoOutput OK") {
      assertZIO(decodeResponse[ServiceOut]("OK"))(
        equalTo(NoOutput())
      )
    },

    test("Seq OK") {
      assertZIO(decodeResponse[Seq[String]]("[\"hello\"]"))(
        equalTo(Seq("hello"))
      )
    },

    test("Bad body OK") {
      assertZIO(decodeResponse[MyClass]("OK").flip)(
        equalTo(
            ServiceBadBodyError(
              errorMsg =
                """Problem creating body from response.
                  |NonEmptyList(ParsingFailure: expected json value got 'OK' (line 1, column 1))
                  |--- Details ---
                  |BODY: OK""".stripMargin // the details go into the incident, not into the log
            )
          )

      )
    },

    test("no NoOutput") {
      assertZIO(decodeResponse[String]("").flip)(
        equalTo(
          ServiceBadBodyError(
            "There is no body in the response and the ServiceOut is neither NoOutput nor Option (Class is class java.lang.String)."
          )
        )
      )
    },

    test("with Output") {
      assertZIO(decodeResponse[MyClass]("{ \"value\": 12}"))(
        equalTo(MyClass())
      )
    },

    test("with optional Output") {
      assertZIO(decodeResponse[Option[MyClass]](""))(
        equalTo(None)
      )
    },

    test("hasNoOutput") {
      assertTrue(hasNoOutput[NoOutput]())
    },

    test("hasNoOutput false") {
      assertTrue(!(hasNoOutput[String]()))
    }
  ) @@ sequential

end RestApiClientSpec