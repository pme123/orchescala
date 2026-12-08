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

  private val oldTrait =
    """package acme.crm.domain.rules.v1
      |
      |object RulesV1:
      |
      |  final val serviceLabel = "Rules - X.1"
      |  val description        =
      |    Some(QQQ**Product:** X.1
      |           |
      |           |Reads the rules.
      |           |QQQ.stripMargin)
      |end RulesV1
      |
      |trait RulesV1
      |    extends CompanyBpmnServiceTaskDsl:
      |  final val serviceLabel = RulesV1.serviceLabel
      |  val serviceVersion     = "1.6.0"
      |end RulesV1
      |""".stripMargin.replace("QQQ", "\"\"\"")

  private def newTrait(version: String) =
    s"""package acme.crm.domain.rules.v1
       |
       |object RulesV1:
       |
       |  final val serviceVersion = "$version"
       |  final val serviceLabel = "Rules - X.1"
       |
       |  val description: String =
       |    QQQ**Product:** X.1
       |      |
       |      |Reads the rules.
       |      |QQQ.stripMargin
       |  val externalDoc = ""
       |  val externalUrl = ""
       |
       |trait RulesV1
       |  extends CompanyBpmnServiceTaskDsl:
       |  final val serviceLabel = RulesV1.serviceLabel
       |  val serviceVersion = RulesV1.serviceVersion
       |  lazy val description = RulesV1.description
       |end RulesV1
       |""".stripMargin.replace("QQQ", "\"\"\"")

  test("the super trait of an API with the same values: the code stays - also in its older form"):
    assertEquals(ServiceExamples.keep(oldTrait, newTrait("1.6.0")), oldTrait)

  test("the super trait of an API with another version: the export's"):
    assertEquals(ServiceExamples.keep(oldTrait, newTrait("1.7.0")), newTrait("1.7.0"))

  test("the super trait of an API with the same values and more in the file: the export's - what is new there is merged"):
    val more = newTrait("1.6.0") + "\ncase class Rule(id: Long)\n"
    assertEquals(ServiceExamples.keep(oldTrait, more), more)
    assertEquals(ServiceExamples.keep(oldTrait + "\ntype RuleId = Long\n", newTrait("1.6.0")), newTrait("1.6.0"))

  private def enumTask(types: String, task: String, minimal: String) =
    s"""object PutRule extends RulesV1:
       |
       |$types
       |
       |  lazy val example =
       |    serviceTask(
       |$task
       |
       |  lazy val exampleMinimal =
       |    serviceTask(
       |$minimal
       |end PutRule
       |""".stripMargin

  private val codeTypes   = "  type ServiceIn  = In\n  type ServiceOut = NoOutput"
  private val exportTypes = "  type ServiceIn = In\n  type ServiceOut = NoOutput"
  private val codeTask    =
    """      in = In.Create.example.asInstanceOf[In],
      |      out = NoOutput(),
      |      ServiceOut.mock,
      |      ServiceIn.example
      |    ).withEnumInExamples(In.Update.example, In.Remove.example)""".stripMargin
  private val codeMinimal =
    """      in = In.Create.exampleMinimal,
      |      out = NoOutput(),
      |      ServiceOut.mockMinimal,
      |      ServiceIn.exampleMinimal
      |    )""".stripMargin
  private def exportTask(minimal: String, more: String) =
    s"""      in = In.example$minimal,
       |      out = NoOutput(),
       |      ServiceOut.mock$minimal,
       |      ServiceIn.example$minimal
       |    ).withEnumInExample(In.Update.example$minimal).withEnumInExample(In.Remove.example$minimal)$more""".stripMargin

  test("example and exampleMinimal of the service stay as the code writes them - also with aligned types"):
    val code = enumTask(codeTypes, codeTask, codeMinimal)
    val kept = ServiceExamples.keep(code, enumTask(exportTypes, exportTask("", ""), exportTask("Minimal", "")))
    assertEquals(kept, enumTask(exportTypes, codeTask, codeMinimal))

  test("the export names a case the code does not: its example and exampleMinimal"):
    val code   = enumTask(codeTypes, codeTask, codeMinimal)
    val exported = enumTask(exportTypes, exportTask("", ".withEnumInExample(In.Archive.example)"), exportTask("Minimal", ".withEnumInExample(In.Archive.exampleMinimal)"))
    assertEquals(ServiceExamples.keep(code, exported), exported)
end ServiceExamplesTest
