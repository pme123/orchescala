package orchescala.helper.dev.update

import orchescala.api.DependencyConfig

case class WorkerGenerator()(using config: DevConfig):

  lazy val generate: Unit =
    createOrUpdate(workerPath() / "WorkerApp.scala", workerApp)
    createOrUpdate(workerTestPath() / "WorkerTestApp.scala", workerTestApp)
    createOrUpdate(workerConfigPath / "logback.xml", logbackXml)
  end generate

  // initIn: the expression customInit returns - `???` if InitIn has required fields (fails until implemented)
  def createProcessWorker(setupElement: SetupElement, initIn: String = "InitIn()"): Unit =
    createWorker(setupElement, processWorker(initIn), processWorkerTest(initIn))

  def createEventWorker(setupElement: SetupElement): Unit =
    createWorker(setupElement, eventWorker, eventWorkerTest)

  def createWorker(
      setupElement: SetupElement,
      worker: SetupElement => String = processElement,
      workerTest: SetupElement => String = processElementTest
  ): Unit =
    createIfNotExists(
      workerPath(Some(setupElement)),
      worker(setupElement)
    )
    val test = workerTestPath(Some(setupElement))
    if !WorkerGenerator.testedBySpec(test) then createIfNotExists(test, workerTest(setupElement))
  end createWorker

  private lazy val companyName = config.companyName
  private lazy val workerApp   =
    createWorkerApp("WorkerApp")

  private lazy val workerTestApp =
    createWorkerApp(
      "WorkerTestApp",
      Some(config.apiProjectConfig.allDependencies),
      helperDoNotAdjustText
    )

  private def createWorkerApp(
      objName: String,
      dependencies: Option[Seq[DependencyConfig]] = None,
      resetText: String = helperHowToResetText
  ) =
    s"""$resetText
       |package ${config.projectPackage}.worker
       |
       |// sbt worker/${dependencies.map(_ => "Test/").getOrElse("")}run
       |object $objName extends CompanyWorkerApp:
       |  workers(
       |    ${dependencies.map(_ => "").getOrElse("//TODO add workers here")}
       |  )
       |  dependencies(
       |    ${
        dependencies
          .map:
            _.map(_.projectPackage + ".worker.WorkerApp")
              .mkString("WorkerApp,\n    ", ",\n    ", "")
          .getOrElse("")
      }
       |  )
       |end $objName""".stripMargin

  /** The body of `customInit`: the expression of the export (several lines - local values, then
    * `InitIn(…)` - go on with the indentation of the method body). Without an InitIn of its own
    * (`InitIn()`) the hint what the method is for.
    */
  private def initBody(initIn: String): String =
    if initIn.trim == "InitIn()" then
      s"""$initIn //TODO add variable initialisation (to simplify the process expressions) or remove function
         |    // NoInput() // if no initialization is needed""".stripMargin
    else if initIn.trim == "???" then "??? // TODO set the fields of the InitIn"
    else initIn.replace("\n", "\n    ")

  /** The expression as the value of `val out =` in the test: several lines as a block below it. */
  private def initValue(initIn: String): String =
    if initIn.contains("\n") then "\n      " + initIn.replace("\n", "\n      ") else s" $initIn"

  /** The imports `customInit` needs - one line each, after the import of the process. */
  private def importLines(imports: Seq[String]): String =
    imports.map(i => s"\nimport $i").mkString

  private[update] def processWorker(initIn: String, imports: Seq[String] = Seq.empty)(setupElement: SetupElement) =
    val SetupElement(_, processName, workerName, version) = setupElement
    s"""package ${config.projectPackage}
       |package worker.$processName${version.versionPackage}
       |
       |import ${config.projectPackage}.domain.$processName${version.versionPackage}.$workerName.*${importLines(imports)}
       |
       |class ${workerName}Worker extends CompanyInitWorkerDsl[In, Out, InitIn, InConfig]:
       |
       |  lazy val inOutExample = example
       |
       |  override def customInit(in: In): InitIn =
       |    ${initBody(initIn)}
       |
       |end ${workerName}Worker""".stripMargin
  end processWorker

  private[update] def eventWorker(setupElement: SetupElement) =
    val SetupElement(_, processName, workerName, version) = setupElement
    s"""package ${config.projectPackage}
       |package worker.$processName${version.versionPackage}
       |
       |import ${config.projectPackage}.domain.$processName${version.versionPackage}.$workerName.*
       |
       |class ${workerName}Worker extends CompanyValidationWorkerDsl[In]:
       |
       |  lazy val inOutExample = example
       |  
       |  // remove it if not needed
       |  override def validate(in: In): Either[WorkerError.ValidatorError, In] = super.validate(in)
       |
       |end ${workerName}Worker""".stripMargin
  end eventWorker

  private[update] def processElement(
      setupElement: SetupElement
  ) =
    val SetupElement(label, processName, workerName, version) = setupElement
    s"""package ${config.projectPackage}
       |package worker.$processName${version.versionPackage}
       |
       |import ${config.projectPackage}.domain.$processName${version.versionPackage}.$workerName.*
       |
       |class ${workerName}Worker extends Company${label.replace("Task", "")}WorkerDsl[In, Out${
        if label == "CustomTask" then "" else ", ServiceIn, ServiceOut"
      }]:
       |
       |${workerContent(label)}
       |
       |end ${workerName}Worker""".stripMargin
  end processElement

  private def workerContent(label: String)                  =
    if label == "CustomTask"
    then
      """  lazy val customTask = example
        |
        |  override def runWork(in: In): Either[WorkerError.CustomError, Out] =
        |    ???
        |  end runWork""".stripMargin
    else
      """
        |  lazy val serviceTask = example
        |
        |  override lazy val method = Method.GET
        |
        |  def apiUri(in: In) = uri"your/path/TODO"
        |
        |  override def querySegments(in: In) = ???
        |    // queryKeys(ks: String*)
        |    // queryKeyValues(kvs: (String, Any)*)
        |    // queryValues(vs: Any*)
        |
        |  override def inputHeaders(in: In) = ???
        |
        |  override def inputMapper(in: In): Option[ServiceIn] = ???
        |
        |  override def outputMapper(
        |      out: ServiceResponse[ServiceOut],
        |      in: In
        |  ) = ???
        |
        |""".stripMargin
  private[update] def processWorkerTest(initIn: String, imports: Seq[String] = Seq.empty)(setupElement: SetupElement) =
    workerTest(setupElement, imports):
      s"""
         |  test("customInit"):
         |    val in = In.example
         |    val out =${initValue(initIn)}
         |    assertEquals(
         |      worker.customInit(in),
         |      out
         |    )
         |  test("customInit minimal"):
         |    val in = In.exampleMinimal
         |    val out =${initValue(initIn)}
         |    assertEquals(
         |      worker.customInit(in),
         |      out
         |  )
         |""".stripMargin

  private[update] def eventWorkerTest(setupElement: SetupElement) =
    workerTest(setupElement):
      s"""
         |  test("validate"):
         |    val in = In.example
         |    assertEquals(
         |      worker.validate(in), 
         |      Right(in)
         |    )
         |  test("validate minimal"):
         |    val in = In.exampleMinimal
         |    assertEquals(
         |      worker.validate(in),
         |      Right(in)
         |    )
         |""".stripMargin

  private[update] def processElementTest(setupElement: SetupElement) =
    workerTest(setupElement):
      if setupElement.label == "CustomTask"
      then
        s"""
           |  test("runWork"):
           |    val in = In.example
           |    val out = Right(Out.example)
           |    assertEquals(
           |      worker.runWork(in),
           |      out
           |    )
           |  test("runWork minimal"):
           |    val in = In.exampleMinimal
           |    val out = Right(Out.exampleMinimal)
           |    assertEquals(
           |      worker.runWork(in),
           |      out
           |    )
           |""".stripMargin
      else
        s"""
           |  test("method"):
           |    assertEquals(worker.method, Method.???)
           |
           |  test("apiUri"):
           |    assertEquals(
           |      worker.apiUri(In.example).toString,
           |      s"NOT-SET/YourPath"
           |    )
           |    
           |  test("querySegments"):
           |    assertEquals(
           |      worker.querySegments(In.example),
           |      Seq(QuerySegmentOrParam.Key("inclInvalid"))
           |    )
           |    
           |  test("inputHeaders"):
           |    assertEquals(
           |      worker.inputHeaders(In.example),
           |      Map("Transaction-ID" -> "2343-2343")
           |    )
           |
           |  test("inputMapper"):
           |    assertEquals(
           |      worker.inputMapper(In.example),
           |      Some(ServiceIn.example)
           |    )
           |
           |  test("inputMapper minimal"):
           |    assertEquals(
           |      worker.inputMapper(In.exampleMinimal),
           |      Some(ServiceIn.exampleMinimal)
           |    )
           |
           |  test("outputMapper"):
           |    assertEquals(
           |      worker.outputMapper(
           |        ServiceOut.mock.toServiceResponse,
           |        In.example
           |      ),
           |      Right(Out.example)
           |    )
           |  test("outputMapper minimal"):
           |    assertEquals(
           |      worker.outputMapper(
           |        ServiceOut.mockMinimal.toServiceResponse,
           |        In.exampleMinimal
           |      ),
           |      Right(Out.exampleMinimal)
           |    )
           |
           |""".stripMargin
  end processElementTest

  private def workerTest(setupElement: SetupElement, imports: Seq[String] = Seq.empty)(tests: String) =
    val SetupElement(_, processName, workerName, version) = setupElement
    s"""package ${config.projectPackage}
       |package worker.$processName${version.versionPackage}
       |
       |import ${config.projectPackage}.domain.$processName${version.versionPackage}.$workerName.*
       |import ${config.projectPackage}.worker.$processName${version.versionPackage}.${workerName}Worker${importLines(imports)}
       |
       |//sbt worker/testOnly *${workerName}WorkerTest
       |class ${workerName}WorkerTest extends munit.FunSuite:
       |
       |  lazy val worker = ${workerName}Worker()
       |
       |$tests
       |
       |
       |end ${workerName}WorkerTest""".stripMargin
  end workerTest

  lazy val logbackXml =
    s"""<!-- DO NOT ADJUST. This file is replaced by `./helper.scala update` -->
       |<configuration>
       |    <appender name="STDOUT" class="ch.qos.logback.core.ConsoleAppender">
       |        <encoder>
       |            <pattern>%d{yyyy-MM-dd HH:mm:ss.SSS} [%thread] %-5level %logger{36} - %msg%n</pattern>
       |        </encoder>
       |    </appender>
       |
       |    <logger name="orchescala" level="INFO"/>
       |    <logger name="${config.companyName}" level="INFO"/>
       |    <logger name="org.camunda.bpm.client" level="INFO"/>
       |    <logger name="org.glassfish.jaxb" level="WARN"/>
       |    <logger name="com.sun.xml.bind" level="WARN"/>
       |
       |    <root level="WARN">
       |        <appender-ref ref="STDOUT" />
       |    </root>
       |</configuration>
       |""".stripMargin

  /** The worker of the element and its test, relative to the project - nothing is created. */
  private[update] def workerRel(setupElement: SetupElement): os.RelPath =
    ModuleConfig.workerModule.packagePath(config.projectPath) /
      setupElement.processName / setupElement.version.versionPath / s"${setupElement.bpmnName}Worker.scala"

  private[update] def workerTestRel(setupElement: SetupElement): os.RelPath =
    ModuleConfig.workerModule.packagePath(config.projectPath, mainOrTest = "test") /
      setupElement.processName / setupElement.version.versionPath / s"${setupElement.bpmnName}WorkerTest.scala"

  private def workerPath(setupElement: Option[SetupElement] = None) =
    val dir = config.projectDir / ModuleConfig.workerModule.packagePath(
      config.projectPath
    ) /
      setupElement
        .map: se =>
          os.rel / se.processName / se.version.versionPath
        .getOrElse(os.rel)

    os.makeDir.all(dir)
    dir / setupElement
      .map: se =>
        os.rel / s"${se.bpmnName}Worker.scala"
      .getOrElse(os.rel)
  end workerPath

  private def workerTestPath(setupElement: Option[SetupElement] = None) =
    val dir = config.projectDir / ModuleConfig.workerModule.packagePath(
      config.projectPath,
      mainOrTest = "test"
    ) /
      setupElement
        .map: se =>
          os.rel / se.processName / se.version.versionPath
        .getOrElse(os.rel)
    os.makeDir.all(dir)
    dir / setupElement
      .map: se =>
        os.rel / s"${se.bpmnName}WorkerTest.scala"
      .getOrElse(os.rel)
  end workerTestPath

  private lazy val workerConfigPath =
    val dir = config.projectDir / ModuleConfig.workerModule.packagePath(
      config.projectPath,
      isSourceDir = false
    )
    os.makeDir.all(dir)
    dir
  end workerConfigPath
