package orchescala.simulation

import orchescala.domain.*
import orchescala.domain.CamundaVariable.*
import zio.ZIO
import zio.test.*

import scala.language.implicitConversions

/** The checks on a process result - each check names the variable it checks. */
object ResultCheckerSpec extends ZIOSpecDefault:

  private object Dsl extends SimulationDsl[Unit]:
    protected def run(sim: SSimulation): Unit = ()

    lazy val example: Process[NoInput, NoOutput, NoInput] =
      Process(InOutDescr("my-process", NoInput(), NoOutput()), NoInput(), ProcessLabels.none)

    lazy val SizeOk: ProcessScenario        = example.hasSize("items", 2)
    lazy val SizeWrong: ProcessScenario     = example.hasSize("items", 3)
    lazy val ContainsOk: ProcessScenario    = example.contains("items", CString("a"))
    lazy val ContainsWrong: ProcessScenario = example.contains("items", CString("x"))
  end Dsl

  private val result = Seq(JsonProperty("items", Json.arr(Json.fromString("a"), Json.fromString("b"))))

  private def check(scen: ProcessScenario) =
    given ScenarioData = ScenarioData(scen.scenarioName)
    ResultChecker.checkProps(scen, result).either

  private def checkOverride(testOverride: TestOverride) =
    check(ProcessScenario("override", Dsl.example).add(testOverride))

  private def errorsOf(either: Either[SimulationError, ScenarioData]): Seq[String] =
    either match
      case Left(SimulationError.ProcessError(data)) =>
        data.logEntries.filter(_.logLevel == LogLevel.ERROR).map(_.msg)
      case _                                        => Seq.empty

  def spec = suite("ResultChecker - checks with the name of the variable")(
    test("hasSize and contains pass if the collection matches") {
      for
        size     <- check(Dsl.SizeOk)
        contains <- check(Dsl.ContainsOk)
      yield assertTrue(size.isRight, contains.isRight)
    },
    test("hasSize and contains fail if the collection does not match") {
      for
        size     <- check(Dsl.SizeWrong)
        contains <- check(Dsl.ContainsWrong)
      yield assertTrue(
        errorsOf(size).exists(_.startsWith("Size of items is different")),
        errorsOf(contains).exists(_.startsWith("items does NOT contains"))
      )
    },
    test("a check that needs an expected value fails without one, with what is missing") {
      val needValue = Seq(TestOverrideType.IsEquals, TestOverrideType.HasSize, TestOverrideType.Contains)
      for results <- ZIO.foreach(needValue)(t => checkOverride(TestOverride("items", t)))
      yield assertTrue(
        results.map(errorsOf) ==
          needValue.map(t => Seq(s"The check $t of 'items' needs an expected value."))
      )
    }
  )
end ResultCheckerSpec
