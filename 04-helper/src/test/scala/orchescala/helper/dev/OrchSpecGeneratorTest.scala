package orchescala.helper.dev

import orchescala.domain.BpmnProcessType
import orchescala.helper.dev.update.*

class OrchSpecGeneratorTest extends munit.FunSuite:

  lazy val scalaExport =
    os.read(os.pwd / "04-helper" / "src" / "test" / "resources" / "orchSpec" / "kundenkontakt-scala.scala")
  lazy val files  = OrchSpecExport.parse(scalaExport)

  test("parse splits the export into its files"):
    assertEquals(
      files.map(f => f.path.last -> f.insert),
      Seq("KundenkontaktDokumentieren.scala" -> true, "CreateContactNote.scala" -> false)
    )
    assert(files(1).content.startsWith("package acme.addresschange.domain.kundenkontaktDokumentieren.v1"))
    assert(files(1).content.endsWith("end CreateContactNote\n"))

  test("parse drops the section headers"):
    val withSections =
      s"""// ${"═" * 72}
         |// Gemeinsame Klassen
         |// ${"═" * 72}
         |
         |// ${"─" * 72}
         |// 01-domain/src/main/scala/a/b/domain/proc/v1/schema/Foo.scala
         |// ${"─" * 72}
         |
         |package a.b.domain.proc.v1.schema
         |
         |enum Foo:
         |  case x
         |
         |// ${"═" * 72}
         |// Ereignis-Subprozess «Cancel»
         |// ${"═" * 72}
         |
         |// ${"─" * 72}
         |// 01-domain/src/main/scala/a/b/domain/proc/v1/CancelSE.scala
         |// ${"─" * 72}
         |
         |package a.b.domain.proc.v1
         |""".stripMargin
    val parsed       = OrchSpecExport.parse(withSections)
    assertEquals(parsed.map(_.content), Seq("package a.b.domain.proc.v1.schema\n\nenum Foo:\n  case x\n", "package a.b.domain.proc.v1\n"))
    assertEquals(OrchSpecExport.processDir(parsed), os.rel / "01-domain" / "src" / "main" / "scala" / "a" / "b" / "domain" / "proc" / "v1")

  test("interaction"):
    assertEquals(OrchSpecExport.interaction(files(1).content), Some("CreateContactNote" -> "CustomTask"))

  test("interaction - In and Out as another type (alias) with deviating example values"):
    val content =
      """package acme.demo.domain.orderCard.v1
        |
        |object PostProcessCardUT extends CompanyBpmnUserTaskDsl:
        |
        |  val name = "PostprocessKUBETask"
        |  val descr: String = ""
        |
        |  type In = OrderCardUT.In
        |
        |  type Out = PostProcessOrderUT.Out
        |
        |  lazy val example = userTask(
        |    OrderCardUT.In.example.copy(clientKeyIsIdentityOk = false),
        |    PostProcessOrderUT.Out.example
        |  )
        |end PostProcessCardUT
        |""".stripMargin
    assertEquals(OrchSpecExport.interaction(content), Some("PostProcessCardUT" -> "UserTask"))
    assertEquals(OrchSpecExport.differences(content, content), Seq.empty)

  test("workers only for the custom tasks of the process - not for user tasks, signals, messages"):
    val interactions = Seq(
      ("PrepareOrderCard", "CustomTask", Some("acme-product-orderCard-PrepareOrderCard")),
      ("CreateAllPoa", "CustomTask", Some("acme-product-orderCardV1-CreateAllPoaStatus90")),
      ("ApproveOrder", "UserTask", None),
      ("WaitForPreview", "SignalEvent", None),
      ("CardDelivered", "MessageEvent", None),
      // a worker of another project - exists there already
      ("AdjustProcessVariables", "CustomTask", Some("acme-addresschange-addressChangeV1-AdjustProcessVariables"))
    )
    assertEquals(
      OrchSpecExport.workerNames(interactions, "acme-product-orderCard"),
      Seq("PrepareOrderCard", "CreateAllPoa")
    )

  test("a custom task of another project is foreign - neither domain object nor worker"):
    def task(topic: String) = s"object T extends CompanyBpmnCustomTaskDsl:\n  val topicName = \"$topic\"\n"
    val processId = "acme-product-orderCard"
    assert(!OrchSpecExport.isForeign(task("acme-product-orderCard-PrepareOrderCard"), processId))
    assert(!OrchSpecExport.isForeign(task("acme-product-orderCardV1-CreateAllPoaStatus90"), processId))
    assert(OrchSpecExport.isForeign(task("acme-addresschange-addressChangeV1-AdjustProcessVariables"), processId))
    // the others decides the export of Orch Spec (with the catalog) - and plain classes are always own
    assert(!OrchSpecExport.isForeign("object X extends CompanyBpmnUserTaskDsl:\n  val name = \"T\"\n", processId))
    assert(!OrchSpecExport.isForeign("case class Address(street: String)\n", processId))

  test("topicName of a worker object"):
    val content = "object Check extends CompanyBpmnCustomTaskDsl:\n  val topicName     = \"acme-product-orderCard-Check\"\n"
    assertEquals(OrchSpecExport.topicName(content), Some("acme-product-orderCard-Check"))
    assertEquals(OrchSpecExport.topicName("object X extends CompanyBpmnUserTaskDsl:\n  val name = \"T\"\n"), None)

  test("processId takes the executable process"):
    val bpmn =
      """<bpmn:process id="other" isExecutable="false"></bpmn:process>
        |<bpmn:process id="acme-addresschange-kundenkontaktDokumentierenV1" name="x" isExecutable="true">""".stripMargin
    assertEquals(OrchSpecExport.processId(bpmn), Some("acme-addresschange-kundenkontaktDokumentierenV1"))

  test("withImport adds the import after the package"):
    assertEquals(
      OrchSpecExport.withImport("package a.b\n\nobject X\n", "import a.b.schema.*"),
      "package a.b\n\nimport a.b.schema.*\n\nobject X\n"
    )

  lazy val processObject = OrchSpecProcessObject(
    "acme.addresschange.domain.kundenkontaktDokumentieren.v1",
    "KundenkontaktDokumentieren",
    "acme-addresschange-kundenkontaktDokumentierenV1",
    files.head.content
  )

  test("process object - imports, name and examples"):
    val content = processObject.content
    assert(content.startsWith("package acme.addresschange.domain\npackage kundenkontaktDokumentieren.v1\n\nimport io.github.iltotore.iron.*\n"))
    assert(content.contains("import acme.graviton.domain.work.v1.PostWorkActivity\n"))
    assert(content.contains("object KundenkontaktDokumentieren extends CompanyBpmnProcessDsl:"))
    assert(content.contains("""  val processName = "acme-addresschange-kundenkontaktDokumentierenV1""""))
    assert(content.contains("    InitIn.exampleMinimal\n  )\nend KundenkontaktDokumentieren\n"))
    assert(!content.contains("// in object"))
    assert(processObject.hasInitIn)

  test("process object - In gets the inConfig"):
    assert(processObject.content.contains(
      """      shabNumber: Option[String],
        |      inConfig: Option[InConfig] = None
        |  ) extends WithConfig[InConfig]:
        |    lazy val defaultConfig = InConfig()
        |  end In
        |
        |  object In:""".stripMargin
    ))

  test("process object - the examples of In leave the inConfig at its default None"):
    assert(processObject.content.contains("      shabNumber = Some(\"Beispiel\")\n    )"), processObject.content)
    assert(!processObject.content.contains("inConfig = None\n"), processObject.content)
    val empty = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", "")
    assert(empty.content.contains("    lazy val example = In()"))

  test("process object - Out is added if missing"):
    assert(processObject.content.contains("  case class Out()\n"))
    assert(!processObject.content.contains("  case class InitIn()"))

  test("process object - without export block"):
    val empty = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", "")
    assert(empty.content.contains("  ) extends WithConfig[InConfig]:"))
    assert(empty.content.contains("  case class InConfig()"))
    assert(empty.content.contains("  case class InitIn()"))
    assert(!empty.hasInitIn)

  test("process object - enum In gets the inConfig in each case"):
    val block =
      """// in object Proc einfügen
        |
        |  enum In:
        |    def clientKey: Long
        |
        |    case Standard(
        |        clientKey: Long,
        |        amount: Int
        |    )
        |    case Empty
        |  end In
        |
        |  object In:
        |    given ApiSchema[In]  = deriveApiSchema
        |    given InOutCodec[In] = deriveInOutCodec
        |
        |    lazy val example = In.Empty
        |  end In""".stripMargin
    val obj   = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block)
    assert(obj.content.contains(
      """  enum In extends WithConfig[InConfig]:
        |    lazy val defaultConfig = InConfig()
        |
        |    def clientKey: Long
        |
        |    case Standard(
        |        clientKey: Long,
        |        amount: Int,
        |        inConfig: Option[InConfig] = None
        |    )
        |    case Empty(
        |        inConfig: Option[InConfig] = None
        |    )
        |  end In""".stripMargin
    ), obj.content)
    assert(obj.content.contains("    lazy val example = In.Empty()\n"))
    assert(obj.content.contains("    In.example,\n    Out.exampleMinimal,"))
    assertEquals(obj.warnings, Seq.empty)

  test("process object - enum In: a multi-line @description of a shared def gets no inConfig"):
    val q     = "\"\"\""
    val block =
      s"""// in object Proc einfügen
        |
        |  enum In:
        |    def contractType: String
        |    @description(
        |      s${q}Kind of contract.
        |        |Default is `NOT-SET`
        |        |${q}.stripMargin
        |    )
        |    def processInstanceId: Option[String]
        |
        |    case Standard(
        |        contractType: String,
        |        processInstanceId: Option[String]
        |    )
        |  end In
        |
        |  object In:
        |    given ApiSchema[In]  = deriveApiSchema
        |    given InOutCodec[In] = deriveInOutCodec
        |
        |    lazy val example = In.Standard("a", None)
        |  end In""".stripMargin
    val obj   = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block)
    assert(obj.content.contains(
      s"""        |        |${q}.stripMargin
        |    )
        |    def processInstanceId: Option[String]
        |
        |    case Standard(
        |        contractType: String,
        |        processInstanceId: Option[String],
        |        inConfig: Option[InConfig] = None
        |    )
        |  end In""".stripMargin
    ), obj.content)
    assertEquals("inConfig: Option".r.findAllIn(obj.content).size, 1, obj.content)

  test("process object - enum In: a case opened with a comment or a blank after its bracket gets the inConfig"):
    val block =
      """// in object Proc einfügen
        |
        |  enum In:
        |    case Standard( // the usual one
        |        contractType: String
        |    )
        |    case Other(  
        |        contractType: String
        |    )
        |  end In
        |
        |  object In:
        |    given ApiSchema[In]  = deriveApiSchema
        |    given InOutCodec[In] = deriveInOutCodec
        |
        |    lazy val example = In.Standard("a")
        |  end In""".stripMargin
    val obj   = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block)
    assertEquals("inConfig: Option".r.findAllIn(obj.content).size, 2, obj.content)

  test("process object - enum In: a case closed with more after its bracket ends the case - a later annotation gets nothing"):
    val block =
      """// in object Proc einfügen
        |
        |  enum In:
        |    case Standard(
        |        contractType: String
        |    ) // closed with a comment
        |    @description(
        |      "Shared."
        |    )
        |    def contractType: String
        |  end In
        |
        |  object In:
        |    given ApiSchema[In]  = deriveApiSchema
        |    given InOutCodec[In] = deriveInOutCodec
        |
        |    lazy val example = In.Standard("a")
        |  end In""".stripMargin
    val obj   = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block)
    assert(obj.content.contains("      \"Shared.\"\n    )\n    def contractType: String"), obj.content)

  test("process object - enum In without fields gives a warning"):
    val obj = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", "  enum In:\n    case a, b\n  end In")
    assert(!obj.content.contains("WithConfig[InConfig]:"))
    assertEquals(obj.warnings.size, 1)

  private def workers(entries: Seq[String]) = OrchSpecRegistration(
    "WorkerApp",
    "workers(",
    "procWorkers",
    entries,
    es => s"""  private lazy val procWorkers =
             |    Seq(
             |${es.map(e => s"      $e,").mkString("\n")}
             |    )
             |  end procWorkers""".stripMargin
  )
  lazy val workerRegistration = workers(Seq("ProcWorker()"))

  private def registered(result: RegistrationResult): String = result match
    case RegistrationResult.Registered(content, _) => content
    case other                                     => fail(s"not registered: $other")

  test("registration - adds the name to the list and the block at the end"):
    val workerApp =
      """object WorkerApp extends CompanyWorkerApp:
        |  workers(
        |    //TODO add workers here
        |  )
        |  dependencies(
        |  )
        |end WorkerApp
        |""".stripMargin
    assertEquals(
      registered(workerRegistration.register(workerApp)),
      """object WorkerApp extends CompanyWorkerApp:
        |  workers(
        |    procWorkers,
        |    //TODO add workers here
        |  )
        |  dependencies(
        |  )
        |
        |  private lazy val procWorkers =
        |    Seq(
        |      ProcWorker(),
        |    )
        |  end procWorkers
        |
        |end WorkerApp
        |""".stripMargin
    )

  lazy val registeredApp =
    registered(workerRegistration.register("object WorkerApp:\n  workers(\n  )\nend WorkerApp\n"))

  test("registration - nothing to do if registered"):
    assertEquals(workerRegistration.register(registeredApp), RegistrationResult.Unchanged)

  test("registration - a re-run adds the missing entries to the block"):
    val result = workers(Seq("ProcWorker()", "CheckWorker()")).register(registeredApp)
    assertEquals(result match { case RegistrationResult.Registered(_, added) => added; case _ => Nil }, Seq("CheckWorker()"))
    assert(registered(result).contains("      ProcWorker(),\n      CheckWorker(),\n    )\n  end procWorkers"))

  test("registration - a re-run adds a comma to the last entry"):
    val handWritten =
      """object WorkerApp:
        |  workers(
        |    procWorkers
        |  )
        |  private lazy val procWorkers =
        |    val client = Client()
        |    Seq(
        |      ProcWorker(client)
        |    )
        |  end procWorkers
        |end WorkerApp
        |""".stripMargin
    assert(registered(workers(Seq("ProcWorker()", "CheckWorker()")).register(handWritten))
      .contains("      ProcWorker(client),\n      CheckWorker(),\n    )"))

  test("registration - a re-run fills an empty api"):
    val api      = OrchSpecRegistration(
      "ApiProjectCreator",
      "document(",
      "procApi",
      Seq("CheckUT.example"),
      _ => ""
    )
    val existing =
      """object ApiProjectCreator:
        |  document(
        |    procApi,
        |  )
        |  private lazy val procApi =
        |    api(Proc.example)()
        |  end procApi
        |end ApiProjectCreator
        |""".stripMargin
    assert(registered(api.register(existing)).contains("    api(Proc.example)(\n      CheckUT.example,\n    )\n  end procApi"))

  private def apiOf(name: String) = OrchSpecRegistration(
    "ApiProjectCreator",
    "document(",
    name,
    Seq("CheckUT.example"),
    _ => s"  private lazy val $name =\n    api(X.example)()\n  end $name"
  )
  // as ApiGenerator writes it - with the example in a block comment - and one process registered
  private lazy val generatedApi =
    """object ApiProjectCreator extends CompanyApiCreator:
      |  document(
      |    updateAvailabilityApi,
      |    //myProcessApi,
      |  )
      |
      |  /* example:
      |  private lazy val myProcessApi =
      |    import myProcess.v1.*
      |    api(MyProcess.example)(
      |      // userTasks / workers etc.
      |    )
      |  */
      |
      |  private lazy val updateAvailabilityApi =
      |    api(UpdateAvailability.example)()
      |  end updateAvailabilityApi
      |end ApiProjectCreator
      |""".stripMargin

  test("registration - a block in a comment is no neighbour: the new block stays outside"):
    // `bookAppointmentApi` comes before `myProcessApi` - it went into the example
    val result  = registered(apiOf("bookAppointmentApi").register(generatedApi))
    val comment = result.indexOf("  */")
    val block   = result.indexOf("  private lazy val bookAppointmentApi")
    assert(block > comment, result)
    assert(block < result.indexOf("  private lazy val updateAvailabilityApi"), result)
    assert(result.contains("    bookAppointmentApi,\n    updateAvailabilityApi,"), result)

  test("registration - a block in a comment is not registered yet"):
    val result = registered(apiOf("myProcessApi").register(generatedApi))
    // into the list (the commented entry is none) and as a block after the comment
    assert(result.contains("    myProcessApi,\n    updateAvailabilityApi,\n    //myProcessApi,"), result)
    assert(result.indexOf("  end myProcessApi") > result.indexOf("  */"), result)
    assertEquals("lazy val myProcessApi".r.findAllIn(result).size, 2, "the example and the new block")

  /** `procApi` is registered - with `line` somewhere above it. A re-run must find it. */
  private def withLine(line: String) =
    s"""object ApiProjectCreator extends CompanyApiCreator:
       |  document(
       |    procApi,
       |  )
       |$line
       |  private lazy val procApi =
       |    api(Proc.example)(
       |      CheckUT.example,
       |    )
       |  end procApi
       |end ApiProjectCreator
       |""".stripMargin

  test("registration - `/*` in a line comment, a string or a character opens no comment"):
    for line <- Seq(
        "  // use /* to disable a process",
        "  private val glob = \"src/*\"",
        "  private val doc = \"\"\"a /* in a\n    |multi-line string\"\"\"",
        "  private val c = '/'; private val star = \"*\" // '/' + \"*\""
      )
    do assertEquals(apiOf("procApi").register(withLine(line)), RegistrationResult.Unchanged, line)

  test("registration - a comment in front of the val on the same line"):
    val oneLine = withLine("").replace("  private lazy val procApi =", "  /* the proc */ private lazy val procApi =")
    assertEquals(apiOf("procApi").register(oneLine), RegistrationResult.Unchanged)

  test("registration - nested comments: the block stays hidden until the outer one closes"):
    val nested = withLine("").replace(
      "  private lazy val procApi =",
      "  /* outer /* inner */\n  private lazy val otherApi =\n  */\n  private lazy val procApi ="
    )
    assertEquals(apiOf("procApi").register(nested), RegistrationResult.Unchanged)
    val result = registered(apiOf("otherApi").register(nested))
    assertEquals("lazy val otherApi".r.findAllIn(result).size, 2, result)
    assert(result.indexOf("  end otherApi") > result.indexOf("  */"), result)

  test("registration - unexpected form"):
    assert(workerRegistration.register("object WorkerApp:\n  val x = 1\n").isInstanceOf[RegistrationResult.Manual])

  test("differences - whole file, blanks at the line ends do not count"):
    assertEquals(OrchSpecExport.differences("a  \nb\n\n", "a\nb"), Seq.empty)
    assertEquals(OrchSpecExport.differences("a\nc", "a\nb"), Seq(OrchSpecExport.whole))

  test("differences - process object: only the types of the export and the imports"):
    val implemented = processObject.content
      .replace("""val descr: String = """"", """val descr: String = "Documents the contact."""")
      .replace("    InitIn.exampleMinimal\n  )", "    InitIn.example\n  )")
    assertEquals(processObject.differences(implemented), Seq.empty)
    val changedIn   = implemented.replace("      shabNumber: Option[String],", "      shabNumber: Option[String],\n      newField: Int,")
    assertEquals(processObject.differences(changedIn), Seq("In"))
    val noImport    = implemented.replace("import acme.graviton.domain.work.v1.PostWorkActivity\n", "")
    assertEquals(processObject.differences(noImport), Seq("imports"))

  test("object name - the exported one while its file exists, otherwise without the version"):
    assertEquals(OrchSpecNames.objectName(Some("ModuleDebitInsuranceV1"), "ModuleDebitInsurance", _ => true), "ModuleDebitInsuranceV1")
    assertEquals(OrchSpecNames.objectName(Some("ModuleDebitInsuranceV1"), "ModuleDebitInsurance", _ => false), "ModuleDebitInsurance")
    assertEquals(OrchSpecNames.objectName(None, "ModuleDebitInsurance", _ => true), "ModuleDebitInsurance")

  test("names from the process id - like Orch Spec"):
    assertEquals(
      OrchSpecNames("acme-addresschange-kundenkontakt-dokumentieren", "acme-addresschange"),
      OrchSpecNames("kundenkontaktDokumentieren", 1, "KundenkontaktDokumentieren")
    )
    assertEquals(
      OrchSpecNames("globex-savings-openSavingsV2", "globex-savings"),
      OrchSpecNames("openSavings", 2, "OpenSavings")
    )
    assertEquals(
      OrchSpecNames("globex-ordercard", "globex-ordercard"),
      OrchSpecNames("ordercard", 1, "Ordercard")
    )

  test("parse - the insert mark does not depend on its text"):
    val header = s"// ${"─" * 72}"
    val parsed = OrchSpecExport.parse(s"$header\n// 01-domain/src/main/scala/a/b/domain/p/v1/P.scala  (in die bestehende Datei einf??gen)\n$header\n\n  case class In()\n")
    assertEquals(parsed.map(f => f.path.last -> f.insert), Seq("P.scala" -> true))

  // like `helperCommand` in Orch Spec: base64url(gzip(JSON)) without padding
  private def command(json: String) =
    val bytes = java.io.ByteArrayOutputStream()
    val zip   = java.util.zip.GZIPOutputStream(bytes)
    zip.write(json.getBytes("UTF-8"))
    zip.close()
    OrchSpecInput.commandPrefix + java.util.Base64.getUrlEncoder.withoutPadding.encodeToString(bytes.toByteArray)

  test("fromCommand - BPMN and Scala classes"):
    assertEquals(
      OrchSpecInput.fromCommand(command("""{"v":1,"bpmn":"<bpmn/>","scala":"// einfügen «x»"}""")),
      OrchSpecCommand(Some("<bpmn/>"), "// einfügen «x»")
    )

  test("fromCommand - with the DMN tables"):
    assertEquals(
      OrchSpecInput.fromCommand(command("""{"v":1,"scala":"x","dmns":[{"file":"product-subStatusKey.dmn","xml":"<definitions/>"}]}""")).dmns,
      Seq("product-subStatusKey.dmn" -> "<definitions/>")
    )

  test("dmn - file name without a path, engine from the modeler"):
    assertEquals(OrchSpecExport.dmnFileName("../a/b.dmn"), "b.dmn")
    assertEquals(OrchSpecExport.dmnFileName("subStatus"), "subStatus.dmn")
    assert(OrchSpecExport.isC8Dmn("""<definitions modeler:executionPlatform="Camunda Cloud">"""))
    assert(!OrchSpecExport.isC8Dmn("""<definitions modeler:executionPlatform="Camunda Platform">"""))

  test("fromCommand - without BPMN"):
    assertEquals(OrchSpecInput.fromCommand(command("""{"v":1,"scala":"x"}""")), OrchSpecCommand(None, "x"))

  test("fromCommand - unknown version"):
    intercept[IllegalArgumentException](OrchSpecInput.fromCommand(command("""{"v":3,"scala":"x"}""")))

  test("fromCommand - a service collection (version 2)"):
    assertEquals(
      OrchSpecInput.fromCommand(command("""{"v":2,"kind":"serviceCollection","scala":"x"}""")),
      OrchSpecCommand(None, "x", kind = OrchSpecKind.ServiceCollection)
    )

  test("fromCommand - version 2 for a service orchestration"):
    assertEquals(
      OrchSpecInput.fromCommand(command("""{"v":2,"kind":"serviceOrchestration","scala":"x"}""")),
      OrchSpecCommand(None, "x", kind = OrchSpecKind.ServiceOrchestration)
    )

  test("fromCommand - version 2 of an unknown kind"):
    intercept[IllegalArgumentException](OrchSpecInput.fromCommand(command("""{"v":2,"kind":"other","scala":"x"}""")))

  test("services - the group of the API documentation is registered like a process"):
    val registration = OrchSpecRegistration(
      "ApiProjectCreator",
      "document(",
      "clientV1Api",
      Seq("GetClient.example"),
      entries =>
        s"""  private lazy val clientV1Api =
           |    import acme.crm.domain.client.v1.*
           |    group("ClientV1")(
           |${entries.map(e => s"      $e,").mkString("\n")}
           |    )
           |  end clientV1Api""".stripMargin
    )
    val creator =
      """object ApiProjectCreator extends CompanyApiCreator:
        |
        |  document(
        |    accountApi,
        |  )
        |
        |end ApiProjectCreator
        |""".stripMargin
    registration.register(creator) match
      case RegistrationResult.Registered(content, added) =>
        assertEquals(added, Seq("clientV1Api"))
        assert(content.contains("    accountApi,\n    clientV1Api,"), content)
        assert(content.contains("    group(\"ClientV1\")(\n      GetClient.example,\n    )"), content)
      case other                                         => fail(s"not registered: $other")
    end match

  test("fromCommand - not readable"):
    intercept[IllegalArgumentException](OrchSpecInput.fromCommand("orchspec:no-gzip"))

  test("process object - customInit of the init worker from the export"):
    val block =
      """// oben in der Datei ergänzen:
        |// import a.b.X
        |
        |// im InitWorker (imports): a.c.Address, a.d.Kind
        |// im InitWorker (customInit):
        |// InitIn(
        |//   fee = in.fee.getOrElse(90)
        |// )
        |
        |// in object Proc einfügen
        |
        |  case class In(
        |      fee: Option[Int]
        |  )""".stripMargin
    val obj   = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block)
    assertEquals(obj.customInit, Some("InitIn(\n  fee = in.fee.getOrElse(90)\n)"))
    assert(!obj.content.contains("getOrElse"), "the customInit belongs to the worker, not to the domain")
    assertEquals(obj.customInitImports, Seq("a.c.Address", "a.d.Kind"))
    assertEquals(processObject.customInit, None)
    assertEquals(processObject.customInitImports, Seq.empty)

  private def blockOf(name: String) = OrchSpecRegistration(
    "WorkerApp",
    "workers(",
    name,
    Seq("X()"),
    _ => s"  private lazy val $name =\n    Seq()\n  end $name"
  )
  private lazy val sortedApp =
    """object WorkerApp extends CompanyWorkerApp:
      |  workers(
      |    aWorkers,
      |    cWorkers
      |  )
      |
      |  private lazy val aWorkers =
      |    Seq()
      |  end aWorkers
      |
      |  // the c process
      |  private lazy val cWorkers =
      |    Seq()
      |  end cWorkers
      |end WorkerApp
      |""".stripMargin

  test("registration - the process goes alphabetically into the list and among the blocks"):
    assertEquals(
      registered(blockOf("bWorkers").register(sortedApp)),
      """object WorkerApp extends CompanyWorkerApp:
        |  workers(
        |    aWorkers,
        |    bWorkers,
        |    cWorkers
        |  )
        |
        |  private lazy val aWorkers =
        |    Seq()
        |  end aWorkers
        |
        |  private lazy val bWorkers =
        |    Seq()
        |  end bWorkers
        |
        |  // the c process
        |  private lazy val cWorkers =
        |    Seq()
        |  end cWorkers
        |end WorkerApp
        |""".stripMargin
    )

  test("registration - the last one alphabetically goes to the end"):
    val result = registered(blockOf("dWorkers").register(sortedApp))
    assert(result.contains("    cWorkers,\n    dWorkers,\n  )"), result)
    assert(result.contains("  end cWorkers\n\n  private lazy val dWorkers =\n    Seq()\n  end dWorkers\n\nend WorkerApp"), result)

  // ── merge into an existing process object ───────────────────────────────────
  private lazy val mergeBlock =
    """// oben in der Datei ergänzen:
      |// import a.b.domain.other.v1.GetClient
      |// import a.b.domain.other.v1.GetAccount
      |// import x.y.Status
      |
      |// descr: Neue Karte
      |// processLabels: Neue Karte | Nouvelle carte
      |
      |// in object Proc einfügen
      |
      |  case class In(
      |      clientKey: Long,
      |      amount: Int
      |  )
      |
      |  object In:
      |    given ApiSchema[In]  = deriveApiSchema
      |    given InOutCodec[In] = deriveInOutCodec
      |
      |    lazy val example = In(
      |      clientKey = 1L,
      |      amount = 2
      |    )
      |    lazy val exampleMinimal = example
      |  end In
      |
      |  case class InitIn(
      |      counter: Int = 0
      |  )
      |
      |  object InitIn:
      |    given ApiSchema[InitIn]  = deriveApiSchema
      |    given InOutCodec[InitIn] = deriveInOutCodec
      |
      |    lazy val example = InitIn()
      |    lazy val exampleMinimal = example
      |  end InitIn
      |
      |  case class InConfig(
      |      timer: String = "PT1M",
      |      getClientMock: Option[GetClient.Out] = None
      |  )
      |
      |  object InConfig:
      |    given ApiSchema[InConfig]  = deriveApiSchema
      |    given InOutCodec[InConfig] = deriveInOutCodec
      |  end InConfig
      |
      |  case class Out(
      |      done: Boolean
      |  )
      |
      |  object Out:
      |    given ApiSchema[Out]  = deriveApiSchema
      |    given InOutCodec[Out] = deriveInOutCodec
      |
      |    lazy val example = Out(done = true)
      |    lazy val exampleMinimal = example
      |  end Out
      |
      |  enum CustomStatus:
      |    case ordered
      |
      |  object CustomStatus:
      |    given ApiSchema[CustomStatus]  = deriveEnumApiSchema
      |    given InOutCodec[CustomStatus] = deriveEnumInOutCodec
      |
      |    lazy val example = CustomStatus.ordered
      |  end CustomStatus""".stripMargin

  private lazy val mergeObject = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", mergeBlock)

  private val existingProc =
    """package a.b
      |package domain.proc.v1
      |
      |import a.b.domain.other.v1.{GetAccount, GetClient}
      |
      |object Proc extends CompanyBpmnProcessDsl:
      |
      |  val processName   = "a-b-procV1"
      |  val descr: String = "Neubestellung"
      |
      |  override def processLabels: ProcessLabels =
      |    ProcessLabels("Neubestellung", "Nouvelle commande")
      |
      |  case class In(
      |      clientKey: Long,
      |      inConfig: Option[InConfig] = None
      |  ) extends WithConfig[InConfig]:
      |    lazy val defaultConfig = InConfig()
      |  end In
      |  object In:
      |    given ApiSchema[In]  = deriveApiSchema
      |    given InOutCodec[In] = deriveInOutCodec
      |    lazy val example = In(clientKey = 1L)
      |  end In
      |
      |  case class InConfig(
      |      // Mocks
      |      @description("own mock")
      |      getClientNextDayMock: Option[
      |        GetClient.Out
      |      ] = None
      |  )
      |  object InConfig:
      |    given ApiSchema[InConfig]  = deriveApiSchema
      |    given InOutCodec[InConfig] = deriveInOutCodec
      |
      |  case class Out(done: Boolean)
      |  object Out:
      |    given ApiSchema[Out]  = deriveApiSchema
      |    given InOutCodec[Out] = deriveInOutCodec
      |    lazy val example = Out(done = true)
      |    lazy val exampleMinimal = example
      |  end Out
      |
      |  lazy val example = process(
      |    In.example,
      |    Out.example,
      |    InitIn.example
      |  ).withEnumOutExamples(Out.example)
      |end Proc
      |""".stripMargin

  private lazy val merged = mergeObject.merge(existingProc)

  test("merge - keeps package, descr, processLabels and the examples of the process"):
    assert(merged.startsWith("package a.b\npackage domain.proc.v1\n"), merged)
    assert(merged.contains("""  val descr: String = "Neubestellung""""), merged)
    assert(merged.contains("""    ProcessLabels("Neubestellung", "Nouvelle commande")"""), merged)
    assert(merged.contains("  ).withEnumOutExamples(Out.example)\nend Proc\n"), merged)

  test("merge - In is replaced, the missing InitIn goes after it, the other types after Out"):
    assert(merged.contains("      amount: Int,\n"), merged)
    val order = Seq("  case class In(", "  case class InitIn(", "  case class InConfig(", "  case class Out(", "  enum CustomStatus:")
      .map(merged.indexOf)
    assert(order.forall(_ >= 0) && order == order.sorted, merged)

  test("merge - an In without inConfig gets it, and the empty InConfig goes in when the export has none"):
    val block    =
      """  case class In(
        |      customerName: String
        |  )
        |  object In:
        |    given ApiSchema[In]  = deriveApiSchema
        |    given InOutCodec[In] = deriveInOutCodec
        |    lazy val example = In(
        |      customerName = "Peter Muster"
        |    )
        |    lazy val exampleMinimal = example
        |  end In""".stripMargin
    val existing =
      """package a.b
        |package domain.proc.v1
        |
        |object Proc extends CompanyBpmnProcessDsl:
        |  val processName = "a-b-procV1"
        |
        |  case class In(
        |      customerName: String
        |  )
        |  object In:
        |    given ApiSchema[In]  = deriveApiSchema
        |    given InOutCodec[In] = deriveInOutCodec
        |    lazy val example     = In(customerName = "Peter Muster")
        |  end In
        |
        |  case class Out()
        |  object Out:
        |    given ApiSchema[Out]  = deriveApiSchema
        |    given InOutCodec[Out] = deriveInOutCodec
        |    lazy val example      = Out()
        |  end Out
        |end Proc
        |""".stripMargin
    val obj = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block)
    val m   = obj.merge(existing)
    assert(m.contains("  ) extends WithConfig[InConfig]:"), m)
    assert(m.contains("  case class InConfig()"), m)
    // after In, before Out
    assert(m.indexOf("  end In\n") < m.indexOf("  case class InConfig()"), m)
    assert(m.indexOf("  end InConfig") < m.indexOf("  case class Out()"), m)
    assertEquals(obj.differences(existing).toSet, Set("In", "InConfig"))
    // a second time: nothing to do
    assertEquals(obj.merge(m), m)

  test("merge - an InConfig defined otherwise (type alias, import, used by In) is not added a second time"):
    val block    =
      """  case class In(
        |      customerName: String
        |  )
        |  object In:
        |    given ApiSchema[In]  = deriveApiSchema
        |    given InOutCodec[In] = deriveInOutCodec
        |    lazy val example = In(customerName = "Peter Muster")
        |  end In""".stripMargin
    val plainIn  =
      """  case class In(
        |      customerName: String
        |  )""".stripMargin
    // the In already has the inConfig - its InConfig comes from elsewhere (a parent, a wildcard import)
    val configIn =
      """  case class In(
        |      customerName: String,
        |      inConfig: Option[InConfig] = None
        |  ) extends WithConfig[InConfig]:
        |    lazy val defaultConfig = InConfig()""".stripMargin
    def existing(imported: String, member: String, in: String) =
      s"""package a.b
        |package domain.proc.v1
        |$imported
        |object Proc extends CompanyBpmnProcessDsl:
        |  val processName = "a-b-procV1"
        |$member
        |$in
        |  object In:
        |    given ApiSchema[In]  = deriveApiSchema
        |    given InOutCodec[In] = deriveInOutCodec
        |    lazy val example = In(customerName = "Peter Muster")
        |  end In
        |end Proc
        |""".stripMargin
    val variants = Seq(
      ("", "\n  type InConfig = Shared.InConfig\n", plainIn),  // type alias
      ("\nimport a.b.domain.shared.InConfig\n", "", plainIn), // import
      ("\nimport a.b.domain.shared.*\n", "", configIn)        // used by In before
    )
    for (imported, member, in) <- variants do
      val obj = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block)
      val ex  = existing(imported, member, in)
      val m   = obj.merge(ex)
      assert(!m.contains("case class InConfig"), m)
      assert(m.contains("extends WithConfig[InConfig]"), m)
      assert(!obj.differences(ex).contains("InConfig"), obj.differences(ex))
      assertEquals(obj.merge(m), m)

  test("merge - InConfig only in a comment or inside another name still brings the empty InConfig"):
    val block    =
      """  case class In(
        |      customerName: String
        |  )
        |  object In:
        |    given ApiSchema[In]  = deriveApiSchema
        |    given InOutCodec[In] = deriveInOutCodec
        |    lazy val example = In(customerName = "Peter Muster")
        |  end In""".stripMargin
    val existing =
      """package a.b
        |package domain.proc.v1
        |
        |object Proc extends CompanyBpmnProcessDsl:
        |  val processName = "a-b-procV1"
        |
        |  // TODO an InConfig for the mocks
        |  case class MyInConfig() // not the InConfig
        |
        |  case class In(
        |      customerName: String
        |  )
        |  object In:
        |    given ApiSchema[In]  = deriveApiSchema
        |    given InOutCodec[In] = deriveInOutCodec
        |    lazy val example = In(customerName = "Peter Muster")
        |  end In
        |end Proc
        |""".stripMargin
    val m = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block).merge(existing)
    assert(m.contains("extends WithConfig[InConfig]"), m)
    assert(m.contains("  case class InConfig()"), m)
    assert(m.contains("  case class MyInConfig() // not the InConfig"), m)

  test("merge - InConfig only gets the missing fields, its own mocks stay"):
    assert(merged.contains(
      """  case class InConfig(
        |      // Mocks
        |      @description("own mock")
        |      getClientNextDayMock: Option[
        |        GetClient.Out
        |      ] = None,
        |      timer: String = "PT1M",
        |      getClientMock: Option[GetClient.Out] = None
        |  )""".stripMargin
    ), merged)

  test("merge - only imports that are missing"):
    val imports = merged.linesIterator.filter(_.startsWith("import ")).toSeq
    assertEquals(imports, Seq("import a.b.domain.other.v1.{GetAccount, GetClient}", "import x.y.Status"))

  test("merge - a type that differs only in blanks stays as it is"):
    assert(merged.contains("  case class Out(done: Boolean)\n"), merged)
    assert(!mergeObject.differences(existingProc).contains("Out"), mergeObject.differences(existingProc))

  test("merge - nothing to do the second time"):
    assertEquals(mergeObject.differences(merged), Seq.empty)
    assertEquals(mergeObject.merge(merged), merged)

  test("merge - InConfig fields without default get the default of Orch Spec - and it needs no example"):
    val block    =
      """// in object Proc einfügen
        |
        |  case class InConfig(
        |      @description("Time to wait")
        |      timerInformKube: String = "P1D",
        |      timerEscalationInform: Option[String] = Some("P5D"),
        |      qmsRole: String = "6300--QMS"
        |  )
        |
        |  object InConfig:
        |    given ApiSchema[InConfig]  = deriveApiSchema
        |    given InOutCodec[InConfig] = deriveInOutCodec
        |  end InConfig""".stripMargin
    val existing =
      """package a.b
        |package domain.proc.v1
        |
        |object Proc extends CompanyBpmnProcessDsl:
        |  val processName = "a-b-procV1"
        |
        |  case class In(
        |      inConfig: Option[InConfig] = None
        |  ) extends WithConfig[InConfig]:
        |    lazy val defaultConfig = InConfig.example
        |  end In
        |
        |  // see InConfig.example
        |  lazy val minimalConfig = Proc.InConfig.exampleMinimal
        |  lazy val otherConfig   = Other.InConfig.example
        |
        |  case class InConfig(
        |      // Process Configuration
        |      @description(
        |        "Time to wait"
        |      )
        |      timerInformKube: String,
        |      timerEscalationInform: Option[String],
        |      qmsRole: String = "6300--QMS"
        |  )
        |  object InConfig:
        |    given ApiSchema[InConfig]  = deriveApiSchema
        |    given InOutCodec[InConfig] = deriveInOutCodec
        |    lazy val example = InConfig(
        |      timerInformKube = "P1D",
        |      timerEscalationInform = Some("P5D")
        |    )
        |  end InConfig
        |end Proc
        |""".stripMargin
    val m = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block).merge(existing)
    assert(m.contains(
      """  case class InConfig(
        |      // Process Configuration
        |      @description(
        |        "Time to wait"
        |      )
        |      timerInformKube: String = "P1D",
        |      timerEscalationInform: Option[String] = Some("P5D"),
        |      qmsRole: String = "6300--QMS"
        |  )
        |  object InConfig:
        |    given ApiSchema[InConfig]  = deriveApiSchema
        |    given InOutCodec[InConfig] = deriveInOutCodec
        |  end InConfig""".stripMargin
    ), m)
    // all values are defaults now - no example, the In takes `InConfig()`
    assert(!m.contains("lazy val example = InConfig("), m)
    assert(!m.contains("= InConfig.example"), m)
    assert(m.contains("    lazy val defaultConfig = InConfig()\n"), m)
    // only references to this InConfig - not another object's, not in a comment
    assert(m.contains("  lazy val minimalConfig = InConfig()\n"), m)
    assert(m.contains("  lazy val otherConfig   = Other.InConfig.example\n"), m)
    assert(m.contains("  // see InConfig.example\n"), m)
    assertEquals(OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block).merge(m), m)

  test("merge - InConfig: a default over several lines or a commented line stays as it is - and so the example"):
    val block    =
      """// in object Proc einfügen
        |
        |  case class InConfig(
        |      mocks: Seq[String] = Seq(
        |        "a"
        |      ),
        |      timer: String = "P1D",
        |      handler: String => Int = _.length
        |  )
        |
        |  object InConfig:
        |    given ApiSchema[InConfig]  = deriveApiSchema
        |    given InOutCodec[InConfig] = deriveInOutCodec
        |  end InConfig""".stripMargin
    val existing =
      """package a.b
        |package domain.proc.v1
        |
        |object Proc extends CompanyBpmnProcessDsl:
        |  val processName = "a-b-procV1"
        |
        |  case class In(
        |      inConfig: Option[InConfig] = None
        |  ) extends WithConfig[InConfig]:
        |    lazy val defaultConfig = InConfig.example
        |  end In
        |
        |  case class InConfig(
        |      mocks: Seq[String],
        |      timer: String, // the "timer"
        |      handler: String => Int
        |  )
        |  object InConfig:
        |    given ApiSchema[InConfig]  = deriveApiSchema
        |    given InOutCodec[InConfig] = deriveInOutCodec
        |    lazy val example = InConfig(
        |      mocks = Seq("a"),
        |      timer = "P1D",
        |      handler = _.length
        |    )
        |  end InConfig
        |end Proc
        |""".stripMargin
    val m = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block).merge(existing)
    // the multi-line default and the commented line are not touched - `=>` in a type is no default
    assert(m.contains("      mocks: Seq[String],\n      timer: String, // the \"timer\"\n      handler: String => Int = _.length\n  )"), m)
    // not all values are defaults: the example and `InConfig.example` stay
    assert(m.contains("    lazy val example = InConfig(\n"), m)
    assert(m.contains("    lazy val defaultConfig = InConfig.example\n"), m)
    assertEquals(OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block).merge(m), m)

  test("merge - InConfig: an example with other values than the defaults stays - and so InConfig.example"):
    val block    =
      """// in object Proc einfügen
        |
        |  case class InConfig(
        |      timer: String = "P1D",
        |      retries: Int = 3
        |  )
        |
        |  object InConfig:
        |    given ApiSchema[InConfig]  = deriveApiSchema
        |    given InOutCodec[InConfig] = deriveInOutCodec
        |  end InConfig""".stripMargin
    val existing =
      """package a.b
        |package domain.proc.v1
        |
        |object Proc extends CompanyBpmnProcessDsl:
        |  val processName = "a-b-procV1"
        |
        |  case class In(
        |      inConfig: Option[InConfig] = None
        |  ) extends WithConfig[InConfig]:
        |    lazy val defaultConfig = InConfig.example
        |  end In
        |
        |  case class InConfig(
        |      timer: String = "P1D",
        |      retries: Int = 3
        |  )
        |  object InConfig:
        |    given ApiSchema[InConfig]  = deriveApiSchema
        |    given InOutCodec[InConfig] = deriveInOutCodec
        |    lazy val example = InConfig(
        |      timer = "PT1M"
        |    )
        |    lazy val exampleMinimal = example.copy(retries = 0)
        |  end InConfig
        |end Proc
        |""".stripMargin
    val m = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block).merge(existing)
    // the example differs from the defaults: `InConfig()` would change the configuration
    assert(m.contains("    lazy val example = InConfig(\n      timer = \"PT1M\"\n    )\n"), m)
    assert(m.contains("    lazy val exampleMinimal = example.copy(retries = 0)\n"), m)
    assert(m.contains("    lazy val defaultConfig = InConfig.example\n"), m)
    assertEquals(OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block).merge(m), m)

  test("merge - a field without default in InitIn also goes into its example"):
    val block    =
      """// in object Proc einfügen
        |
        |  case class InitIn(
        |      @description("a = b")
        |      counter: Int = 0,
        |      @description("the fee")
        |      fee: Int,
        |      flag: Boolean = false
        |  )
        |
        |  object InitIn:
        |    given ApiSchema[InitIn]  = deriveApiSchema
        |    given InOutCodec[InitIn] = deriveInOutCodec
        |
        |    lazy val example = InitIn(
        |      counter = 0,
        |      fee = 90,
        |      flag = false
        |    )
        |  end InitIn""".stripMargin
    val existing =
      """package a.b
        |package domain.proc.v1
        |
        |object Proc extends CompanyBpmnProcessDsl:
        |
        |  val processName   = "a-b-procV1"
        |  val descr: String = "x"
        |
        |  case class InitIn(
        |      counter: Int = 0
        |  )
        |  object InitIn:
        |    given ApiSchema[InitIn]  = deriveApiSchema
        |    given InOutCodec[InitIn] = deriveInOutCodec
        |
        |    lazy val example = InitIn(
        |      counter = 1
        |    )
        |  end InitIn
        |end Proc
        |""".stripMargin
    val m        = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block).merge(existing)
    assert(m.contains("      counter: Int = 0,\n      @description(\"the fee\")\n      fee: Int,\n      flag: Boolean = false\n  )"), m)
    // only the field without default - the own value of counter stays
    assert(m.contains("    lazy val example = InitIn(\n      counter = 1,\n      fee = 90\n    )"), m)
    assertEquals(OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block).merge(m), m)

  test("merge - an empty example of InitIn gets the field without default"):
    val block    =
      """// in object Proc einfügen
        |
        |  case class InitIn(
        |      fee: Int
        |  )
        |
        |  object InitIn:
        |    lazy val example = InitIn(
        |      fee = 90
        |    )
        |  end InitIn""".stripMargin
    val existing =
      """object Proc extends CompanyBpmnProcessDsl:
        |
        |  val processName   = "a-b-procV1"
        |  val descr: String = "x"
        |
        |  case class InitIn()
        |  object InitIn:
        |    lazy val example = InitIn()
        |  end InitIn
        |end Proc
        |""".stripMargin
    val m        = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block).merge(existing)
    assert(m.contains("    lazy val example = InitIn(\n      fee = 90\n    )"), m)

  test("merge - processLabels go in when the object has none"):
    val without = existingProc.replace(
      "  override def processLabels: ProcessLabels =\n    ProcessLabels(\"Neubestellung\", \"Nouvelle commande\")\n\n",
      ""
    )
    assert(mergeObject.differences(without).contains("processLabels"), mergeObject.differences(without))
    val m = mergeObject.merge(without)
    assert(
      m.contains(
        "  val descr: String = \"Neubestellung\"\n\n  override lazy val processLabels: ProcessLabels =\n    ProcessLabels(\"Neue Karte\", \"Nouvelle carte\")\n\n  case class In("
      ),
      m
    )
    assertEquals(mergeObject.merge(m), m)

  test("merge - an existing override val (or lazy val) processLabels is kept, none added"):
    for decl <- Seq("override val", "override lazy val") do
      val withVal = existingProc.replace("  override def processLabels", s"  $decl processLabels")
      assert(!mergeObject.differences(withVal).contains("processLabels"), mergeObject.differences(withVal))
      val m = mergeObject.merge(withVal)
      assertEquals(m.linesIterator.count(_.contains("processLabels: ProcessLabels")), 1, m)

  test("registration - a worker registered in a block of another name is not added again"):
    val workerApp =
      """object WorkerApp extends CompanyWorkerApp:
        |  workers(
        |    lilaSetV2Workers,
        |  )
        |
        |  private lazy val lilaSetV2Workers =
        |    import a.b.worker.lilaSet.v2.*
        |    Seq(
        |      LilaSetWorker(),
        |      MergeNewAccountsWorker()
        |    )
        |  end lilaSetV2Workers
        |end WorkerApp
        |""".stripMargin
    val registration = OrchSpecRegistration(
      "WorkerApp",
      "workers(",
      "lilaSetWorkers",
      Seq("LilaSetWorker()", "MergeNewAccountsWorker()"),
      entries => s"  private lazy val lilaSetWorkers =\n    Seq(\n${entries.map(e => s"      $e,").mkString("\n")}\n    )\n  end lilaSetWorkers"
    )
    assertEquals(registration.register(workerApp), RegistrationResult.Unchanged)
    // a new one goes into a block of its own - only that one
    registration.copy(entries = registration.entries :+ "CalcAgeWorker()").register(workerApp) match
      case RegistrationResult.Registered(content, _) =>
        assertEquals(content.linesIterator.count(_.contains("LilaSetWorker()")), 1, content)
        assert(content.contains("      CalcAgeWorker(),"), content)
      case other                                     => fail(other.toString)

  test("registration - a worker of the same name from another package is added in its own block"):
    val workerApp =
      """package a.b.worker
        |
        |object WorkerApp extends CompanyWorkerApp:
        |  workers(
        |    personsV1Workers,
        |  )
        |
        |  private lazy val personsV1Workers =
        |    import a.b.worker.persons.v1.*
        |    Seq(
        |      GetPersonsWorker(),
        |    )
        |  end personsV1Workers
        |end WorkerApp
        |""".stripMargin
    def personsOf(v: String) = OrchSpecRegistration(
      "WorkerApp",
      "workers(",
      s"persons${v.toUpperCase}Workers",
      Seq("GetPersonsWorker()"),
      entries =>
        s"  private lazy val persons${v.toUpperCase}Workers =\n    import a.b.worker.persons.$v.*\n    Seq(\n${entries
            .map(e => s"      $e,").mkString("\n")}\n    )\n  end persons${v.toUpperCase}Workers",
      Some(s"a.b.worker.persons.$v")
    )
    // the same package in a block of another name - not again
    assertEquals(personsOf("v1").copy(name = "personsWorkers").register(workerApp), RegistrationResult.Unchanged)
    // another version - its own block
    personsOf("v2").register(workerApp) match
      case RegistrationResult.Registered(content, added) =>
        assertEquals(added, Seq("personsV2Workers"))
        assert(content.contains("    import a.b.worker.persons.v2.*\n    Seq(\n      GetPersonsWorker(),"), content)
        assertEquals(content.linesIterator.count(_.contains("GetPersonsWorker()")), 2, content)
      case other                                         => fail(other.toString)
    // the same package by an explicit import, a qualified name or an import outside the block
    for app <- Seq(
        workerApp.replace("persons.v1.*", "persons.v2.{GetPersonsWorker, Other}"),
        workerApp.replace("      GetPersonsWorker(),", "      persons.v2.GetPersonsWorker(),"),
        workerApp
          .replace("    import a.b.worker.persons.v1.*\n", "")
          .replace("object WorkerApp", "import a.b.worker.persons.v2.*\n\nobject WorkerApp")
      )
    do assertEquals(personsOf("v2").register(app), RegistrationResult.Unchanged, app)
    // another package by a qualified name - added
    val qualified = workerApp.replace("      GetPersonsWorker(),", "      persons.v1.GetPersonsWorker(),")
    assert(personsOf("v2").register(qualified).isInstanceOf[RegistrationResult.Registered], qualified)

  test("registration - the package of a worker registered elsewhere: imports, renames, file package, other blocks"):
    def personsOf(v: String) = OrchSpecRegistration(
      "WorkerApp",
      "workers(",
      s"persons${v.toUpperCase}Workers",
      Seq("GetPersonsWorker()"),
      entries =>
        s"  private lazy val persons${v.toUpperCase}Workers =\n    import a.b.domain.shared.*\n    import a.b.worker.persons.$v.*\n    Seq(\n${entries
            .map(e => s"      $e,").mkString("\n")}\n    )\n  end persons${v.toUpperCase}Workers",
      Some(s"a.b.worker.persons.$v")
    )
    def app(pkg: String = "a.b.worker", header: String = "", imports: String = "", entry: String = "GetPersonsWorker()") =
      s"""package $pkg
         |$header
         |object WorkerApp extends CompanyWorkerApp:
         |  workers(
         |    otherWorkers,
         |  )
         |
         |  private lazy val otherWorkers =
         |$imports    Seq(
         |      $entry,
         |    )
         |  end otherWorkers
         |end WorkerApp
         |""".stripMargin
    def skipped(content: String)    = assertEquals(personsOf("v2").register(content), RegistrationResult.Unchanged, content)
    def registered(content: String) =
      assert(personsOf("v2").register(content).isInstanceOf[RegistrationResult.Registered], content)
    // the same package
    skipped(app(imports = "    import a.b.worker.persons.v2.{GetPersonsWorker, Other} // the v2 ones\n"))
    skipped(app(imports = "    import a.b.worker.persons.v2.{\n      Other,\n      GetPersonsWorker\n    }\n"))
    skipped(app(imports = "    import a.b.worker.persons.v2.{GetPersonsWorker as V2Persons}\n", entry = "V2Persons()"))
    skipped(app(imports = "    import a.b.worker.{persons => p}\n", entry = "p.v2.GetPersonsWorker()"))
    skipped(app(pkg = "a.b.worker.persons.v2"))
    skipped(app(pkg = "a.b.worker\npackage persons", entry = "v2.GetPersonsWorker()"))
    skipped(app(header = "\nimport a.b.worker.persons\n", entry = "persons.v2.GetPersonsWorker()"))
    // another package
    registered(app(imports = "    import a.b.worker.persons.v1.*\n"))
    // only the worker package of the new block counts - not its other imports
    registered(app(imports = "    import a.b.domain.shared.*\n"))
    // a relative name resolves against the scope - `v2` is no package here
    registered(app(entry = "v2.GetPersonsWorker()"))
    registered(app(pkg = "a.other", header = "\nimport a.other.v2\n", entry = "v2.GetPersonsWorker()"))
    // renamed away - `GetPersonsWorker` is not the imported one
    registered(app(imports = "    import a.b.worker.persons.v2.{GetPersonsWorker as V2Persons}\n    import a.b.worker.persons.v1.*\n"))
    // an explicit import shadows the package of the file
    registered(app(pkg = "a.b.worker.persons.v2", imports = "    import a.b.worker.persons.v1.{GetPersonsWorker}\n"))
    // `; …` after an import, an import whose brace is not closed - the imports after it stay
    skipped(app(imports = "    import a.b.worker.persons.v2.*; val x = 1\n"))
    skipped(app(header = "\nimport a.b.worker.broken.{X,\nimport a.b.worker.persons.v2.*\n"))
    // the nearest scope wins: the wildcard import of the block, not the one of the file
    registered(app(header = "\nimport a.b.worker.persons.v2.*\n", imports = "    import a.b.worker.persons.v1.*\n"))
    // two wildcard imports in one scope: perhaps the same package - skipped, but unsure
    val twoWildcards = app(imports = "    import a.b.worker.persons.v1.*\n    import a.b.worker.persons.v2.*\n")
    skipped(twoWildcards)
    assertEquals(personsOf("v2").unsure(twoWildcards), Seq("GetPersonsWorker()"))
    assertEquals(personsOf("v2").unsure(app(imports = "    import a.b.worker.persons.v2.*\n")), Seq.empty)
    // a relative qualified name through the wildcard import of a parent package
    skipped(app(pkg = "x.y", header = "\nimport a.b.worker.*\n", entry = "persons.v2.GetPersonsWorker()"))
    // the import of another block is not in scope
    val otherBlock = app().replace(
      "  private lazy val otherWorkers",
      "  private lazy val moreWorkers =\n    import a.b.worker.persons.v2.*\n    Seq()\n  end moreWorkers\n\n  private lazy val otherWorkers"
    )
    registered(otherBlock)
    // without the package of the entries: any registration of the name counts - as before
    assertEquals(personsOf("v2").copy(entriesPackage = None).register(app(imports = "    import a.b.worker.persons.v1.*\n")), RegistrationResult.Unchanged)

  test("registration - the imports read: forms, given, several parts, renames, an unclosed brace"):
    val read = OrchSpecRegistration.imports(
      Seq(
        "import a.b.*",
        "import a.b.{given, *}",
        "import a.*, c.d.{X, Y as Z}",
        "val x = 1 // import no.import.*",
        "import e.f.{W => V, H as _} // a comment",
        "import broken.{X,",
        "import g.h.X; val y = 1"
      )
    )
    assertEquals(
      read,
      Seq(
        (0, "a.b", Map("*" -> "*")),
        (1, "a.b", Map("*" -> "*")),
        (2, "a", Map("*" -> "*")),
        (2, "c.d", Map("X" -> "X", "Z" -> "Y")),
        (4, "e.f", Map("V" -> "W")),
        // the unclosed brace ends at the next import - only what it names
        (5, "broken", Map("X" -> "X")),
        (6, "g.h", Map("X" -> "X"))
      )
    )

  test("new process object - a descr of several lines is a stripMargin text"):
    val block = mergeObject.block.replace(
      "// descr: Neue Karte\n",
      "// descr: Neue Karte\n// descr|\n// descr| - mit \\\"Limite\\\"\n"
    )
    val content = mergeObject.copy(block = block).content
    assert(
      content.contains(
        "  lazy val descr: String =\n    \"\"\"Neue Karte\n      |\n      |- mit \"Limite\"\n      |\"\"\".stripMargin\n"
      ),
      content
    )

  test("merge - processLabels go after an override def descr of several lines"):
    val existing = existingProc
      .replace("  val descr: String = \"Neubestellung\"\n", "  override def descr =\n    \"\"\"Neubestellung\n      |\n      |- Karte\n      |\"\"\".stripMargin\n")
      .replace("  override def processLabels: ProcessLabels =\n    ProcessLabels(\"Neubestellung\", \"Nouvelle commande\")\n\n", "")
    val m = mergeObject.merge(existing)
    assert(m.contains("      |\"\"\".stripMargin\n\n  override lazy val processLabels: ProcessLabels =\n"), m)

  test("new process object - In, InitIn, InConfig, Out and the descr of the export"):
    val content = mergeObject.content
    assert(content.contains("""  lazy val descr: String = "Neue Karte""""), content)
    assert(content.contains("  override lazy val processLabels: ProcessLabels =\n    ProcessLabels(\"Neue Karte\", \"Nouvelle carte\")\n"), content)
    val order   = Seq("  case class In(", "  case class InitIn(", "  case class InConfig(", "  case class Out(", "  enum CustomStatus:")
      .map(content.indexOf)
    assert(order.forall(_ >= 0) && order == order.sorted, content)

  test("imports - covered by braces, wildcard, the same name or the package clause"):
    val lines = Seq("package a.b", "package domain.proc.v1", "", "import c.d.{X, Y}", "import e.f.*", "import g.h.Status")
    assert(OrchSpecImports.covered(lines, "import c.d.X"))
    assert(OrchSpecImports.covered(lines, "import e.f.Z"))
    assert(OrchSpecImports.covered(lines, "import i.j.Status"))
    assert(OrchSpecImports.covered(lines, "import a.b.Thing"))
    assert(OrchSpecImports.covered(lines, "import a.b.domain.proc.v1.Thing"))
    assert(!OrchSpecImports.covered(lines, "import a.b.domain.Thing"))
    assert(!OrchSpecImports.covered(lines, "import a.b.domain.proc.v1.schema.*"))

  test("imports - a renamed one brings its new name, a hidden one is not in the wildcard, given brings none"):
    val lines = Seq("package a.b", "", "import k.l.{X as Y}", "import m.n.{Z as _, *}", "import o.p.{given, Q}", "import r.s.{T => U}")
    assert(!OrchSpecImports.covered(lines, "import k.l.X"))
    assert(OrchSpecImports.covered(lines, "import k.l.Y"))
    assert(!OrchSpecImports.covered(lines, "import m.n.Z"))
    assert(OrchSpecImports.covered(lines, "import m.n.W"))
    assert(OrchSpecImports.covered(lines, "import o.p.Q"))
    assert(!OrchSpecImports.covered(lines, "import r.s.T"))

  test("imports - over several lines (as scalafmt writes them): covered, new ones after the closing brace"):
    val lines = Seq(
      "package a.b",
      "",
      "import c.d.Escalation.{",
      "  timerCancelDescr,",
      "  timerInformDescr // the inform",
      "}",
      "import e.f.GetClient",
      "import g.h.{",
      "  X,",
      "  Y",
      "}",
      "",
      "object Proc"
    )
    assert(OrchSpecImports.covered(lines, "import c.d.Escalation.timerCancelDescr"))
    assert(OrchSpecImports.covered(lines, "import c.d.Escalation.timerInformDescr"))
    assert(OrchSpecImports.covered(lines, "import g.h.Y"))
    assert(!OrchSpecImports.covered(lines, "import c.d.Escalation.timerStartDescr"))
    assertEquals(OrchSpecImports.afterImports(lines), 11)
    assertEquals(OrchSpecImports.afterImports(Seq("package a", "", "object X")), -1)

  test("imports - from 3 new names of one object on as `*`, fewer stay single"):
    val lines = Seq("package a.b", "", "import c.d.Escalation.{", "  timerCancelDescr", "}")
    val wanted = Seq(
      "import c.d.Escalation.timerCancelDescr",
      "import c.d.Escalation.timerInformDescr",
      "import e.f.GetClient",
      "import c.d.Escalation.timerMessengerDescr",
      "import c.d.Escalation.timerStartDescr",
      "import g.h.A",
      "import g.h.B",
      "import k.l.X as Y"
    )
    assertEquals(
      OrchSpecImports.missing(lines, wanted),
      Seq("import c.d.Escalation.*", "import e.f.GetClient", "import g.h.A", "import g.h.B", "import k.l.X as Y")
    )

  test("processTypeOf - a C7/Op export goes to the project's engine"):
    assertEquals(OrchSpecGenerator.processTypeOf(BpmnProcessType.Op(), c8 = false), BpmnProcessType.Op())
    assertEquals(OrchSpecGenerator.processTypeOf(BpmnProcessType.C7(), c8 = false), BpmnProcessType.C7())

  test("processTypeOf - a C8 export in an Op project goes to the C8 path"):
    assertEquals(OrchSpecGenerator.processTypeOf(BpmnProcessType.Op(), c8 = true), BpmnProcessType.C8())

  test("processTypeOf - a C7 export in a C8 project goes to the C7 path"):
    assertEquals(OrchSpecGenerator.processTypeOf(BpmnProcessType.C8(), c8 = false), BpmnProcessType.C7())

  test("merge - the implementation of In stays: body of the class and companion, only parameters and examples from Orch Spec"):
    val existing =
      """package a.b.domain.proc.v1
        |
        |object Proc extends CompanyBpmnProcessDsl:
        |  val processName = "a-b-procV1"
        |  val descr: String = ""
        |
        |  case class In(
        |      receivingSystems: In.ReceivingSystems,
        |      inConfig: Option[InConfig] = None
        |  ) extends WithConfig[InConfig]:
        |    lazy val defaultConfig = InConfig.example
        |
        |    def containsGraviton =
        |      receivingSystems match
        |      case Some(rs) => rs.contains("GRAVITON")
        |      case _        => true
        |
        |  end In
        |
        |  object In:
        |    type ReceivingSystems = Option[String] | Seq[String]
        |
        |    given InOutCodec[ReceivingSystems] = CirceCodec.from(c => c.as[Option[String]], _ => Json.Null)
        |
        |    given ApiSchema[In]  = deriveApiSchema
        |    given InOutCodec[In] = customCodec
        |
        |    lazy val example        = In(
        |      receivingSystems = None
        |    )
        |    lazy val exampleMinimal = example
        |  end In
        |end Proc
        |""".stripMargin
    val block    =
      """// in object Proc einfügen
        |
        |  case class In(
        |      @description("where it goes")
        |      receivingSystems: Proc.In.ReceivingSystems,
        |      amount: Int,
        |      inConfig: Option[InConfig] = None
        |  ) extends WithConfig[InConfig]:
        |    lazy val defaultConfig = InConfig()
        |  end In
        |
        |  object In:
        |    given ApiSchema[In]  = deriveApiSchema
        |    given InOutCodec[In] = deriveInOutCodec
        |
        |    lazy val example = In(
        |      receivingSystems = None,
        |      amount = 1
        |    )
        |    lazy val exampleMinimal = example.copy(
        |      receivingSystems = None
        |    )
        |  end In
        |""".stripMargin
    val m = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block).merge(existing)
    // the parameters from Orch Spec
    assert(m.contains("      amount: Int,\n      inConfig: Option[InConfig] = None\n  ) extends WithConfig[InConfig]:"), m)
    // the body of the class stays - its own defaultConfig, not the generated one
    assert(m.contains("    lazy val defaultConfig = InConfig.example\n"), m)
    assert(!m.contains("InConfig()"), m)
    assert(m.contains("    def containsGraviton =\n"), m)
    // the companion stays - the alias, the own codecs
    assert(m.contains("    type ReceivingSystems = Option[String] | Seq[String]\n"), m)
    assert(m.contains("    given InOutCodec[In] = customCodec\n"), m)
    assert(!m.contains("deriveInOutCodec"), m)
    // the examples from Orch Spec
    assert(m.contains("    lazy val example = In(\n      receivingSystems = None,\n      amount = 1\n    )\n"), m)
    assert(m.contains("    lazy val exampleMinimal = example.copy(\n      receivingSystems = None\n    )\n  end In\nend Proc"), m)
    assertEquals(OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block).merge(m), m)

  test("merge - an enum In: the cases from Orch Spec, the companion keeps its own codec and decoders"):
    val existing =
      """package a.b.domain.proc.v1
        |
        |object Proc extends CompanyBpmnProcessDsl:
        |  val processName = "a-b-procV1"
        |  val descr: String = ""
        |
        |  enum In extends WithConfig[InConfig]:
        |    lazy val defaultConfig = InConfig()
        |
        |    case PersonalVisit(
        |        admissionTypeCode: AdmissionTypeCode,
        |        inConfig: Option[InConfig] = None
        |    )
        |    case CheckedUnder(
        |        admissionTypeCode: AdmissionTypeCode,
        |        inConfig: Option[InConfig] = None
        |    )
        |  end In
        |
        |  object In:
        |    given ApiSchema[In]   = deriveApiSchema
        |    given InOutCodec[In] = CirceCodec.from(decoder, deriveInOutEncoder)
        |    given InOutDecoder[In.PersonalVisit] = deriveInOutDecoder
        |    given InOutDecoder[In.CheckedUnder]  = deriveInOutDecoder
        |
        |    private lazy val decoder = new InOutDecoder[In]:
        |      final def apply(c: HCursor): Decoder.Result[In] =
        |        c.downField("admissionTypeCode").as[AdmissionTypeCode]
        |          .flatMap:
        |            case AdmissionTypeCode.PERSONAL_VISIT =>
        |              customDecodeAccumulating[In.PersonalVisit](c)
        |            case AdmissionTypeCode.CHECKED_UNDER  =>
        |              customDecodeAccumulating[In.CheckedUnder](c)
        |
        |    lazy val example = In.PersonalVisit(AdmissionTypeCode.PERSONAL_VISIT)
        |  end In
        |end Proc
        |""".stripMargin
    val block    =
      """// in object Proc einfügen
        |
        |  enum In:
        |    case PersonalVisit(
        |        @description("the type")
        |        admissionTypeCode: AdmissionTypeCode,
        |        visitor: String
        |    )
        |    case CheckedUnder(
        |        admissionTypeCode: AdmissionTypeCode
        |    )
        |  end In
        |
        |  object In:
        |    given ApiSchema[In]  = deriveApiSchema
        |    given InOutCodec[In] = deriveInOutCodec
        |
        |    lazy val example = In.PersonalVisit(
        |      admissionTypeCode = AdmissionTypeCode.PERSONAL_VISIT,
        |      visitor = "Max"
        |    )
        |  end In
        |""".stripMargin
    val m = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block).merge(existing)
    // the cases from Orch Spec
    assert(m.contains("        admissionTypeCode: AdmissionTypeCode,\n        visitor: String,\n"), m)
    // the companion stays - the own codec, the decoders of the cases, the decoder
    assert(m.contains("    given InOutCodec[In] = CirceCodec.from(decoder, deriveInOutEncoder)\n"), m)
    assert(m.contains("    given InOutDecoder[In.PersonalVisit] = deriveInOutDecoder\n"), m)
    assert(m.contains("    private lazy val decoder = new InOutDecoder[In]:\n"), m)
    assert(m.contains("              customDecodeAccumulating[In.CheckedUnder](c)\n"), m)
    assert(!m.contains("deriveInOutCodec"), m)
    // the example from Orch Spec
    assert(m.contains("      visitor = \"Max\"\n    )\n  end In\nend Proc"), m)
    assertEquals(OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block).merge(m), m)

  test("merge - an encoder or decoder of a case in the own code: no generated codec of it"):
    val existing =
      """package a.b.domain.proc.v1
        |
        |object Proc extends CompanyBpmnProcessDsl:
        |  val processName = "a-b-procV1"
        |  val descr: String = ""
        |
        |  enum In:
        |    case CreateAndSign(contractKey: Long)
        |    case Check(contractKey: Long)
        |    case Other(contractKey: Long)
        |  end In
        |
        |  object In:
        |    given ApiSchema[In]                   = deriveApiSchema
        |    given InOutCodec[In]                  = CirceCodec.from(decoder, encoder)
        |    given InOutEncoder[In.CreateAndSign]  = deriveInOutEncoder
        |    given dec: InOutDecoder[In.Check]     = deriveInOutDecoder
        |
        |    lazy val example: In = In.CreateAndSign(1L)
        |  end In
        |end Proc
        |""".stripMargin
    val block    =
      """// in object Proc einfügen
        |
        |  enum In:
        |    case CreateAndSign(
        |        contractKey: Long
        |    )
        |    case Check(
        |        contractKey: Long
        |    )
        |    case Other(
        |        contractKey: Long
        |    )
        |  end In
        |
        |  object In:
        |    given ApiSchema[In]  = deriveApiSchema
        |    given InOutCodec[In.CreateAndSign] = deriveInOutCodec
        |    given InOutCodec[In.Check] = deriveInOutCodec
        |    given InOutCodec[In.Other] = deriveInOutCodec
        |
        |    lazy val example: In = In.CreateAndSign(contractKey = 1L)
        |  end In
        |""".stripMargin
    val m = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block).merge(existing)
    // the own encoder / decoder (also with a name) - a codec of the same case would make it ambiguous
    assert(!m.contains("InOutCodec[In.CreateAndSign]"), m)
    assert(!m.contains("InOutCodec[In.Check]"), m)
    assert(m.contains("    given InOutEncoder[In.CreateAndSign]  = deriveInOutEncoder\n"), m)
    // a case without one of its own still gets its codec
    assert(m.contains("    given InOutCodec[In.Other] = deriveInOutCodec\n"), m)

  test("merge - the own companion has the codec of a case: no generated decoder for it next to it"):
    val existing =
      """package a.b.domain.proc.v1
        |
        |object Proc extends CompanyBpmnProcessDsl:
        |  val processName = "a-b-procV1"
        |  val descr: String = ""
        |
        |  enum In:
        |    case Standard(clientKey: Long)
        |    case FromOnboarding(clientKey: Long, pensionProduct: String)
        |  end In
        |
        |  object In:
        |    given ApiSchema[In]                    = deriveApiSchema
        |    given InOutCodec[In]                   = CirceCodec.from(decoder, encoder)
        |    given InOutCodec[In.Standard]          = deriveInOutCodec
        |    given codec: InOutCodec[In.FromOnboarding] = deriveInOutCodec
        |
        |    private lazy val decoder = new InOutDecoder[In]:
        |      final def apply(c: HCursor): Decoder.Result[In] =
        |        customDecodeAccumulating[In.Standard](c)
        |
        |    private lazy val encoder = new InOutEncoder[In]:
        |      final def apply(in: In): Json = in match
        |        case a: In.Standard       => a.asJson
        |        case a: In.FromOnboarding => a.asJson
        |
        |    lazy val example: In = In.Standard(1L)
        |  end In
        |end Proc
        |""".stripMargin
    val block    =
      """// in object Proc einfügen
        |
        |  enum In:
        |    case Standard(
        |        clientKey: Long
        |    )
        |    case FromOnboarding(
        |        clientKey: Long,
        |        pensionProduct: String
        |    )
        |    case Other(
        |        clientKey: Long
        |    )
        |  end In
        |
        |  object In:
        |    given ApiSchema[In]  = deriveApiSchema
        |    given InOutCodec[In] = CirceCodec.from(decoder, deriveInOutEncoder)
        |    given InOutDecoder[In.Standard] = deriveInOutDecoder
        |    given InOutDecoder[In.FromOnboarding] = deriveInOutDecoder
        |    given InOutDecoder[In.Other] = deriveInOutDecoder
        |    given InOutEncoder[In.Standard] = deriveInOutEncoder
        |    given InOutEncoder[In.Other] = deriveInOutEncoder
        |    given InOutDecoder[In.StandardX] = deriveInOutDecoder
        |
        |    private lazy val decoder: InOutDecoder[In] = (c: HCursor) =>
        |      customDecodeAccumulating[In.Standard](c)
        |
        |    lazy val example: In = In.Standard(clientKey = 1L)
        |  end In
        |""".stripMargin
    val m = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block).merge(existing)
    assert(!m.contains("InOutDecoder[In.Standard]"), m)
    // the codec is the encoder too - also where the own given has a name (`given codec: …`)
    assert(!m.contains("InOutEncoder[In.Standard]"), m)
    assert(m.contains("    given InOutEncoder[In.Other] = deriveInOutEncoder\n"), m)
    // the type is matched as a whole: the codec of `In.Standard` is not one of `In.StandardX`
    assert(m.contains("    given InOutDecoder[In.StandardX] = deriveInOutDecoder\n"), m)
    assert(!m.contains("InOutDecoder[In.FromOnboarding]"), m)
    // a case the own code has no codec for still gets its decoder
    assert(m.contains("    given InOutDecoder[In.Other] = deriveInOutDecoder\n"), m)
    assert(m.contains("    given InOutCodec[In.Standard]          = deriveInOutCodec\n"), m)
    assert(m.contains("    private lazy val decoder = new InOutDecoder[In]:\n"), m)

  test("merge - a class without body gets the generated one, a companion without givens gets them"):
    val existing =
      """package a.b.domain.proc.v1
        |
        |object Proc extends CompanyBpmnProcessDsl:
        |  val processName = "a-b-procV1"
        |
        |  case class In(
        |      amount: Int
        |  )
        |
        |  object In:
        |    type Amount = Int
        |    lazy val example = In(amount = 1)
        |  end In
        |end Proc
        |""".stripMargin
    val block    =
      """// in object Proc einfügen
        |
        |  case class In(
        |      amount: Int,
        |      inConfig: Option[InConfig] = None
        |  ) extends WithConfig[InConfig]:
        |    lazy val defaultConfig = InConfig()
        |  end In
        |
        |  object In:
        |    given ApiSchema[In]  = deriveApiSchema
        |    given InOutCodec[In] = deriveInOutCodec
        |
        |    lazy val example = In(
        |      amount = 2
        |    )
        |  end In
        |""".stripMargin
    val m = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block).merge(existing)
    assert(m.contains("  ) extends WithConfig[InConfig]:\n    lazy val defaultConfig = InConfig()\n  end In\n"), m)
    assert(m.contains("  object In:\n    given ApiSchema[In]  = deriveApiSchema\n    given InOutCodec[In] = deriveInOutCodec\n    type Amount = Int\n"), m)
    assert(m.contains("    lazy val example = In(\n      amount = 2\n    )\n  end In"), m)

  test("merge - members: a named given counts, a nested val does not, a missing one with all its lines, an example with a blank line"):
    val existing =
      """package a.b.domain.proc.v1
        |
        |object Proc extends CompanyBpmnProcessDsl:
        |  val processName = "a-b-procV1"
        |
        |  case class In(
        |      amount: Int
        |  ):
        |    def total =
        |      val defaultConfig = 1
        |      amount + defaultConfig
        |  end In
        |
        |  object In:
        |    given inOutCodec: InOutCodec[In] = customCodec
        |    given ApiSchema[In] = deriveApiSchema
        |
        |    lazy val example = In(
        |      amount = 1
        |
        |    )
        |  end In
        |end Proc
        |""".stripMargin
    val block    =
      """// in object Proc einfügen
        |
        |  case class In(
        |      amount: Int,
        |      inConfig: Option[InConfig] = None
        |  ) extends WithConfig[InConfig]:
        |    lazy val defaultConfig = InConfig(
        |      timer = "PT1M"
        |    )
        |  end In
        |
        |  object In:
        |    given ApiSchema[In]  = deriveApiSchema
        |    given InOutCodec[In] = deriveInOutCodec
        |
        |    lazy val example = In(
        |      amount = 2
        |    )
        |  end In
        |""".stripMargin
    val m = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block).merge(existing)
    // the nested val in `total` does not count - the generated defaultConfig comes, with all its lines
    assert(m.contains("  ) extends WithConfig[InConfig]:\n    lazy val defaultConfig = InConfig(\n      timer = \"PT1M\"\n    )\n    def total =\n"), m)
    // the named given is the codec of In - no second one
    assert(!m.contains("InOutCodec[In] = deriveInOutCodec"), m)
    assert(m.contains("    given inOutCodec: InOutCodec[In] = customCodec\n"), m)
    // the example with a blank line inside is replaced as a whole
    // (the empty InConfig follows - this In brings WithConfig[InConfig] into the object)
    assert(m.contains("    lazy val example = In(\n      amount = 2\n    )\n  end In\n\n  case class InConfig()"), m)
    assertEquals(OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block).merge(m), m)

  test("merge - an own codec in another form (implicit val, given … with) gets no second, generated one"):
    def existing(codec: String) =
      s"""package a.b.domain.proc.v1
         |
         |object Proc extends CompanyBpmnProcessDsl:
         |  val processName = "a-b-procV1"
         |
         |  case class In(
         |      amount: Int
         |  )
         |
         |  object In:
         |    $codec
         |    given ApiSchema[In] = deriveApiSchema
         |    lazy val example = In(amount = 1)
         |  end In
         |end Proc
         |""".stripMargin
    val block =
      """// in object Proc einfügen
        |
        |  case class In(
        |      amount: Int
        |  )
        |
        |  object In:
        |    given ApiSchema[In]  = deriveApiSchema
        |    given InOutCodec[In] = deriveInOutCodec
        |
        |    lazy val example = In(
        |      amount = 2
        |    )
        |  end In
        |""".stripMargin
    for codec <- Seq("implicit val inCodec: InOutCodec[In] = customCodec", "given InOutCodec[In] with customCodec") do
      val m = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block).merge(existing(codec))
      assert(!m.contains("InOutCodec[In] = deriveInOutCodec"), m)
      assert(m.contains(codec), m)

  test("merge - an own example as val, with modifiers or a type is replaced - not a second one"):
    def existing(example: String) =
      s"""package a.b.domain.proc.v1
         |
         |object Proc extends CompanyBpmnProcessDsl:
         |  val processName = "a-b-procV1"
         |
         |  case class In(
         |      amount: Int
         |  )
         |
         |  object In:
         |    given ApiSchema[In]  = deriveApiSchema
         |    given InOutCodec[In] = deriveInOutCodec
         |    def build(n: Int) =
         |      lazy val example = In(n)
         |      example
         |    $example
         |  end In
         |end Proc
         |""".stripMargin
    val block =
      """// in object Proc einfügen
        |
        |  case class In(
        |      amount: Int
        |  )
        |
        |  object In:
        |    given ApiSchema[In]  = deriveApiSchema
        |    given InOutCodec[In] = deriveInOutCodec
        |
        |    lazy val example = In(
        |      amount = 2
        |    )
        |  end In
        |""".stripMargin
    for example <- Seq("val example = In(1)", "override lazy val example = In(1)", "lazy val example: In = In(1)", "def example = In(1)") do
      val m = OrchSpecProcessObject("a.b.domain.proc.v1", "Proc", "a-b-procV1", block).merge(existing(example))
      assertEquals("""(?m)^    (?:\w+\s+)*(?:val|def) example\b""".r.findAllIn(m).size, 1, m)
      assert(m.contains("    lazy val example = In(\n      amount = 2\n    )\n  end In"), m)
      // the nested one in `build` stays
      assert(m.contains("      lazy val example = In(n)\n"), m)

  test("processTypeOf - a C8 export in a C8 project keeps the project's path"):
    val custom = BpmnProcessType.C8(os.rel / "bpmn8")
    assertEquals(OrchSpecGenerator.processTypeOf(custom, c8 = true), custom)

  test("imports - a brace in a comment or a string of an import line does not count"):
    val lines = Seq(
      "package a",
      "",
      "import x.{A, B} // see {docs",
      "import y.{",
      "  C, // the {first",
      "  D",
      "}",
      "",
      "object X:",
      "  val s = \"{\""
    )
    // after the closing `}` of the last import - not running on into the object
    assertEquals(OrchSpecImports.afterImports(lines), 7)
    assert(OrchSpecImports.covered(lines, "import x.A"))
    assert(OrchSpecImports.covered(lines, "import y.D"))
    assertEquals(OrchSpecImports.afterImports(Seq("package a", "import q.{E} // {", "", "object Y:")), 2)
    assertEquals(OrchSpecImports.afterImports(Seq("package a", "import q.{E} /* { */", "object Y:")), 2)

  test("imports - a multi-line import directly followed by code: new ones go after its `}`, not into the code"):
    val lines = Seq("package a", "import y.{", "  C,", "  D", "}", "object X:", "  val x = 1")
    assertEquals(OrchSpecImports.afterImports(lines), 5)

  test("imports - from 3 names `*` - not where the code imports the object with `*` already"):
    val wanted = Seq("import p.A", "import p.B", "import p.C")
    assertEquals(OrchSpecImports.missing(Seq("package a", "import q.X"), wanted), Seq("import p.*"))
    assertEquals(OrchSpecImports.missing(Seq("package a", "import p.*"), wanted), Seq.empty)
    // two new names only: as they are
    assertEquals(OrchSpecImports.missing(Seq("package a", "import p.A"), wanted), Seq("import p.B", "import p.C"))
    // `given` is no name `*` brings - it stays and does not count
    assertEquals(
      OrchSpecImports.missing(Seq("package a"), Seq("import p.A", "import p.B", "import p.given")),
      Seq("import p.A", "import p.B", "import p.given")
    )
    assertEquals(OrchSpecImports.missing(Seq("package a"), wanted :+ "import p.given"), Seq("import p.*", "import p.given"))

end OrchSpecGeneratorTest
