package orchescala.helper.dev.update.merge

import munit.FunSuite

class ServiceExamplesTest extends FunSuite:

  private def service(serviceOut: String, objects: String, mock: String, minimal: String) =
    s"""package acme.crm.domain
       |package rules.v1
       |
       |object CreateRule extends RulesV1:
       |
       |  final val topicName = "acme-crm-rules-v1-createRule"
       |
       |  type ServiceIn = RuleList
       |  type ServiceOut = $serviceOut
       |
       |  case class In(id: String)
       |
       |$objects
       |
       |  lazy val example =
       |    serviceTask(
       |      in = In.example,
       |      out = Out.example,
       |      ServiceOut.$mock,
       |      ServiceIn.example
       |    )
       |
       |  lazy val exampleMinimal =
       |    serviceTask(
       |      in = In.exampleMinimal,
       |      out = Out.exampleMinimal,
       |      ServiceOut.$minimal,
       |      ServiceIn.exampleMinimal
       |    )
       |end CreateRule
       |""".stripMargin

  private val ofCode =
    """  object ServiceIn:
      |    lazy val example        = RuleList.example
      |    lazy val exampleMinimal = RuleList.exampleMinimal
      |
      |  object ServiceOut:
      |    lazy val example        = Option(RuleResponse.example)
      |    lazy val exampleMinimal = Option(RuleResponse.exampleMinimal)
      |    lazy val mock201        = MockedServiceResponse.success201(example, locationHeaderMock)
      |    lazy val mock200        = MockedServiceResponse.success201(exampleMinimal, locationHeaderMock)
      |  end ServiceOut""".stripMargin

  private def ofSpec(example: String) =
    s"""  object ServiceIn:
       |    lazy val example: ServiceIn = RuleList.example
       |    lazy val exampleMinimal: ServiceIn = RuleList.exampleMinimal
       |  end ServiceIn
       |
       |  object ServiceOut:
       |    lazy val example: ServiceOut = $example
       |    lazy val exampleMinimal: ServiceOut = None
       |    lazy val mock: MockedServiceResponse[ServiceOut] =
       |      MockedServiceResponse.success(200, example)
       |    lazy val mockMinimal: MockedServiceResponse[ServiceOut] =
       |      MockedServiceResponse.success(200, exampleMinimal)
       |  end ServiceOut""".stripMargin

  private val code = service("Option[RuleResponse]", ofCode, "mock201", "mock200")

  test("the same bodies: examples and mocks of the code stay - nothing to merge"):
    val spec = service("Option[RuleResponse]", ofSpec("Some(RuleResponse.example)"), "mock", "mockMinimal")
    assertEquals(ServiceExamples.keep(code, spec), code)
    assertEquals(ScalaMerge.merge(code, ServiceExamples.keep(code, spec)).text, code)

  test("another body of the response: its example and mock are the export's, the request's stay"):
    val spec = service("Rule", ofSpec("Rule.example"), "mock", "mockMinimal")
    val kept = ServiceExamples.keep(code, spec)
    assert(kept.contains("lazy val example: ServiceOut = Rule.example"), kept)
    assert(kept.contains("      ServiceOut.mock,\n"), kept)
    assert(kept.contains("    lazy val example        = RuleList.example"), kept)
    assert(!kept.contains("lazy val example: ServiceIn"), kept)

  test("no ServiceTask: the export as it is"):
    val spec = "object Client:\n  lazy val example = Client(\"a\")\n"
    assertEquals(ServiceExamples.keep("object Client:\n  lazy val example = Client(\"b\")\n", spec), spec)
end ServiceExamplesTest
