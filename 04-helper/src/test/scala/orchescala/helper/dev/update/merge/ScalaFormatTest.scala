package orchescala.helper.dev.update.merge

import munit.FunSuite

class ScalaFormatTest extends FunSuite:

  private def project(conf: Boolean) =
    val dir = os.temp.dir()
    if conf then os.write(dir / ".scalafmt.conf", "version = \"3.9.4\"\n")
    os.write(dir / "A.scala", "object A\n")
    os.write(dir / "B.scala", "object B\n")
    os.write(dir / "c.bpmn", "<x/>")
    dir

  private def ok(calls: collection.mutable.Buffer[Seq[String]])(command: Seq[String], cwd: os.Path) =
    calls += command
    os.CommandResult(command, 0, Seq.empty)

  test("the written Scala files are formatted - not one with conflict markers, a deleted one or another kind of file"):
    val dir   = project(conf = true)
    val calls = collection.mutable.Buffer.empty[Seq[String]]
    val out   = ScalaFormat.format(dir, Seq("A.scala", "B.scala", "c.bpmn", "Gone.scala", "A.scala"), Set("B.scala"), ok(calls))
    assertEquals(out, ScalaFormat.Outcome.Formatted(1, "scalafmt"))
    assertEquals(calls.toSeq, Seq(Seq("scalafmt", "--non-interactive", "--quiet", "A.scala")))

  test("a project without .scalafmt.conf, or nothing written: nothing is run"):
    val calls = collection.mutable.Buffer.empty[Seq[String]]
    assertEquals(ScalaFormat.format(project(conf = false), Seq("A.scala"), Set.empty, ok(calls)), ScalaFormat.Outcome.Nothing)
    assertEquals(ScalaFormat.format(project(conf = true), Seq("c.bpmn"), Set.empty, ok(calls)), ScalaFormat.Outcome.Nothing)
    assert(calls.isEmpty)

  test("scalafmt is not there: the one of the Scala runner; none works: said, with what each tool answered"):
    val dir   = project(conf = true)
    val calls = collection.mutable.Buffer.empty[Seq[String]]
    def onlyRunner(command: Seq[String], cwd: os.Path) =
      calls += command
      if command.head == "scala-cli" then os.CommandResult(command, 0, Seq.empty) else throw java.io.IOException(s"Cannot run program \"${command.head}\"")
    assertEquals(ScalaFormat.format(dir, Seq("A.scala"), Set.empty, onlyRunner), ScalaFormat.Outcome.Formatted(1, "scala-cli fmt"))
    assertEquals(calls.map(_.head).toSeq, Seq("scalafmt", "scala-cli"))
    def none(command: Seq[String], cwd: os.Path): os.CommandResult = throw java.io.IOException(s"Cannot run program \"${command.head}\"")
    ScalaFormat.format(dir, Seq("A.scala"), Set.empty, none) match
      case ScalaFormat.Outcome.Failed(why) => assertEquals(why.linesIterator.size, 3, why)
      case other                           => fail(s"expected Failed, got $other")

  test("scalafmt ran and failed (a file it cannot read): said - no other tool formats over it"):
    val dir   = project(conf = true)
    val calls = collection.mutable.Buffer.empty[Seq[String]]
    def failing(command: Seq[String], cwd: os.Path) =
      calls += command
      os.CommandResult(command, 1, Seq(Right(geny.Bytes("A.scala: parse error".getBytes))))
    ScalaFormat.format(dir, Seq("A.scala"), Set.empty, failing) match
      case ScalaFormat.Outcome.Failed(why) => assertEquals(why, "scalafmt: A.scala: parse error")
      case other                           => fail(s"expected Failed, got $other")
    assertEquals(calls.map(_.head).toSeq, Seq("scalafmt"))

  test("scalafmt does not finish in time: said - no other tool is tried"):
    val dir   = project(conf = true)
    val calls = collection.mutable.Buffer.empty[Seq[String]]
    def hanging(command: Seq[String], cwd: os.Path): os.CommandResult =
      calls += command
      throw ToolTimeout("scalafmt", ScalaFormat.timeout)
    assert(ScalaFormat.format(dir, Seq("A.scala"), Set.empty, hanging).isInstanceOf[ScalaFormat.Outcome.Failed])
    assertEquals(calls.size, 1)

  test("a file with a conflict marker in it is left out - also when it is not named as a conflict"):
    val dir = project(conf = true)
    os.write(dir / "M.scala", "object M:\n<<<<<<< code\n  val a = 1\n=======\n  val a = 2\n>>>>>>> spec\n")
    assertEquals(ScalaFormat.files(dir, Seq("A.scala", "M.scala"), Set.empty), Seq("A.scala"))

  test("many files: in parts of 50"):
    val dir   = project(conf = true)
    val names = (1 to 120).map(i => s"F$i.scala")
    names.foreach(n => os.write(dir / n, "object X\n"))
    val calls = collection.mutable.Buffer.empty[Seq[String]]
    assertEquals(ScalaFormat.format(dir, names, Set.empty, ok(calls)), ScalaFormat.Outcome.Formatted(120, "scalafmt"))
    assertEquals(calls.map(_.size - 3).toSeq, Seq(50, 50, 20))
end ScalaFormatTest
