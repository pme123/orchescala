package orchescala.helper.dev.update.merge

import munit.FunSuite

class ServicePlannerNamesTest extends FunSuite:

  private val content =
    """package acme.crm.domain
      |
      |/** The etag of the mocks. */
      |lazy val etagHeaderMock = Map(
      |  "ETag" -> "1"
      |)
      |
      |given codec: InOutCodec[Etag] = deriveInOutCodec
      |
      |type Etag = String
      |
      |case class Location(
      |    url: String
      |)
      |
      |object Location:
      |  lazy val example = Location("/clients/1")
      |end Location
      |
      |def locationMock(id: Long) = s"/clients/$id"
      |""".stripMargin

  test("what a file defines without indent: values, a named given, types, objects and classes"):
    assertEquals(
      ServicePlanner.topLevelNames(content),
      Seq("etagHeaderMock", "codec", "Etag", "Location", "Location", "locationMock")
    )

  test("a file without some of its definitions: each with its comment, its body and what closes it"):
    assertEquals(
      ServicePlanner.without(content, Set("etagHeaderMock", "Location", "Etag")),
      """package acme.crm.domain
        |
        |given codec: InOutCodec[Etag] = deriveInOutCodec
        |
        |def locationMock(id: Long) = s"/clients/$id"
        |""".stripMargin
    )
    assertEquals(ServicePlanner.without(content, Set.empty), content)
end ServicePlannerNamesTest
