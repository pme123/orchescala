package orchescala.simulation

import orchescala.domain.*
import orchescala.domain.CamundaVariable.CString
import orchescala.simulation.TestOverrideType.*
import zio.test.*

import scala.language.implicitConversions

/** The scenario names the DSL gives - checks on a process keep the name of the val. */
object SimulationDslSpec extends ZIOSpecDefault:

  private object Dsl extends SimulationDsl[Unit]:
    var simulated: Option[SSimulation]       = None
    protected def run(sim: SSimulation): Unit = simulated = Some(sim)

    lazy val example: Process[NoInput, NoOutput, NoInput] =
      Process(InOutDescr("my-process", NoInput(), NoOutput()), NoInput(), ProcessLabels.none)

    lazy val `Without check`: Process[NoInput, NoOutput, NoInput] = example

    lazy val `With checks`: ProcessScenario =
      example
        .exists("a")
        .isEquals("b", 1)

    // one val per check - each must get the name of its val and add its own override
    lazy val CheckExists: ProcessScenario         = example.exists("a")
    lazy val CheckNotExists: ProcessScenario      = example.notExists("a")
    lazy val CheckIsEquals: ProcessScenario       = example.isEquals("a", 1)
    lazy val CheckHasSizeOfKey: ProcessScenario   = example.hasSize("a", 3)
    lazy val CheckContainsOfKey: ProcessScenario  = example.contains("a", CString("x"))

    val StrictVal: ProcessScenario  = example.exists("a")
    // a def is no scenario name - e.g. `def scenarios` or `def run`
    def InDef: ProcessScenario      = example.exists("a")
    def InDefWithVal: ProcessScenario =
      val Local = example.exists("a")
      Local
    lazy val InLambda: ProcessScenario = Seq(1).map(_ => example.exists("a")).head
    // known limit: several checked processes in one val all get the name of that val
    lazy val Several: Seq[ProcessScenario] = Seq(example.exists("a"), example.notExists("b"))

    lazy val withoutCheck: SScenario = scenario(`Without check`)
    lazy val withChecks: SScenario   = scenario(`With checks`)

    lazy val bad: BadScenario        = badScenario(example, "Validation Error")
    lazy val ignoredBad: BadScenario = ignore.badScenario(example, "Validation Error")

    lazy val waitStep: SWaitTime = waitFor(1)
    lazy val incident: IncidentScenario =
      incidentScenario(example, "Could not archive")(waitStep)
    lazy val ignoredIncident: IncidentScenario =
      ignore.incidentScenario(example, "Could not archive")(waitStep)
    lazy val ignoredIncidentNoSteps: IncidentScenario =
      ignore.incidentScenario(example, "Could not archive")

    // outside of a val: the name of the process, as before
    simulate(scenario(example.exists("a")))
  end Dsl

  private def overrideOf(scen: ProcessScenario): Seq[TestOverride] =
    scen.testOverrides.toSeq.flatMap(_.overrides)

  def spec = suite("SimulationDsl - scenario names")(
    test("a process without check: the scenario is named after its val") {
      assertTrue(Dsl.withoutCheck.scenarioName == "Without check")
    },
    test("checks on a process keep the name of the val - not `example`") {
      assertTrue(
        Dsl.withChecks.scenarioName == "With checks",
        overrideOf(Dsl.`With checks`).map(_.overrideType) == Seq(Exists, IsEquals)
      )
    },
    test("each check on a process names the scenario after its val and adds its override") {
      val checks = Seq(
        Dsl.CheckExists        -> TestOverride("a", Exists),
        Dsl.CheckNotExists     -> TestOverride("a", NotExists),
        Dsl.CheckIsEquals      -> TestOverride("a", IsEquals, Some(CamundaVariable.valueToCamunda(1))),
        Dsl.CheckHasSizeOfKey  -> TestOverride("a", HasSize, Some(CamundaVariable.valueToCamunda(3))),
        Dsl.CheckContainsOfKey -> TestOverride("a", Contains, Some(CString("x")))
      )
      assertTrue(
        checks.map(_._1.scenarioName) == Seq(
          "CheckExists",
          "CheckNotExists",
          "CheckIsEquals",
          "CheckHasSizeOfKey",
          "CheckContainsOfKey"
        ),
        checks.forall((scen, expected) => overrideOf(scen) == Seq(expected))
      )
    },
    test("a strict val and a lambda inside a val are named after the val") {
      assertTrue(
        Dsl.StrictVal.scenarioName == "StrictVal",
        Dsl.InLambda.scenarioName == "InLambda"
      )
    },
    test("a check in a def keeps the name of the process - a val inside the def counts") {
      assertTrue(
        Dsl.InDef.scenarioName == "example",
        Dsl.InDefWithVal.scenarioName == "Local"
      )
    },
    test("several checked processes in one val get the name of that val (known limit)") {
      assertTrue(Dsl.Several.map(_.scenarioName) == Seq("Several", "Several"))
    },
    test("a check outside of a val: the scenario keeps the name of the process") {
      assertTrue(Dsl.simulated.toSeq.flatMap(_.scenarios.map(_.scenarioName)) == Seq("example"))
    },
    test("ignore.badScenario takes the same arguments as badScenario - only ignored") {
      assertTrue(
        Dsl.ignoredBad == Dsl.bad.copy(isIgnored = true),
        Dsl.ignoredBad.scenarioName == "example",
        Dsl.ignoredBad.errorMsg == "Validation Error"
      )
    },
    test("ignore.incidentScenario takes the same arguments as incidentScenario - only ignored") {
      assertTrue(
        Dsl.ignoredIncident == Dsl.incident.copy(isIgnored = true),
        Dsl.ignoredIncidentNoSteps == Dsl.incident.copy(steps = List.empty, isIgnored = true)
      )
    }
  )
end SimulationDslSpec