end WorkerGenerator

object WorkerGenerator:
  /** The In, Out, InitIn, ServiceIn and ServiceOut an object sets to `NoInput` or `NoOutput`
    * (`type Out = NoOutput`) - by name, in any of the texts (the export's object, the code's).
    */
  private[update] def emptyBodies(objectName: String, texts: String*): Map[String, String] =
    texts.flatMap(ownLines(objectName, _)).collect { case EmptyBody(name, none) => name -> none }.toMap

  // the lines of `object X` - up to the next line that starts at the margin (another object of the file)
  private def ownLines(objectName: String, text: String): Seq[String] =
    text.linesIterator.toSeq
      .dropWhile(l => !l.matches(s"object ${java.util.regex.Pattern.quote(objectName)}\\b.*"))
      .drop(1)
      .takeWhile(l => l.isBlank || l.head.isWhitespace)

  // a member of the object itself (two blanks) - not one of an object in it
  private val EmptyBody = """  type\s+(In|Out|InitIn|ServiceIn|ServiceOut)\s*=\s*(NoInput|NoOutput)\b.*""".r

  /** Such a type has no example and is not created by its name: `NoInput()` / `NoOutput()` stands
    * where the generated code writes `Out.example`, `Out.exampleMinimal` or `InitIn()`.
    */
  private[update] def withEmptyBodies(content: String, empty: Map[String, String]): String =
    empty.foldLeft(content):
      case (text, (name, none)) =>
        text
          .replaceAll(s"(?<![\\w.])$name\\.(?:exampleMinimal|example)\\b", s"$none()")
          .replaceAll(s"(?<![\\w.])$name\\(\\)", s"$none()")

  /** The spec a project may test a worker with instead of the generated test -
    * `MyWorkerSpec.scala` next to `MyWorkerTest.scala` (a worker that composes other workers).
    * By this name and in the same folder only: a spec named otherwise or kept elsewhere is not
    * found, the test is then created as before.
    */
  def specOf(test: os.Path): Option[os.Path] =
    Option.when(test.last.endsWith(testSuffix)):
      test / os.up / (test.last.stripSuffix(testSuffix) + "WorkerSpec.scala")

  private val testSuffix = "WorkerTest.scala"

  /** The project tests the worker with a spec and has no generated test: none is created. A test
    * that exists stays what it is - it is the project's, with or without a spec next to it. A
    * file that is not the test of a worker has no spec.
    */
  def testedBySpec(test: os.Path): Boolean =
    specOf(test).exists(os.isFile) && !os.isFile(test)
end WorkerGenerator
