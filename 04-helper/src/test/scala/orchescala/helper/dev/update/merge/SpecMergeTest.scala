package orchescala.helper.dev.update.merge

import munit.FunSuite
import orchescala.api.{ApiProjectConfig, ModuleType, VersionConfig}
import orchescala.helper.dev.update.{MergeReport, ModuleConfig, OrchSpecGenerator, OrchSpecMergeCommand, SetupElement, WorkerGenerator}
import orchescala.helper.util.DevConfig

/** The merge from Orch Spec: the export of the spec before (base) and after (new) against the
  * code of the project - the cases of the requirement. The export is the real output of
  * Orch Spec's `tools/spec2export.ts` for its test spec (`04-orch-spec/tests/fixtures/spec-folder`).
  */
class SpecMergeTest extends FunSuite:

  private lazy val order: ProcessExport =
    SpecExport.fromJson(os.read(os.resource / "orch-spec" / "order-export.json")).processes.head

  private val workerApp =
    """package acme.demo.worker
      |
      |object WorkerApp extends CompanyWorkerApp:
      |  workers(
      |    //TODO add workers here
      |  )
      |  dependencies(
      |  )
      |end WorkerApp
      |""".stripMargin

  private val apiCreator =
    """package acme.demo.api
      |
      |object ApiProjectCreator extends CompanyProjectCreator:
      |  document(
      |  )
      |end ApiProjectCreator
      |""".stripMargin

  /** A project `acme-demo` in a temporary folder - with an empty WorkerApp and ApiProjectCreator. */
  private def inProject(body: DevConfig ?=> os.Path => Unit): Unit =
    val root = os.temp.dir(prefix = "spec-merge-")
    val dir  = root / "acme-demo"
    os.makeDir(dir)
    try
      os.dynamicPwd.withValue(dir):
        given DevConfig = DevConfig(
          ApiProjectConfig(
            "acme-demo",
            VersionConfig("0.1.0-SNAPSHOT"),
            Seq.empty,
            Seq.empty,
            Seq.empty,
            ModuleType.projectModules
          )
        )
        os.write(dir / workerAppRel, workerApp, createFolders = true)
        os.write(dir / apiCreatorRel, apiCreator, createFolders = true)
        body(dir)
    finally os.remove.all(root)
  end inProject

  private def workerAppRel(using config: DevConfig)  =
    ModuleConfig.workerModule.packagePath(config.projectPath) / "WorkerApp.scala"
  private def apiCreatorRel(using config: DevConfig) =
    ModuleConfig.apiModule.packagePath(config.projectPath) / "ApiProjectCreator.scala"

  private def file(project: os.Path, name: String): os.Path =
    os.walk(project).find(_.last == name).getOrElse(fail(s"$name not in the project"))
  private def path(project: os.Path, name: String): String =
    file(project, name).relativeTo(project).toString

  private def run(
      project: os.Path,
      before: Seq[SpecEntry],
      after: Seq[SpecEntry],
      onConflict: OnConflict = OnConflict.KeepCode,
      formatter: XmlFormatter = XmlFormatter.default,
      remove: Boolean = false
  )(using DevConfig): (MergePlan, MergeResult) =
    val plan = SpecMerge.plan(project, before, after, formatter = formatter)
    plan -> SpecMerge.merge(project, plan, onConflict, if remove then plan.removals.map(_.path).toSet else Set.empty)

  private def actionOf(plan: MergePlan, project: os.Path, name: String): Action =
    plan.files.find(_.path == path(project, name)).map(_.action).getOrElse(fail(s"$name not in the plan"))

  private def editScala(e: ProcessExport)(change: String => String): ProcessExport = e.copy(scala = change(e.scala))

  private def editFile(project: os.Path, name: String)(change: String => String): Unit =
    val f = file(project, name)
    os.write.over(f, change(os.read(f)))

  /** The export without the file of an object (its section in the Scala export). */
  private def withoutObject(e: ProcessExport, name: String): ProcessExport =
    val rule  = "// " + "─" * 72
    val parts = e.scala.split(java.util.regex.Pattern.quote(rule + "\n"), -1).toSeq
    // a file comes as …, "path\n", "content", … - the rule before its path goes to the next path
    val at    = parts.indexWhere(_.contains(s"/$name.scala"))
    e.copy(scala = parts.patch(at, Nil, 2).mkString(rule + "\n"))

  /** A second custom task: CheckOrder copied as SendMail. */
  private def withSendMail(e: ProcessExport): ProcessExport =
    val rule  = "// " + "─" * 72
    val start = e.scala.indexOf(s"$rule\n// 01-domain/src/main/scala/acme/demo/domain/order/v1/CheckOrder.scala")
    val end   = e.scala.indexOf(rule, e.scala.indexOf("end CheckOrder"))
    val copy  = e.scala.substring(start, end).replace("CheckOrder", "SendMail").replace("checkOrder", "sendMail")
    e.copy(scala = e.scala.substring(0, end) + copy + e.scala.substring(end))

  test("a new process: everything created, registered in the WorkerApp and the ApiProjectCreator"):
    inProject: project =>
      val (plan, result) = run(project, Seq.empty, Seq(order))
      assertEquals(plan.withAction(Action.conflict), Seq.empty)
      for name <- Seq("Order.scala", "CheckOrder.scala", "ApproveOrderUT.scala", "Customer.scala", "demo-orderV1.bpmn",
          "OrderWorker.scala", "CheckOrderWorker.scala", "CheckOrderWorkerTest.scala", "OrderSimulation.scala")
      do assertEquals(actionOf(plan, project, name), Action.create, name)
      assertEquals(actionOf(plan, project, "WorkerApp.scala"), Action.merged)
      assert(result.written.contains(path(project, "CheckOrderWorker.scala")))
      val app = os.read(project / workerAppRel)
      assert(app.contains("    orderWorkers,"), app)
      assert(app.contains("      CheckOrderWorker(),"), app)
      val api = os.read(project / apiCreatorRel)
      assert(api.contains("api(Order.example)("), api)
      assert(api.contains("      ApproveOrderUT.example,"), api)

  test("twice the same export: all unchanged"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      val plan = SpecMerge.plan(project, Seq(order), Seq(order))
      assertEquals(plan.files.filterNot(_.action == Action.unchanged), Seq.empty)
      assert(!plan.hasChanges)

  test("the developer changed, Orch Spec not: the code stays"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      editFile(project, "CheckOrderWorker.scala")(_.replace("???", "Right(Out(ok = true))"))
      editFile(project, "CheckOrder.scala")(_.replace("end CheckOrder", "  lazy val own = 1\nend CheckOrder"))
      val (plan, _) = run(project, Seq(order), Seq(order))
      assertEquals(actionOf(plan, project, "CheckOrderWorker.scala"), Action.unchanged)
      assertEquals(actionOf(plan, project, "CheckOrder.scala"), Action.unchanged)
      assert(os.read(file(project, "CheckOrder.scala")).contains("lazy val own = 1"))

  test("Orch Spec changed, the developer not: the new one is taken - merged into the code"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      val changed   = editScala(order)(_.replace("ok = true", "ok = false"))
      val (plan, _) = run(project, Seq(order), Seq(changed))
      assertEquals(actionOf(plan, project, "CheckOrder.scala"), Action.merged)
      assert(os.read(file(project, "CheckOrder.scala")).contains("ok = false"))

  test("both changed the same file in different places: merged"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      editFile(project, "CheckOrder.scala")(_.replace("end CheckOrder", "  lazy val own = 1\nend CheckOrder"))
      val changed   = editScala(order)(_.replace("ok = true", "ok = false"))
      val (plan, _) = run(project, Seq(order), Seq(changed))
      assertEquals(actionOf(plan, project, "CheckOrder.scala"), Action.merged)
      val merged    = os.read(file(project, "CheckOrder.scala"))
      assert(merged.contains("ok = false") && merged.contains("lazy val own = 1"), merged)

  test("both changed the same member: the one of Orch Spec comes in - the code is the basis, nothing conflicts"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      editFile(project, "CheckOrder.scala")(_.replace("ok = true", "ok = true // as the developer wants it")
        .replace("end CheckOrder", "  lazy val own = 1\nend CheckOrder"))
      val changed        = editScala(order)(_.replace("ok = true", "ok = false"))
      val (plan, result) = run(project, Seq(order), Seq(changed), OnConflict.Markers)
      assertEquals(plan.withAction(Action.conflict), Seq.empty)
      assertEquals(actionOf(plan, project, "CheckOrder.scala"), Action.merged)
      val merged         = os.read(file(project, "CheckOrder.scala"))
      assert(merged.contains("ok = false") && !merged.contains("as the developer") && merged.contains("lazy val own = 1"), merged)
      assert(!merged.contains("<<<<<<<"), merged)
      assert(result.written.contains(path(project, "CheckOrder.scala")))

  test("the code differed from the spec before (a generated member changed by hand): the file changes without a change of the spec - the plan says it is not from the change"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      editFile(project, "CheckOrder.scala")(_.replace("ok = true", "ok = false"))
      val plan = SpecMerge.plan(project, Seq(order), Seq(order))
      assertEquals(actionOf(plan, project, "CheckOrder.scala"), Action.merged)
      assertEquals(plan.drifted.map(f => f.path -> f.drift), Seq(path(project, "CheckOrder.scala") -> Some(Drift.only)))
      val json = plan.toJsonString
      assert(json.contains("\"drift\" : \"only\""), json)
      assertEquals(MergePlan.fromJson(json), plan)
      val out  = new java.io.ByteArrayOutputStream
      Console.withOut(out)(MergeReport.printPlan(plan, project))
      assert(out.toString.contains("not from this change of the spec"), out.toString)
      assert(out.toString.contains("1 of these file(s) change without this change of the spec"), out.toString)

  test("the code differed from the spec before, and the spec changes the file too: said as well"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      editFile(project, "CheckOrder.scala")(_.replace("ok = true", "ok = true // as the developer wants it"))
      val plan = SpecMerge.plan(project, Seq(order), Seq(editScala(order)(_.replace("ok = true", "ok = false"))))
      assertEquals(plan.drifted.map(f => f.path -> f.drift), Seq(path(project, "CheckOrder.scala") -> Some(Drift.also)))

  test("code and spec in sync before: nothing is said to differ - a change of the spec, an own member of the developer"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      editFile(project, "CheckOrder.scala")(_.replace("end CheckOrder", "  lazy val own = 1\nend CheckOrder"))
      val plan = SpecMerge.plan(project, Seq(order), Seq(editScala(order)(_.replace("ok = true", "ok = false"))))
      assertEquals(actionOf(plan, project, "CheckOrder.scala"), Action.merged)
      assertEquals(plan.drifted, Seq.empty)
      assert(!plan.toJsonString.contains("\"drift\""))

  test("a class only the code has: asked - it stays without a yes, goes with one"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      editFile(project, "CheckOrder.scala")(_ + "\ncase class Helper(x: Int)\n")
      val (plan, kept) = run(project, Seq(order), Seq(order))
      val checkOrder   = plan.files.find(_.path == path(project, "CheckOrder.scala")).get
      assertEquals(checkOrder.removal.map(_.names), Some(Seq("Helper")))
      assertEquals(kept.removed, Seq.empty)
      assert(os.read(file(project, "CheckOrder.scala")).contains("case class Helper"))
      val (_, gone)    = run(project, Seq(order), Seq(order), remove = true)
      assertEquals(gone.removed, Seq("Helper"))
      val code         = os.read(file(project, "CheckOrder.scala"))
      assert(!code.contains("Helper") && code.endsWith("end CheckOrder\n"), code)

  test("removed in Orch Spec: its file asked - it stays without a yes, its registration goes"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      editFile(project, "ApproveOrderUT.scala")(_.replace("end ApproveOrderUT", "  lazy val own = 1\nend ApproveOrderUT"))
      val removed   = withoutObject(order, "ApproveOrderUT")
      val approve   = path(project, "ApproveOrderUT.scala")
      val (plan, r) = run(project, Seq(order), Seq(removed))
      val file      = plan.files.find(_.path == approve).get
      assertEquals(file.removal, Some(Removal(Seq("ApproveOrderUT"), None)))
      assertEquals(r.deleted, Seq.empty)
      assert(os.exists(project / os.RelPath(approve)))
      val api       = os.read(project / apiCreatorRel)
      assert(!api.contains("ApproveOrderUT.example"), api)
      assert(api.contains("CheckOrder.example"), api)

  test("removed in Orch Spec: with a yes its file goes"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      val approve   = path(project, "ApproveOrderUT.scala")
      val (_, r)    = run(project, Seq(order), Seq(withoutObject(order, "ApproveOrderUT")), remove = true)
      assertEquals(r.deleted, Seq(approve))
      assertEquals(r.removed, Seq("ApproveOrderUT"))
      assert(!os.exists(project / os.RelPath(approve)))

  test("a file next to the domain classes that Orch Spec does not know: asked - not a service or process object"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      val dir     = file(project, "CheckOrder.scala") / os.up
      os.write(dir / "Old.scala", "package acme.demo.domain\npackage order.v1\n\ncase class Old(x: Int)\n")
      os.write(dir / "OtherTask.scala", "package acme.demo.domain\npackage order.v1\n\nobject OtherTask:\n  val topicName = \"x\"\n")
      // only the folder of the export - not one below it
      os.write(dir / "extra" / "Deeper.scala", "package acme.demo.domain\npackage order.v1.extra\n\ncase class Deeper(x: Int)\n", createFolders = true)
      val plan    = SpecMerge.plan(project, Seq(order), Seq(order))
      assertEquals(plan.removals.map(f => f.path -> f.removal.get.names), Seq((dir / "Old.scala").relativeTo(project).toString -> Seq("Old")))

  test("a file next to the domain classes that the folder still uses: not asked - the trait of an API its services extend"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      val dir = file(project, "CheckOrder.scala") / os.up
      // the API's trait of a collection, its service extends it - an orchestration exported into the same API
      os.write(dir / "OrderV1.scala", "package acme.demo.domain\npackage order.v1\n\ntrait OrderV1\n")
      os.write(dir / "GetOrder.scala", "package acme.demo.domain\npackage order.v1\n\nobject GetOrder extends OrderV1:\n  val topicName = \"acme-demo-orderV1.GetOrder\"\n")
      os.write(dir / "Old.scala", "package acme.demo.domain\npackage order.v1\n\ncase class Old(x: Int)\n")
      // only mentioned - in a comment, a text: no use, it is asked
      os.write(dir / "Stale.scala", "package acme.demo.domain\npackage order.v1\n\ncase class Stale(x: Int)\n")
      os.write(dir / "Mentions.scala", "package acme.demo.domain\npackage order.v1\n\n// once like Stale\n/** see Stale */\nobject Mentions:\n  val text = \"Stale\"\n")
      val plan = SpecMerge.plan(project, Seq(order), Seq(order))
      assertEquals(plan.removals.map(_.path.split('/').last).sorted, Seq("Mentions.scala", "Old.scala", "Stale.scala"))

  test("a file next to the domain classes that other code of the project uses: not asked - a worker imports it"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      val dir = file(project, "CheckOrder.scala") / os.up
      // a class only a worker uses (`ClientRead`), and one nothing uses
      os.write(dir / "OrderRead.scala", "package acme.demo.domain\npackage order.v1\n\ncase class OrderRead(x: Int)\n")
      os.write(dir / "Old.scala", "package acme.demo.domain\npackage order.v1\n\ncase class Old(x: Int)\n")
      os.write(project / "03-worker" / "src" / "main" / "scala" / "acme" / "demo" / "worker" / "MapWorker.scala",
        "package acme.demo.worker\n\nimport acme.demo.domain.order.v1.OrderRead\n\nobject MapWorker:\n  def read(x: Int) = OrderRead(x)\n", createFolders = true)
      // the type mappers of the code: never asked, used or not
      os.write(dir / "TypeMappers.scala", "package acme.demo.domain\npackage order.v1\n\nobject TypeMappers:\n  extension (x: Int) def toText: String = x.toString\n")
      // what a build leaves is no use
      os.write(project / "target" / "Uses.scala", "object Uses:\n  val o = Old(1)\n", createFolders = true)
      val plan = SpecMerge.plan(project, Seq(order), Seq(order))
      assertEquals(plan.removals.map(_.path.split('/').last), Seq("Old.scala"))

  test("what code uses, not what it mentions: comments and texts left out"):
    // what stays and what goes - not the exact spaces
    def reads(code: String, used: String, gone: String) =
      val read = SpecMerge.codeOnly(code)
      assert(read.contains(used) && !read.contains(gone), s"$code\n-> $read")
    reads("val a = Used // Stale\n/* Stale\n */ val b = \"Stale\" + \"\"\"Stale\"\"\"", "Used", "Stale")
    // a comment start in a text, a quote as a char, an interpolation with a text (and a brace) in it,
    // nested comments: read as the compiler does - the code after them stays
    reads("val p = \"/files/*\"; Used1 /* Stale */", "Used1", "Stale")
    reads("val q = '\"'; Used2 '\\'' // Stale", "Used2", "Stale")
    reads("s\"${f(\"x\")} Stale\" + Used3", "Used3", "Stale")
    reads("s\"${m(\"}\")} Stale\" + Used6", "Used6", "Stale")
    reads("s\"${Inner} Stale\"", "Inner", "Stale")
    reads("/* a /* b */ Stale */ Used4", "Used4", "Stale")
    reads("\"\"\"a \"Stale\" b\"\"\"\" Used5", "Used5", "Stale")
    // `$name` is code, `$$` a dollar; an escaped char (`'\u0041'`) before a quote char
    reads("s\"$Named Stale $$x\"", "Named", "Stale")
    reads("val c = '\\u0041'; val d = '\"'; Used7 // Stale", "Used7", "Stale")
    assert(SpecMerge.isWorkerCode(os.rel / "worker" / "GetClientWorker.scala"))
    assert(SpecMerge.isWorkerCode(os.rel / "worker" / "GetClientWorkerTest.scala"))
    assert(!SpecMerge.isWorkerCode(os.rel / "bpmn" / "order.bpmn"))
    assert(!SpecMerge.isWorkerCode(os.rel / "worker" / "exports.scala"))

  test("a file next to the domain classes with more than classes: only its classes go - a helper of its own stays"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      val dir     = file(project, "CheckOrder.scala") / os.up
      // a helper file: an extension and a top-level def - no class: nothing asked
      val helpers = "package acme.demo.domain\npackage order.v1\n\nextension (o: CheckOrder.In)\n  def short: String = o.toString.take(3)\n\ndef twice(x: Int): Int = 2 * x\n"
      os.write(dir / "Helpers.scala", helpers)
      // a class with an extension of its own: the class asked, the extension stays
      os.write(dir / "Old.scala", "package acme.demo.domain\npackage order.v1\n\ncase class Old(x: Int)\n\nextension (o: Old)\n  def y: Int = o.x\n")
      // a file that is no UTF-8: not asked, the plan goes on
      os.write(dir / "Latin1.scala", Array[Byte](99, 108, 97, 115, 115, 32, -28, 10))
      // `topicName` only in a comment: no service object
      os.write(dir / "Said.scala", "package acme.demo.domain\npackage order.v1\n\n// not the topicName of a service\ncase class Said(x: Int)\n")
      val (plan, result) = run(project, Seq(order), Seq(order), remove = true)
      assertEquals(plan.removals.map(_.path.split('/').last).sorted, Seq("Old.scala", "Said.scala"))
      assertEquals(os.read(dir / "Helpers.scala"), helpers)
      assertEquals(os.read(dir / "Old.scala"), "package acme.demo.domain\npackage order.v1\n\nextension (o: Old)\n  def y: Int = o.x\n")
      assert(!os.exists(dir / "Said.scala"))
      assertEquals(result.removed.sorted, Seq("Old", "Said"))
      assertEquals(result.removedIn.map(_.split('/').last).sorted, Seq("Old.scala", "Said.scala"))

  test("a folder another process shares: nothing of it asked - its classes may be that process's"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      val dir  = file(project, "CheckOrder.scala") / os.up
      os.write(dir / "OtherProcess.scala", "package acme.demo.domain\npackage order.v1\n\nobject OtherProcess:\n  final val processName = \"demo-other\"\n")
      os.write(dir / "OtherIn.scala", "package acme.demo.domain\npackage order.v1\n\ncase class OtherIn(x: Int)\n")
      val plan = SpecMerge.plan(project, Seq(order), Seq(order))
      assertEquals(plan.removals, Seq.empty)

  test("a removal is never written over a conflict - with or without markers"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      val rel     = os.RelPath(path(project, "CheckOrder.scala"))
      val before  = os.read(project / rel)
      val hash    = SpecMerge.plan(project, Seq(order), Seq(order)).files.find(_.path == rel.toString).get.codeHash
      val planned = PlannedFile(rel.toString, Owner.generated, Action.conflict, hash, None, removal = Some(Removal(Seq("Old"), Some("gone"))))
      val plan    = MergePlan("demo-order", Seq(planned))
      for onConflict <- Seq(OnConflict.KeepCode, OnConflict.Markers) do
        val result = SpecMerge.merge(project, plan, onConflict, remove = Set(rel.toString))
        assertEquals(os.read(project / rel), before, onConflict)
        assertEquals(result.removed, Seq.empty, onConflict)

  test("a worker the project tests with a spec (…WorkerSpec): no generated …WorkerTest next to it"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      // the developer made the test a spec - as for a worker that composes other workers
      val test = file(project, "CheckOrderWorkerTest.scala")
      os.move(test, test / os.up / "CheckOrderWorkerSpec.scala")
      val (plan, _) = run(project, Seq(order), Seq(order))
      assert(os.walk(project).forall(_.last != "CheckOrderWorkerTest.scala"))
      assert(plan.files.forall(!_.path.endsWith("CheckOrderWorkerTest.scala")), plan.files.map(_.path))
      // the missing test is nothing to the plan: no removal (of the test or the spec), no conflict
      assertEquals(plan.removals.map(_.path), Seq.empty)
      assertEquals(plan.withAction(Action.conflict), Seq.empty)
      // the worker of the process has no spec: its test stays as it is
      assertEquals(actionOf(plan, project, "OrderWorkerTest.scala"), Action.unchanged)

  test("a worker with a spec and a test: the test is the project's - it stays, as without a spec"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      val test = file(project, "CheckOrderWorkerTest.scala")
      os.write(WorkerGenerator.specOf(test).get, "// the spec of the project")
      val (plan, _) = run(project, Seq(order), Seq(order))
      assertEquals(actionOf(plan, project, "CheckOrderWorkerTest.scala"), Action.unchanged)
      assert(os.isFile(test))

  test("createWorker (the setup): no test next to a spec - a test that exists stays, a missing one is created"):
    inProject: project =>
      def tests = os.walk(project).filter(_.last.endsWith("WorkerTest.scala")).map(_.last).toSet
      // without a spec: worker and test
      WorkerGenerator().createWorker(SetupElement("CustomTask", "order", "SendMail", Some(1)))
      assertEquals(tests, Set("SendMailWorkerTest.scala"))
      val test = file(project, "SendMailWorkerTest.scala")
      // a spec next to the test: the test stays
      os.write(WorkerGenerator.specOf(test).get, "// the spec of the project")
      WorkerGenerator().createWorker(SetupElement("CustomTask", "order", "SendMail", Some(1)))
      assert(os.isFile(test))
      // only the spec: no test is created again
      os.remove(test)
      WorkerGenerator().createWorker(SetupElement("CustomTask", "order", "SendMail", Some(1)))
      assertEquals(tests, Set.empty[String])
      // written into the project of the test - the config takes its directory from there
      assert(file(project, "SendMailWorker.scala").startsWith(project))
      // a file that is not the test of a worker has no spec
      assertEquals(WorkerGenerator.specOf(project / "SendMailWorker.scala"), None)
      assert(!WorkerGenerator.testedBySpec(project / "SendMailWorker.scala"))

  test("a new step (custom task): its object and worker created, the worker registered"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      val (plan, _) = run(project, Seq(order), Seq(withSendMail(order)))
      for name <- Seq("SendMail.scala", "SendMailWorker.scala", "SendMailWorkerTest.scala") do
        assertEquals(actionOf(plan, project, name), Action.create, name)
      assertEquals(actionOf(plan, project, "WorkerApp.scala"), Action.merged)
      assertEquals(actionOf(plan, project, "CheckOrderWorker.scala"), Action.unchanged)
      val app       = os.read(project / workerAppRel)
      assert(app.contains("      SendMailWorker(),") && app.contains("      CheckOrderWorker(),"), app)
      // and away again
      val (back, _) = run(project, Seq(withSendMail(order)), Seq(order))
      assertEquals(actionOf(back, project, "WorkerApp.scala"), Action.merged)
      assert(!os.read(project / workerAppRel).contains("SendMailWorker"), os.read(project / workerAppRel))
      assert(os.walk(project).forall(_.last != "SendMailWorker.scala"))

  test("a process removed as a whole: its files deleted, its blocks out of the registrations"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      val (plan, _) = run(project, Seq(order), Seq.empty, remove = true)
      assertEquals(plan.withAction(Action.conflict), Seq.empty)
      assert(os.walk(project).forall(_.last != "CheckOrder.scala"))
      assertEquals(os.read(project / workerAppRel), workerApp)
      assertEquals(os.read(project / apiCreatorRel), apiCreator)

  test("a BPMN where Orch Spec changed only the layout: no conflict with the developer's change"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      editFile(project, "demo-orderV1.bpmn")(_.replace("""name="approve order"""", """name="approve the order""""))
      val layout    = order.copy(bpmn = order.bpmn.map(_.replace("""<dc:Bounds x="100" y="100"""", """<dc:Bounds x="120" y="100"""")))
      val (plan, _) = run(project, Seq(order), Seq(layout))
      assertEquals(actionOf(plan, project, "demo-orderV1.bpmn"), Action.merged)
      val bpmn      = os.read(file(project, "demo-orderV1.bpmn"))
      assert(bpmn.contains("approve the order") && bpmn.contains("""x="120""""), bpmn)

  test("a BPMN where both moved the same shape: merged - the code's layout stays, with a note"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      editFile(project, "demo-orderV1.bpmn")(_.replace("""x="100" y="100"""", """x="150" y="100""""))
      val moved     = order.copy(bpmn = order.bpmn.map(_.replace("""<dc:Bounds x="100" y="100"""", """<dc:Bounds x="120" y="100"""")))
      val (plan, _) = run(project, Seq(order), Seq(moved))
      val bpmn      = plan.files.find(_.path.endsWith("demo-orderV1.bpmn")).get
      assertEquals(bpmn.action, Action.merged)
      assert(bpmn.note.exists(_.contains("Layout of StartEvent")), bpmn.note)
      assert(os.read(file(project, "demo-orderV1.bpmn")).contains("""x="150""""))

  /** A formatter for the test: the lines without their indentation. */
  private object Unindent extends XmlFormatter:
    def format(texts: Map[String, String]): Map[String, String] =
      texts.view.mapValues(_.linesIterator.map(_.trim).mkString("", "\n", "\n")).toMap

  test("a BPMN in another form in the code: formatted before the comparison - no conflict, written formatted"):
    inProject: project =>
      run(project, Seq.empty, Seq(order), formatter = Unindent)
      // the Modeler indents differently
      editFile(project, "demo-orderV1.bpmn")(_.linesIterator.map("    " + _).mkString("\n"))
      val layout    = order.copy(bpmn = order.bpmn.map(_.replace("""<dc:Bounds x="100" y="100"""", """<dc:Bounds x="120" y="100"""")))
      val unformed  = SpecMerge.plan(project, Seq(order), Seq(layout), formatter = NoXmlFormatter)
      assertEquals(actionOf(unformed, project, "demo-orderV1.bpmn"), Action.conflict)
      val (plan, _) = run(project, Seq(order), Seq(layout), formatter = Unindent)
      assertEquals(actionOf(plan, project, "demo-orderV1.bpmn"), Action.update)
      val bpmn      = os.read(file(project, "demo-orderV1.bpmn"))
      assert(bpmn.contains("""x="120"""") && !bpmn.contains("    <"), bpmn)
      // only the form differs: unchanged, the file is not touched
      editFile(project, "demo-orderV1.bpmn")(_.linesIterator.map("  " + _).mkString("\n"))
      assertEquals(actionOf(SpecMerge.plan(project, Seq(order), Seq(layout), formatter = Unindent), project, "demo-orderV1.bpmn"), Action.unchanged)

  test("a file changed between check and merge: the merge aborts, nothing is written"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      val plan    = SpecMerge.plan(project, Seq(order), Seq(withSendMail(editScala(order)(_.replace("ok = true", "ok = false")))))
      editFile(project, "CheckOrderWorker.scala")(_ + "// later\n")
      val app     = os.read(project / workerAppRel)
      val aborted = intercept[MergeAborted](SpecMerge.merge(project, plan, OnConflict.KeepCode))
      assertEquals(aborted.changed, Seq(path(project, "CheckOrderWorker.scala")))
      assert(os.read(file(project, "CheckOrder.scala")).contains("ok = true"))
      assertEquals(os.read(project / workerAppRel), app)
      assert(os.walk(project).forall(_.last != "SendMail.scala"))

  test("a file written by the merge keeps its permissions - a link stays a link"):
    inProject: project =>
      os.write(project / "run.sh", "echo old")
      os.perms.set(project / "run.sh", "rwxr-xr-x")
      os.write(project / "real.txt", "old", createFolders = true)
      os.symlink(project / "linked.txt", os.rel / "real.txt")
      val plan = MergePlan(
        "acme-demo",
        Seq(
          PlannedFile("run.sh", Owner.spec, Action.update, SpecMerge.hashOf(project / "run.sh"), content = Some("echo new")),
          PlannedFile("linked.txt", Owner.spec, Action.update, SpecMerge.hashOf(project / "linked.txt"), content = Some("new"))
        )
      )
      SpecMerge.merge(project, plan, OnConflict.KeepCode)
      assertEquals(os.read(project / "run.sh"), "echo new")
      assertEquals(os.perms(project / "run.sh").toString, "rwxr-xr-x")
      assert(os.isLink(project / "linked.txt"), "the link was replaced")
      assertEquals(os.read(project / "real.txt"), "new")
      // a link pointing nowhere: written through it, it stays a link
      os.symlink(project / "dangling.txt", os.rel / "absent.txt")
      SpecMerge.merge(project, MergePlan("acme-demo", Seq(PlannedFile("dangling.txt", Owner.spec, Action.create, content = Some("d")))), OnConflict.KeepCode)
      assert(os.isLink(project / "dangling.txt"))
      assertEquals(os.read(project / "absent.txt"), "d")
      assertEquals(os.list(project).map(_.last).filter(_.endsWith(".merging")), Seq.empty)
      // a new file gets the usual permissions - not those of a temporary file (owner only)
      val created = MergePlan("acme-demo", Seq(PlannedFile("docs/new.txt", Owner.spec, Action.create, content = Some("new"))))
      SpecMerge.merge(project, created, OnConflict.KeepCode)
      os.write(project / "usual.txt", "usual")
      assertEquals(os.perms(project / "docs" / "new.txt").toString, os.perms(project / "usual.txt").toString)

  test("a file cannot be written midway: the merge stops there - what was written and deleted before is reported"):
    inProject: project =>
      os.write(project / "old.txt", "old")
      // b/c.txt cannot be written: a folder with a file is in its place
      os.write(project / "b" / "c.txt" / "keep.txt", "keep", createFolders = true)
      val plan = MergePlan(
        "acme-demo",
        Seq(
          PlannedFile("a.txt", Owner.spec, Action.create, content = Some("a")),
          PlannedFile("old.txt", Owner.spec, Action.delete, SpecMerge.hashOf(project / "old.txt")),
          PlannedFile("b/c.txt", Owner.spec, Action.create, content = Some("c")),
          PlannedFile("d.txt", Owner.spec, Action.create, content = Some("d"))
        )
      )
      val stopped = intercept[MergeIncomplete](SpecMerge.merge(project, plan, OnConflict.KeepCode))
      assertEquals(stopped.failed, "b/c.txt")
      assertEquals(stopped.done.written, Seq("a.txt"))
      assertEquals(stopped.done.deleted, Seq("old.txt"))
      assert(stopped.getMessage.contains("1 file(s) written and 1 deleted before it"), stopped.getMessage)
      assertEquals(os.read(project / "a.txt"), "a")
      assert(!os.exists(project / "old.txt"))
      assert(!os.exists(project / "d.txt"))
      // the file it stopped at is as it was, nothing of the write is left
      assertEquals(os.read(project / "b" / "c.txt" / "keep.txt"), "keep")
      assertEquals(os.list(project / "b").map(_.last), Seq("c.txt"))
      // an exception without a message: the exception itself, not "null"
      val noMessage = MergeIncomplete(stopped.done, "b/c.txt", NullPointerException())
      assert(noMessage.getMessage.contains("(java.lang.NullPointerException)"), noMessage.getMessage)

  test("two processes give the same file with different contents: the first one's taken - with a note"):
    inProject: project =>
      val copy       = order.copy(slug = "order-copy")
      val plan       = SpecMerge.plan(project, Seq.empty, Seq(order, editScala(copy)(_.replace("ok = true", "ok = false"))))
      val checkOrder = plan.files.find(_.path.endsWith("CheckOrder.scala")).get
      assert(checkOrder.content.exists(_.contains("ok = true")))
      assert(
        plan.notes.contains(s"${checkOrder.path}: ${order.slug}, order-copy give it with different contents - the one of ${order.slug} is taken."),
        plan.notes.mkString("\n")
      )
      // the same contents: no note
      val same       = SpecMerge.plan(project, Seq.empty, Seq(order, copy))
      assert(!same.notes.exists(_.contains("different contents")), same.notes.mkString("\n"))

  test("the plan as JSON - read back the same"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      editFile(project, "CheckOrder.scala")(_ + "\ncase class Helper(x: Int)\n")
      val plan = SpecMerge.plan(project, Seq(order), Seq(editScala(order)(_.replace("ok = true", "ok = false"))))
      val json = plan.toJsonString
      assertEquals(MergePlan.fromJson(json), plan)
      assert(json.contains("\"summary\""), json)
      assert(json.contains("\"merged\" : 1"), json)
      assert(json.contains("\"removal\""), json)

  test("the process object without a base: the types of Orch Spec merged by structure, the rest stays"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      editFile(project, "Order.scala")(_.replace("  lazy val example = process(", "  lazy val own = 1\n\n  lazy val example = process("))
      val changed   = editScala(order)(_.replace("approved: Boolean", "approved: Boolean,\n      reason: Option[String]"))
      val (plan, _) = run(project, Seq.empty, Seq(changed))
      assertEquals(actionOf(plan, project, "Order.scala"), Action.merged)
      val obj       = os.read(file(project, "Order.scala"))
      assert(obj.contains("reason: Option[String]") && obj.contains("lazy val own = 1"), obj)
      // a worker that exists stays without a base
      assertEquals(actionOf(plan, project, "OrderWorker.scala"), Action.unchanged)

  private def questionOf(plan: MergePlan): String =
    var q = ""
    MergeReport.askReplace(plan, x => { q = x; None })
    q

  test("a worker created once that differs from Orch Spec: said and kept - overwritten only when asked"):
    inProject: project =>
      run(project, Seq.empty, Seq(order))
      val worker = file(project, "OrderWorker.scala")
      val fresh  = os.read(worker)
      val rel    = worker.relativeTo(project).toString
      // as Orch Spec gives it: nothing to ask
      assertEquals(SpecMerge.plan(project, Seq.empty, Seq(order)).replaceable, Seq.empty)
      editFile(project, "OrderWorker.scala")(_ + "\n// my change\n")
      // its test too - the same question
      val tests  = os.walk(project).filter(_.last.endsWith("WorkerTest.scala"))
      tests.foreach(t => os.write.over(t, os.read(t) + "\n// my test\n"))
      val plan0  = SpecMerge.plan(project, Seq.empty, Seq(order))
      assertEquals(plan0.replaceable.map(_.path).toSet, (worker +: tests).map(_.relativeTo(project).toString).toSet)
      tests.foreach(t => os.write.over(t, os.read(t).replace("\n// my test\n", "")))
      val plan   = SpecMerge.plan(project, Seq.empty, Seq(order))
      assertEquals(actionOf(plan, project, "OrderWorker.scala"), Action.unchanged)
      assertEquals(plan.replaceable.map(_.path), Seq(rel))
      assertEquals(plan.replaceable.head.replacement, Some(fresh))
      assertEquals(MergePlan.fromJson(plan.toJsonString), plan)
      // not asked to: it stays
      SpecMerge.merge(project, plan, OnConflict.KeepCode)
      assert(os.read(worker).contains("// my change"))
      // the question: y overwrites, no answer keeps it
      val again  = SpecMerge.plan(project, Seq.empty, Seq(order))
      assertEquals(MergeReport.askReplace(again, _ => None), Set.empty[String])
      val replace = MergeReport.askReplace(again, _ => Some("y"))
      assertEquals(replace, Set(rel))
      // the answers in order - each asked once
      def answering(answers: String*): (String => Option[String], () => Int) =
        val left = answers.iterator
        var n    = 0
        (_ => { n += 1; Option.when(left.hasNext)(left.next()) }, () => n)
      // N keeps it; e asks each on its own - also of one file
      assertEquals(MergeReport.askReplace(again, _ => Some("N")), Set.empty[String])
      assert(questionOf(again).contains("e = show it once more"))
      val (one, oneAsked) = answering("e", "y")
      assertEquals(MergeReport.askReplace(again, one), Set(rel))
      assertEquals(oneAsked(), 2)
      val two    = again.copy(files = again.files ++ again.replaceable.map(f => f.copy(path = s"${f.path}.copy")))
      val (each, eachAsked) = answering("e", "y", "n")
      assertEquals(MergeReport.askReplace(two, each), Set(rel))
      assertEquals(eachAsked(), 3)
      // --yes: nothing asked, nothing overwritten
      assertEquals(MergeReport.decisions(again, yes = true, _ => fail("asked with --yes")), (Set.empty[String], Set.empty[String]))
      // changed between the plan and the merge: nothing written
      editFile(project, "OrderWorker.scala")(_ + "\n// later\n")
      intercept[MergeAborted](SpecMerge.merge(project, again, OnConflict.KeepCode, replace = replace))
      editFile(project, "OrderWorker.scala")(_.replace("\n// later\n", ""))
      val result = SpecMerge.merge(project, again, OnConflict.KeepCode, replace = replace)
      assertEquals(result.replaced, Seq(rel))
      assertEquals(os.read(worker), fresh)

  test("the answers of a merge: first what only the code has, then what is overwritten - with --yes neither"):
    val plan  = MergePlan("demo", Seq(
      PlannedFile("a/Old.scala", Owner.generated, Action.unchanged, removal = Some(Removal(Seq("Old"), None))),
      PlannedFile("w/GetWorker.scala", Owner.generated, Action.unchanged, replacement = Some("new"))
    ))
    val asked = Seq.newBuilder[String]
    assertEquals(MergeReport.decisions(plan, yes = false, q => { asked += q; Some("y") }), (Set("a/Old.scala"), Set("w/GetWorker.scala")))
    val qs    = asked.result()
    assert(qs.size == 2 && qs(0).contains("Only in the code") && qs(1).contains("Created once"), qs.mkString("\n"))
    assertEquals(MergeReport.decisions(plan, yes = true, _ => fail("asked with --yes")), (Set.empty[String], Set.empty[String]))

  test("processFromSpec orchspec: (one process, no base) - creates, then merges into the code; asks what only the code has"):
    inProject: project =>
      OrchSpecGenerator().createProcess(order.bpmn, order.scala, order.dmns)
      assert(os.read(file(project, "CheckOrder.scala")).contains("object CheckOrder"))
      editFile(project, "CheckOrder.scala")(_.replace("end CheckOrder", "  lazy val own = 1\nend CheckOrder") + "\ncase class Helper(x: Int)\n")
      val changed  = editScala(order)(_.replace("ok = true", "ok = false")).scala
      val asked    = Seq.newBuilder[String]
      OrchSpecGenerator(ask = q => { asked += q; Some("n") }).createProcess(order.bpmn, changed, order.dmns)
      val kept     = os.read(file(project, "CheckOrder.scala"))
      assert(kept.contains("ok = false") && kept.contains("lazy val own = 1") && kept.contains("case class Helper"), kept)
      assertEquals(asked.result().size, 1)
      OrchSpecGenerator(ask = _ => Some("y")).createProcess(order.bpmn, changed, order.dmns)
      val removed  = os.read(file(project, "CheckOrder.scala"))
      assert(!removed.contains("Helper") && removed.contains("lazy val own = 1"), removed)
      assert(os.read(project / workerAppRel).contains("orderWorkers"))
      // a file changed while asked: nothing written, said - no exception
      editFile(project, "CheckOrder.scala")(_ + "\ncase class Helper2(x: Int)\n")
      val again    = editScala(order)(_.replace("ok = false", "ok = true")).scala
      OrchSpecGenerator(ask = _ =>
        editFile(project, "CheckOrder.scala")(_.replace("lazy val own = 1", "lazy val own = 2"))
        Some("y")
      ).createProcess(order.bpmn, again, order.dmns)
      val untouched = os.read(file(project, "CheckOrder.scala"))
      assert(untouched.contains("lazy val own = 2") && untouched.contains("Helper2") && untouched.contains("ok = false"), untouched)

  /** A fake export: the spec folder carries its export as `export.json` - so no Node.js is needed. */
  private object FileExporter extends SpecExporter:
    def exportOf(specDir: os.Path): SpecExport =
      os.read(specDir / "export.json") match
        case json => SpecExport.fromJson(json)

  private def exportJson(e: ProcessExport): String =
    import io.circe.syntax.*
    io.circe.Json.obj(
      "v"       -> 1.asJson,
      "entries" -> Seq(io.circe.Json.obj(
        "kind"  -> "process".asJson,
        "slug"  -> e.slug.asJson,
        "bpmn"  -> e.bpmn.asJson,
        "scala" -> e.scala.asJson,
        "dmns"  -> Seq.empty[String].asJson
      )).asJson,
      "issues"  -> Seq.empty[String].asJson
    ).spaces2

  test("checkMerge: base from the spec in git HEAD, new from a folder - spec/ taken over 1:1"):
    inProject: project =>
      def git(args: String*) = os.proc("git", "-c", "user.name=t", "-c", "user.email=t@example.com", args).call(cwd = project, stderr = os.Pipe)
      os.write(project / "spec" / "export.json", exportJson(order), createFolders = true)
      os.write(project / "spec" / "pages" / "old.json", "{}", createFolders = true)
      git("init", "-q")
      git("add", "-A")
      git("commit", "-q", "-m", "spec")
      SpecMerge.merge(project, SpecMerge.checkMerge(project, SpecSource.Empty, SpecSource.GitRev("HEAD"), FileExporter), OnConflict.KeepCode)
      val sent = os.temp.dir(prefix = "sent-")
      os.write(sent / "export.json", exportJson(withSendMail(order)))
      os.write(sent / "pages" / "book.json", """{"path":"/book"}""", createFolders = true)
      val plan = SpecMerge.checkMerge(project, SpecSource.GitRev("HEAD"), SpecSource.Dir(sent), FileExporter)
      def spec(p: String) = plan.files.find(_.path == p).map(f => f.owner -> f.action)
      assertEquals(spec("spec/export.json"), Some(Owner.spec -> Action.update))
      assertEquals(spec("spec/pages/book.json"), Some(Owner.spec -> Action.create))
      assertEquals(spec("spec/pages/old.json"), Some(Owner.spec -> Action.delete))
      assertEquals(actionOf(plan, project, "CheckOrder.scala"), Action.unchanged)
      assertEquals(plan.files.find(_.path.endsWith("SendMail.scala")).map(_.action), Some(Action.create))
      SpecMerge.merge(project, plan, OnConflict.KeepCode)
      assertEquals(os.read(project / "spec" / "pages" / "book.json"), """{"path":"/book"}""")
      assert(!os.exists(project / "spec" / "pages" / "old.json"))
      // the spec of the project itself: nothing more to do
      val again = SpecMerge.checkMerge(project, SpecSource.Dir(sent), SpecSource.Dir(project / "spec"), FileExporter)
      assertEquals(again.files.filterNot(_.action == Action.unchanged), Seq.empty)
      os.remove.all(sent)

  test("checkMerge: the export of the spec fails - the commit extracted for it is removed"):
    inProject: project =>
      def git(args: String*) = os.proc("git", "-c", "user.name=t", "-c", "user.email=t@example.com", args).call(cwd = project, stderr = os.Pipe)
      os.write(project / "spec" / "export.json", exportJson(order), createFolders = true)
      git("init", "-q")
      git("add", "-A")
      git("commit", "-q", "-m", "spec")
      var exported = Seq.empty[os.Path]
      def failing(at: Int) = new SpecExporter:
        def exportOf(specDir: os.Path) =
          exported :+= specDir
          if exported.size == at then throw ToolTimeout("node", ExternalTool.nodeTimeout) else FileExporter.exportOf(specDir)
      // the export of the spec before fails, then the one after: both extracted commits are gone
      for at <- Seq(1, 2) do
        exported = Seq.empty
        intercept[ToolTimeout](SpecMerge.checkMerge(project, SpecSource.GitRev("HEAD"), SpecSource.GitRev("HEAD"), failing(at)))
        assertEquals(exported.size, at)
        exported.foreach(dir => assert(!os.exists(dir), s"$dir left behind"))

  test("checkMerge: the project in a subfolder of the repository - its spec in HEAD is the base"):
    inProject: project =>
      // the repository one folder above the project (projects/<name>, as in a company repository)
      val repo = project / os.up
      def git(args: String*) = os.proc("git", "-c", "user.name=t", "-c", "user.email=t@example.com", args).call(cwd = repo, stderr = os.Pipe)
      os.write(project / "spec" / "export.json", exportJson(order), createFolders = true)
      git("init", "-q")
      git("add", "-A")
      git("commit", "-q", "-m", "spec")
      SpecMerge.merge(project, SpecMerge.checkMerge(project, SpecSource.Empty, SpecSource.GitRev("HEAD"), FileExporter), OnConflict.KeepCode)
      git("add", "-A")
      git("commit", "-q", "-m", "code")
      val same = SpecMerge.checkMerge(project, SpecSource.GitRev("HEAD"), SpecSource.Dir(project / "spec"), FileExporter)
      assertEquals(same.files.filterNot(_.action == Action.unchanged), Seq.empty)
      assertEquals(SpecSources.folder(project, SpecSource.GitRev("HEAD~1")).map(d => os.exists(d / "export.json")), Some(true))
      assertEquals(SpecSources.folder(repo, SpecSource.GitRev("HEAD")), None) // no spec/ in the root

  test("SpecSources.fromGit: a failing extraction - its error, the temporary folder removed"):
    inProject: project =>
      def git(args: String*) = os.proc("git", "-c", "user.name=t", "-c", "user.email=t@example.com", args).call(cwd = project, stderr = os.Pipe)
      os.write(project / "spec" / "export.json", exportJson(order), createFolders = true)
      git("init", "-q")
      git("add", "-A")
      git("commit", "-q", "-m", "spec")
      var used = Option.empty[os.Path]
      // tar fails halfway: a file already extracted
      val failing: os.Path => Seq[String] = dir =>
        used = Some(dir)
        Seq("sh", "-c", s"cat > /dev/null; touch '$dir/partial'; exit 2")
      intercept[os.SubprocessException](SpecSources.fromGit(project, "HEAD", failing))
      assert(used.isDefined, "not extracted")
      assert(!os.exists(used.get), s"${used.get} left behind")
      // git fails (no such commit): no spec - nothing extracted, no temporary folder
      used = None
      assertEquals(SpecSources.fromGit(project, "no-such-rev", failing), None)
      assertEquals(used, None)
      // no spec/ in the commit: None too
      os.write(project / "other.txt", "x")
      git("rm", "-rq", "spec")
      git("add", "-A")
      git("commit", "-q", "-m", "no spec")
      assertEquals(SpecSources.fromGit(project, "HEAD", failing), None)
      // a damaged repository (a blob of the spec missing): an error, not "no spec" - not a first merge
      val blob = git("rev-parse", "HEAD~1:spec/export.json").out.text().trim
      os.remove(project / ".git" / "objects" / blob.take(2) / blob.drop(2))
      intercept[os.SubprocessException](SpecSources.fromGit(project, "HEAD~1", failing))
      assertEquals(used, None)
      // no repository at all: None
      os.remove.all(project / ".git")
      assertEquals(SpecSources.fromGit(project, "HEAD", failing), None)

  test("processFromSpec --check --from: a folder that is no spec folder - a message, nothing planned or written"):
    inProject: project =>
      val other  = project / "docs"
      os.write(other / "readme.md", "# not a spec", createFolders = true)
      val before = os.walk(project).toSet
      def output(args: String*) =
        val out = java.io.ByteArrayOutputStream()
        // false: the helper ends with exit code 1
        assert(!Console.withOut(out)(OrchSpecMergeCommand().run(args)), s"no failure for $args")
        out.toString
      assert(output("--check", "--from", other.toString).contains("is no spec folder of Orch Spec - it has no config/model.json"))
      assert(output("--merge", "--yes", "--from", (project / "nope").toString).contains("does not exist - give the spec folder with --from <dir>"))
      assert(output("--check").contains(s"No spec folder ${project / "spec"}"))
      assertEquals(os.walk(project).toSet, before)
      assertEquals(SpecSources.whyNoSpecFolder(project / "docs" / "readme.md"), Some(s"${project / "docs" / "readme.md"} is no folder"))
      // a project with services only
      os.makeDir.all(project / "services-only" / "services")
      assertEquals(SpecSources.whyNoSpecFolder(project / "services-only"), None)
      os.write(project / "spec" / "config" / "model.json", "{}", createFolders = true)
      assertEquals(SpecSources.whyNoSpecFolder(project / "spec"), None)

  test("ThreeWay - like git merge"):
    val base = "a\nb\nc\nd\ne\n"
    assertEquals(ThreeWay.merge(base, "A\nb\nc\nd\ne\n", "a\nb\nc\nd\nE\n").text, "A\nb\nc\nd\nE\n")
    val conflict = ThreeWay.merge(base, "a\nB\nc\nd\ne\n", "a\nX\nc\nd\ne\n")
    assertEquals(conflict.conflicts, Seq(Conflict(2, "X", "B")))
    assertEquals(conflict.text, "a\n<<<<<<< code\nB\n=======\nX\n>>>>>>> orch-spec\nc\nd\ne\n")

  test("ThreeWay imports: a wildcard of the code covers a plain name - not the givens, a renamed or a hidden one"):
    def inForm(code: String, spec: String) = ThreeWay.Imports.inFormOf(s"$code\n\nval x = 1\n", s"$spec\n\nval x = 1\n")
    assertEquals(inForm("import a.*", "import a.X"), "import a.*\n\nval x = 1\n")
    assertEquals(inForm("import a.*", "import a.given"), "import a.given\n\nval x = 1\n")
    assertEquals(inForm("import a.*", "import a.{X as Y}"), "import a.{X as Y}\n\nval x = 1\n")
    assertEquals(inForm("import a.{X as _, *}", "import a.X"), "import a.X\n\nval x = 1\n")
    assertEquals(inForm("import a.{X as _, *}", "import a.Z"), "import a.{X as _, *}\n\nval x = 1\n")

  test("ThreeWay - the form is no change: indentation and imports the code has in another form"):
    val code =
      """package a
        |
        |import a.schema.{Gender, Kind}
        |import b.*
        |
        |case class X(
        |                gender: Gender,
        |                kind: Kind
        |)
        |""".stripMargin
    val spec =
      """package a
        |
        |import a.schema.Gender
        |import a.schema.Kind
        |import b.Date
        |
        |case class X(
        |    gender: Gender,
        |    kind: Kind
        |)
        |""".stripMargin
    // a first export (no base): only the form differs - the code stays as it is
    val same = ThreeWay.merge("", code, spec, ignoreForm = true)
    assert(same.clean, same.conflicts)
    assertEquals(same.text, code)
    // an import the code does not have is a change
    val other = ThreeWay.merge("", code, spec.replace("import b.Date", "import c.Date"), ignoreForm = true)
    assert(!other.clean)
    // without ignoreForm (BPMN, DMN) the form counts
    assert(!ThreeWay.merge("", code, spec).clean)
    assert(!other.clean)

  test("ThreeWay.diff - like git diff: the code's lines, the spec's, the form"):
    import ThreeWay.DiffLine.*
    assertEquals(
      ThreeWay.diff("a\n  b\nc\nd", "a\n    b\nC\nd"),
      Seq(Same("a"), Form("    b"), Code("c"), Spec("C"), Same("d"))
    )
    assertEquals(ThreeWay.diff("", "x"), Seq(Spec("x")))

  // ── services ──────────────────────────────────────────────────────────────────────────

  private def scalaFiles(files: (String, String)*): String =
    val rule = "// " + "─" * 72
    files.map((path, content) => s"$rule\n// $path\n$rule\n\n$content\n").mkString("\n")

  private val domainPkg = "01-domain/src/main/scala/acme/demo/domain/client/v1"
  private val workerPkg = "03-worker/src/main/scala/acme/demo/worker/client/v1"

  /** A collection of the API client.v1 with GetClient. */
  private def collection(out: String = "name: String"): ServicesExport =
    ServicesExport(
      "client",
      scalaFiles(
        s"$domainPkg/ClientV1.scala"           -> "package acme.demo.domain.client.v1\n\ntrait ClientV1",
        s"$domainPkg/GetClient.scala"          -> s"package acme.demo.domain.client.v1\n\nobject GetClient:\n  case class Out($out)\nend GetClient",
        s"$workerPkg/GetClientWorker.scala"    -> "package acme.demo.worker.client.v1\n\nclass GetClientWorker:\n  def run = ???\nend GetClientWorker",
        s"${workerPkg.replace("/src/main/", "/src/test/")}/GetClientWorkerTest.scala" ->
          "package acme.demo.worker.client.v1\n\nclass GetClientWorkerTest extends munit.FunSuite:\n  lazy val worker = GetClientWorker()\nend GetClientWorkerTest"
      )
    )

  /** An orchestration in the same API: UpdateClient. */
  private val orchestration: ServicesExport =
    ServicesExport(
      "update-client",
      scalaFiles(
        s"$domainPkg/UpdateClient.scala"       -> "package acme.demo.domain.client.v1\n\nobject UpdateClient\nend UpdateClient",
        s"$workerPkg/UpdateClientWorker.scala" -> "package acme.demo.worker.client.v1\n\nclass UpdateClientWorker:\n  def run = ???\nend UpdateClientWorker"
      )
    )

  test("services: the marshalling test of a service in the test sources of the domain - not in its classes, not registered"):
    inProject: project =>
      val withTest = collection().copy(scala =
        collection().scala + "\n" + scalaFiles(
          s"${domainPkg.replace("/src/main/", "/src/test/")}/GetClientTest.scala" ->
            "package acme.demo.domain\npackage client.v1\n\nimport GetClient.*\n\nclass GetClientTest extends munit.FunSuite:\n  test(\"In example\"):\n    assertEquals(example.in, example.in)\nend GetClientTest"
        )
      )
      val (plan, _) = run(project, Seq.empty, Seq(withTest))
      assertEquals(plan.withAction(Action.conflict), Seq.empty)
      assertEquals(actionOf(plan, project, "GetClientTest.scala"), Action.create)
      assertEquals(
        path(project, "GetClientTest.scala"),
        "01-domain/src/test/scala/acme/demo/domain/client/v1/GetClientTest.scala"
      )
      assert(path(project, "GetClient.scala").startsWith("01-domain/src/main/scala/acme/demo/domain/client/v1/"))
      val api = os.read(project / apiCreatorRel)
      assert(!api.contains("GetClientTest"), api)

  test("ServicePlanner.inTests: the package in the test sources - a sub module too"):
    assertEquals(
      ServicePlanner.inTests(os.rel / "01-domain" / "src" / "main" / "scala" / "acme" / "demo" / "domain"),
      os.rel / "01-domain" / "src" / "test" / "scala" / "acme" / "demo" / "domain"
    )
    assertEquals(
      ServicePlanner.inTests(os.rel / "01-domain" / "client" / "src" / "main" / "scala" / "main"),
      os.rel / "01-domain" / "client" / "src" / "test" / "scala" / "main"
    )

  test("services: the type mappers of an orchestration in the schema of its API - the classes there stay, nothing asked"):
    inProject: project =>
      // a class of the schema the code has (another export, or by hand)
      val schema = project / os.RelPath(s"$domainPkg/schema")
      os.write(schema / "Client.scala", "package acme.demo.domain\npackage client.v1.schema\n\ncase class Client(name: String)\n", createFolders = true)
      val withMappers = ServicesExport(
        "update-client",
        scalaFiles(
          s"$domainPkg/UpdateClient.scala"       -> "package acme.demo.domain.client.v1\n\nobject UpdateClient\nend UpdateClient",
          s"$domainPkg/schema/ClientV1TypeMappers.scala" ->
            "package acme.demo.domain\npackage client.v1.schema\n\nobject ClientV1TypeMappers:\n  extension (x: Int) def toText: String = x.toString\nend ClientV1TypeMappers",
          s"$workerPkg/UpdateClientWorker.scala" -> "package acme.demo.worker.client.v1\n\nclass UpdateClientWorker:\n  def run = ???\nend UpdateClientWorker"
        )
      )
      val (plan, _) = run(project, Seq.empty, Seq(withMappers))
      assertEquals(actionOf(plan, project, "ClientV1TypeMappers.scala"), Action.create)
      assertEquals(plan.removals, Seq.empty)
      assert(os.exists(schema / "Client.scala"))

  test("services: a collection and an orchestration of one API - created, one block with the entries of both"):
    inProject: project =>
      val (plan, _) = run(project, Seq.empty, Seq(collection(), orchestration))
      assertEquals(plan.withAction(Action.conflict), Seq.empty)
      // the files both give are the same
      assertEquals(plan.notes.filter(_.contains("different contents")), Seq.empty)
      for name <- Seq("ClientV1.scala", "GetClient.scala", "GetClientWorker.scala", "UpdateClient.scala", "UpdateClientWorker.scala")
      do assertEquals(actionOf(plan, project, name), Action.create, name)
      assert(path(project, "GetClient.scala").startsWith("01-domain/src/main/scala/acme/demo/domain/client/v1/"))
      assert(path(project, "GetClientWorker.scala").startsWith("03-worker/src/main/scala/acme/demo/worker/client/v1/"))
      // the test of the worker in the test sources - and not registered as a worker
      assertEquals(actionOf(plan, project, "GetClientWorkerTest.scala"), Action.create)
      assertEquals(path(project, "GetClientWorkerTest.scala"), "03-worker/src/test/scala/acme/demo/worker/client/v1/GetClientWorkerTest.scala")
      val app = os.read(project / workerAppRel)
      assertEquals(app.linesIterator.count(_.contains("private lazy val clientV1Workers")), 1, app)
      assert(app.contains("      GetClientWorker(),\n      UpdateClientWorker(),"), app)
      val api = os.read(project / apiCreatorRel)
      assert(api.contains("group(\"ClientV1\")(\n      GetClient.example,\n      UpdateClient.example,"), api)

  /** The collection of client.v1 as version 2 - the same service names in another package. */
  private val collectionV2: ServicesExport =
    val v1 = collection()
    v1.copy(
      slug = "client-v2",
      scala = v1.scala.replace("client/v1", "client/v2").replace("client.v1", "client.v2").replace("ClientV1", "ClientV2")
    )

  test("services: two versions of one API - each version registered in its own block"):
    inProject: project =>
      val (plan, _) = run(project, Seq.empty, Seq(collection(), collectionV2))
      assertEquals(plan.withAction(Action.conflict), Seq.empty)
      val app = os.read(project / workerAppRel)
      for v <- Seq("v1", "v2") do
        val name  = s"clientV${v.drop(1)}Workers"
        val block = app.substring(app.indexOf(s"private lazy val $name"), app.indexOf(s"end $name"))
        assert(block.contains(s"import acme.demo.worker.client.$v.*"), app)
        assert(block.contains("      GetClientWorker(),"), app)
        // once in `workers(` - also after the re-run below
        assertEquals(app.linesIterator.count(_.trim == s"$name,"), 1, app)
      val api = os.read(project / apiCreatorRel)
      for g <- Seq("ClientV1", "ClientV2") do assert(api.contains(s"group(\"$g\")(\n      GetClient.example,"), api)
      // a re-run adds nothing
      val (again, _) = run(project, Seq(collection(), collectionV2), Seq(collection(), collectionV2))
      assertEquals(again.files.filterNot(_.action == Action.unchanged), Seq.empty)
      assertEquals(os.read(project / workerAppRel), app)

  test("services: a worker of the same name perhaps registered from its package - not added, with a note"):
    inProject: project =>
      editFile(project, "WorkerApp.scala"): app =>
        app
          .replace("    //TODO add workers here\n", "    clientWorkers,\n")
          .replace(
            "end WorkerApp",
            "\n  private lazy val clientWorkers =\n    import acme.demo.worker.client.v1.*\n    import acme.demo.worker.client.v2.*\n    Seq(\n      GetClientWorker(),\n    )\n  end clientWorkers\nend WorkerApp"
          )
      val (plan, _) = run(project, Seq.empty, Seq(collectionV2))
      val app       = plan.files.find(_.path == path(project, "WorkerApp.scala")).getOrElse(fail("no WorkerApp"))
      assertEquals(app.action, Action.unchanged)
      assert(app.note.exists(_.contains("GetClientWorker() not added to `clientV2Workers`")), app.note)
      assert(!os.read(project / workerAppRel).contains("clientV2Workers"))

  test("services: twice the same export - all unchanged"):
    inProject: project =>
      run(project, Seq.empty, Seq(collection(), orchestration))
      val plan = SpecMerge.plan(project, Seq(collection(), orchestration), Seq(collection(), orchestration))
      assertEquals(plan.files.filterNot(_.action == Action.unchanged), Seq.empty)

  test("services: Orch Spec changed a service - the domain is updated, the implemented worker stays"):
    inProject: project =>
      run(project, Seq.empty, Seq(collection()))
      editFile(project, "GetClientWorker.scala")(_.replace("???", "Right(Out(name = \"x\"))"))
      val (plan, _) = run(project, Seq(collection()), Seq(collection(out = "name: String, etag: String")))
      assertEquals(actionOf(plan, project, "GetClient.scala"), Action.merged)
      assertEquals(actionOf(plan, project, "GetClientWorker.scala"), Action.unchanged)
      assert(os.read(file(project, "GetClient.scala")).contains("etag: String"))
      assert(os.read(file(project, "GetClientWorker.scala")).contains("Right(Out(name = \"x\"))"))

  test("services: the orchestration removed - its files and entries go, the collection stays"):
    inProject: project =>
      run(project, Seq.empty, Seq(collection(), orchestration))
      val updateWorker = path(project, "UpdateClientWorker.scala")
      val (plan, r)    = run(project, Seq(collection(), orchestration), Seq(collection()))
      assertEquals(plan.files.find(_.path == updateWorker).map(_.action), Some(Action.delete))
      assert(r.deleted.contains(updateWorker))
      val app = os.read(project / workerAppRel)
      assert(app.contains("GetClientWorker()") && !app.contains("UpdateClientWorker()"), app)
      val api = os.read(project / apiCreatorRel)
      assert(api.contains("GetClient.example") && !api.contains("UpdateClient.example"), api)

  test("services: a nested API - its levels as directories, the shared schema of the level, named by its last part"):
    inProject: project =>
      val nestedDomain = "01-domain/src/main/scala/acme/demo/domain/clientMaster/naturalPersons/v1"
      val nested       = ServicesExport(
        "client-master",
        scalaFiles(
          s"$nestedDomain/NaturalPersonsV1.scala"                          -> "package acme.demo.domain\npackage clientMaster.naturalPersons.v1\n\ntrait NaturalPersonsV1",
          s"$nestedDomain/GetPersons.scala"                                -> "package acme.demo.domain\npackage clientMaster.naturalPersons.v1\n\nobject GetPersons\nend GetPersons",
          s"$nestedDomain/schema/Person.scala"                             -> "package acme.demo.domain\npackage clientMaster.naturalPersons.v1.schema\n\ncase class Person(name: String)",
          "01-domain/src/main/scala/acme/demo/domain/clientMaster/schema/Address.scala" -> "package acme.demo.domain\npackage clientMaster.schema\n\ncase class Address(city: String)",
          // the type mappers of a level and of the project (Orch Spec: the level both types share)
          "01-domain/src/main/scala/acme/demo/domain/clientMaster/schema/ClientMasterTypeMappers.scala" ->
            "package acme.demo.domain\npackage clientMaster.schema\n\nobject ClientMasterTypeMappers:\n  extension (x: Address) def toText: String = x.city\nend ClientMasterTypeMappers",
          "01-domain/src/main/scala/acme/demo/domain/schema/TypeMappers.scala" ->
            "package acme.demo.domain\npackage schema\n\nobject TypeMappers:\n  extension (x: Int) def toText: String = x.toString\nend TypeMappers",
          "03-worker/src/main/scala/acme/demo/worker/clientMaster/naturalPersons/v1/GetPersonsWorker.scala" ->
            "package acme.demo.worker.clientMaster.naturalPersons.v1\n\nclass GetPersonsWorker:\n  def run = ???\nend GetPersonsWorker",
          // the base paths of the project and of the level
          "03-worker/src/main/scala/acme/demo/worker/exports.scala" -> "package acme.demo.worker\n\nlazy val demoBasePath: String = ???",
          "03-worker/src/main/scala/acme/demo/worker/clientMaster/exports.scala" ->
            "package acme.demo.worker\npackage clientMaster\n\ndef clientMasterBasePath: String = s\"$demoBasePath/ClientMaster/v1\""
        )
      )
      val (plan, _) = run(project, Seq.empty, Seq(nested))
      assertEquals(plan.notes, Seq.empty)
      for name <- Seq("NaturalPersonsV1.scala", "GetPersons.scala", "Person.scala", "Address.scala", "ClientMasterTypeMappers.scala", "TypeMappers.scala", "GetPersonsWorker.scala")
      do assertEquals(actionOf(plan, project, name), Action.create, name)
      assertEquals(path(project, "GetPersons.scala"), s"$nestedDomain/GetPersons.scala")
      assertEquals(path(project, "Person.scala"), s"$nestedDomain/schema/Person.scala")
      assertEquals(path(project, "Address.scala"), "01-domain/src/main/scala/acme/demo/domain/clientMaster/schema/Address.scala")
      assertEquals(path(project, "ClientMasterTypeMappers.scala"), "01-domain/src/main/scala/acme/demo/domain/clientMaster/schema/ClientMasterTypeMappers.scala")
      assertEquals(path(project, "TypeMappers.scala"), "01-domain/src/main/scala/acme/demo/domain/schema/TypeMappers.scala")
      assertEquals(path(project, "GetPersonsWorker.scala"), "03-worker/src/main/scala/acme/demo/worker/clientMaster/naturalPersons/v1/GetPersonsWorker.scala")
      val bases = plan.files.map(_.path).filter(_.endsWith("exports.scala")).sorted
      assertEquals(bases, Seq(
        "03-worker/src/main/scala/acme/demo/worker/clientMaster/exports.scala",
        "03-worker/src/main/scala/acme/demo/worker/exports.scala"
      ))
      val app = os.read(project / workerAppRel)
      assert(app.contains("private lazy val naturalPersonsV1Workers =\n    import acme.demo.worker.clientMaster.naturalPersons.v1.*"), app)
      assert(app.contains("      GetPersonsWorker(),"), app)
      val api = os.read(project / apiCreatorRel)
      assert(api.contains("import acme.demo.domain.clientMaster.naturalPersons.v1.*\n    group(\"NaturalPersonsV1\")("), api)

  test("services: the exports.scala of the domain (etagHeaderMock) - created once, the project's own stays"):
    inProject: project =>
      val exportsRel = "01-domain/src/main/scala/acme/demo/domain/exports.scala"
      val services   = ServicesExport(
        "client-master",
        scalaFiles(nestedApi(1) :+ (exportsRel -> "package acme.demo.domain\n\nlazy val etagHeaderMock: Map[String, String] = Map(\"ETag\" -> \"etag-example\")")*)
      )
      val (plan, _) = run(project, Seq.empty, Seq(services))
      assertEquals(plan.notes, Seq.empty)
      assertEquals(plan.files.find(_.path == exportsRel).map(_.action), Some(Action.create))
      // the project gives it its own value - the next export leaves it
      os.write.over(project / os.RelPath(exportsRel), "package acme.demo.domain\n\nlazy val etagHeaderMock: Map[String, String] = Map(\"ETag\" -> \"12345\")")
      val (again, _) = run(project, Seq(services), Seq(services))
      assertEquals(again.files.find(_.path == exportsRel).map(_.action), Some(Action.unchanged))
      assert(os.read(project / os.RelPath(exportsRel)).contains("12345"))

  test("services: the exports.scala of the domain - without the header mocks a sub module of the domain defines"):
    inProject: project =>
      val exportsRel = "01-domain/src/main/scala/acme/demo/domain/exports.scala"
      os.write(
        project / os.RelPath("01-domain/_base/src/main/scala/acme/demo/domain/exports.scala"),
        "package acme.demo.domain\n\nlazy val etagHeaderMock: Map[String, String] =\n  Map(\"ETag\" -> \"1\")\n",
        createFolders = true
      )
      def mock(name: String, label: String) =
        s"/** the `$label` header the mocks of the services answer with */\nlazy val ${name}HeaderMock: Map[String, String] =\n  Map(\"$label\" -> \"x\")\n"
      def services(mocks: String*) = ServicesExport(
        "client-master",
        scalaFiles(nestedApi(1) :+ (exportsRel -> s"package acme.demo.domain\n\n${mocks.mkString("\n")}")*)
      )
      // one of two is the project's: the file has the other
      val (plan, _) = run(project, Seq.empty, Seq(services(mock("etag", "ETag"), mock("location", "Location"))))
      assertEquals(plan.files.find(_.path == exportsRel).flatMap(_.content), Some(s"package acme.demo.domain\n\n${mock("location", "Location")}"))
      assertEquals(plan.notes, Seq("exports.scala of the domain: etagHeaderMock left out - the project defines it already."))
      // all of them: no file
      val (none, _) = run(project, Seq.empty, Seq(services(mock("etag", "ETag"))))
      assertEquals(none.files.find(_.path == exportsRel), None)

  private def nestedApi(version: Int, withWorker: Boolean = true): Seq[(String, String)] =
    val domain = s"01-domain/src/main/scala/acme/demo/domain/clientMaster/naturalPersons/v$version"
    val worker = s"03-worker/src/%s/scala/acme/demo/worker/clientMaster/naturalPersons/v$version"
    val pkg    = s"package acme.demo.worker.clientMaster.naturalPersons.v$version"
    Seq(
      s"$domain/NaturalPersonsV$version.scala" -> s"package acme.demo.domain\npackage clientMaster.naturalPersons.v$version\n\ntrait NaturalPersonsV$version",
      s"$domain/GetPersons.scala"              -> s"package acme.demo.domain\npackage clientMaster.naturalPersons.v$version\n\nobject GetPersons\nend GetPersons",
      s"${worker.format("test")}/GetPersonsWorkerTest.scala" ->
        s"$pkg\n\nclass GetPersonsWorkerTest extends munit.FunSuite\nend GetPersonsWorkerTest"
    ) ++ (if withWorker then Seq(s"${worker.format("main")}/GetPersonsWorker.scala" -> s"$pkg\n\nclass GetPersonsWorker\nend GetPersonsWorker") else Seq.empty)
  end nestedApi

  test("services: two versions of a nested API - each in its directory"):
    inProject: project =>
      val (plan, _) = run(project, Seq.empty, Seq(ServicesExport("client-master", scalaFiles(nestedApi(1) ++ nestedApi(2)*))))
      assertEquals(plan.notes, Seq.empty)
      val workers = plan.files.map(_.path).filter(_.endsWith("GetPersonsWorker.scala")).sorted
      assertEquals(workers, Seq(
        "03-worker/src/main/scala/acme/demo/worker/clientMaster/naturalPersons/v1/GetPersonsWorker.scala",
        "03-worker/src/main/scala/acme/demo/worker/clientMaster/naturalPersons/v2/GetPersonsWorker.scala"
      ))
      val tests = plan.files.map(_.path).filter(_.endsWith("GetPersonsWorkerTest.scala")).sorted
      assertEquals(tests, Seq(
        "03-worker/src/test/scala/acme/demo/worker/clientMaster/naturalPersons/v1/GetPersonsWorkerTest.scala",
        "03-worker/src/test/scala/acme/demo/worker/clientMaster/naturalPersons/v2/GetPersonsWorkerTest.scala"
      ))
      // the WorkerApp: each version in its own block - the same worker name, another package
      val app = os.read(project / workerAppRel)
      for v <- Seq(1, 2) do
        assert(
          app.contains(
            s"private lazy val naturalPersonsV${v}Workers =\n    import acme.demo.worker.clientMaster.naturalPersons.v$v.*\n    Seq(\n      GetPersonsWorker(),"
          ),
          app
        )

  test("services: a worker test without its worker - the test in the test sources, nothing registered for it"):
    inProject: project =>
      val (plan, _) = run(project, Seq.empty, Seq(ServicesExport("client-master", scalaFiles(nestedApi(1, withWorker = false)*))))
      assertEquals(path(project, "GetPersonsWorkerTest.scala"), "03-worker/src/test/scala/acme/demo/worker/clientMaster/naturalPersons/v1/GetPersonsWorkerTest.scala")
      assertEquals(actionOf(plan, project, "GetPersonsWorkerTest.scala"), Action.create)
      assert(!os.read(project / workerAppRel).contains("GetPersonsWorkerTest"))

  test("services: the shared schema (type mappers) of another project is refused"):
    inProject: project =>
      val foreign = nestedApi(1) :+
        ("01-domain/src/main/scala/other/domain/schema/TypeMappers.scala" -> "package other.domain\npackage schema\n\nobject TypeMappers")
      val refused = intercept[IllegalArgumentException](SpecMerge.plan(project, Seq.empty, Seq(ServicesExport("client-master", scalaFiles(foreign*))), strict = true))
      assert(refused.getMessage.contains("The package of the export 'other.domain' does not belong to this project"), refused.getMessage)

  test("the type mappers of Orch Spec: named as it names them, in a schema - not any file ending in TypeMappers"):
    val schema = os.rel / "01-domain" / "src" / "main" / "scala" / "acme" / "demo" / "domain" / "client" / "v1" / "schema"
    for name <- Seq("TypeMappers.scala", "ClientMasterTypeMappers.scala", "ClientV1TypeMappers.scala", "V1TypeMappers.scala") do
      assert(SpecMerge.isTypeMappers(schema / name), name)
    assert(!SpecMerge.isTypeMappers(schema / os.up / "ClientV1TypeMappers.scala"))
    assert(!SpecMerge.isTypeMappers(schema / "myTypeMappers.scala"))
    assert(!SpecMerge.isTypeMappers(schema / "TypeMappersHelper.scala"))

  test("services: the base path of a level of another project is refused"):
    inProject: project =>
      val foreign = nestedApi(1) :+
        ("03-worker/src/main/scala/other/worker/clientMaster/exports.scala" -> "package other.worker\npackage clientMaster\n\ndef clientMasterBasePath = ???")
      intercept[IllegalArgumentException](SpecMerge.plan(project, Seq.empty, Seq(ServicesExport("client-master", scalaFiles(foreign*))), strict = true))

  test("services: an export of another project is refused"):
    inProject: project =>
      val foreign = ServicesExport("x", scalaFiles("01-domain/src/main/scala/other/domain/client/v1/A.scala" -> "package other.domain.client.v1"))
      intercept[IllegalArgumentException](SpecMerge.plan(project, Seq.empty, Seq(foreign), strict = true))

  test("services: the spec export reads the service entries"):
    val e = SpecExport.fromJson(
      """{"v":1,"entries":[{"kind":"serviceCollection","slug":"client","project":"acme-demo","scala":"x"},
        |{"kind":"serviceOrchestration","slug":"upd","project":"acme-demo","scala":"y"},{"kind":"future","slug":"f"}],"issues":[]}""".stripMargin
    )
    assertEquals(e.services, Seq(ServicesExport("client", "x"), ServicesExport("upd", "y")))
    assertEquals(e.issues.map(_.takeWhile(_ != ':')), Seq("f"))

  test("the plan keeps the classes kept because still used - JSON there and back"):
    val plan = MergePlan("p", Seq(PlannedFile("a/X.scala", Owner.generated, Action.merged, kept = Seq("X.Data", "X.Rec"))))
    assertEquals(MergePlan.fromJson(plan.toJsonString), plan)
    assert(plan.toJsonString.contains("\"kept\""), plan.toJsonString)
    // without any: not in the JSON, and read back as none
    val none = MergePlan("p", Seq(PlannedFile("a/Y.scala", Owner.generated, Action.unchanged)))
    assert(!none.toJsonString.contains("\"kept\""), none.toJsonString)
    assertEquals(MergePlan.fromJson(none.toJsonString), none)

end SpecMergeTest
