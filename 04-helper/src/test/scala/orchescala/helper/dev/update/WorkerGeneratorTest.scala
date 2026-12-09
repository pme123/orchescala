package orchescala.helper.dev.update

import munit.FunSuite
import orchescala.api.{ApiProjectConfig, ModuleType, VersionConfig}
import orchescala.helper.util.DevConfig

/** The init worker of a process: `customInit` with the expression of the Orch Spec export. */
class WorkerGeneratorTest extends FunSuite:

  private given DevConfig = DevConfig(
    ApiProjectConfig(
      "democompany-customer",
      VersionConfig("0.1.0-SNAPSHOT"),
      Seq.empty,
      Seq.empty,
      Seq.empty,
      ModuleType.projectModules
    )
  )
  private val element = SetupElement("Process", "order", "Order", Some(1))
  private val workers = WorkerGenerator()

  test("customInit of several lines: local values, then InitIn - as the body of the method, no hint"):
    val initIn = "val address = in.renters.head.newAddress\nInitIn(\n  street = address.street\n)"
    val worker = workers.processWorker(initIn)(element)
    assert(
      worker.contains(
        """  override def customInit(in: In): InitIn =
          |    val address = in.renters.head.newAddress
          |    InitIn(
          |      street = address.street
          |    )
          |
          |end OrderWorker""".stripMargin
      ),
      worker
    )
    assert(!worker.contains("TODO"), worker)
    val test = workers.processWorkerTest(initIn)(element)
    assert(
      test.contains(
        """    val out =
          |      val address = in.renters.head.newAddress
          |      InitIn(
          |        street = address.street
          |      )
          |    assertEquals(""".stripMargin
      ),
      test
    )

  test("no InitIn of its own: the hint what customInit is for stays"):
    val worker = workers.processWorker("InitIn()")(element)
    assert(worker.contains("    InitIn() //TODO add variable initialisation"), worker)
    assert(worker.contains("    // NoInput() // if no initialization is needed"), worker)
    assert(workers.processWorkerTest("InitIn()")(element).contains("    val out = InitIn()\n"))

  test("a body set to NoInput or NoOutput: NoInput() / NoOutput() where the test would name its example or create it"):
    val empty = WorkerGenerator.emptyBodies(
      "Order",
      """object Other:
        |  type In = NoInput
        |
        |object Order extends Dsl:
        |  type InitIn  = NoInput
        |  type Out = NoOutput // nothing comes back
        |  case class In(id: Long)
        |
        |object Next:
        |  type ServiceOut = NoOutput
        |""".stripMargin
    )
    assertEquals(empty, Map("InitIn" -> "NoInput", "Out" -> "NoOutput"))
    val task = WorkerGenerator.withEmptyBodies(workers.processElementTest(SetupElement("CustomTask", "order", "Check", Some(1))), empty)
    assert(task.contains("    val in = In.example\n    val out = Right(NoOutput())\n"), task)
    assert(!task.contains("Out.example"), task)
    assertEquals(WorkerGenerator.withEmptyBodies("val out = InitIn()\nval x = ServiceOut.example", empty), "val out = NoInput()\nval x = ServiceOut.example")

  test("an InitIn without a mapping: ??? with what is to do"):
    assert(workers.processWorker("???")(element).contains("    ??? // TODO set the fields of the InitIn\n"))

  test("what customInit builds of another domain: imported in the worker and in its test"):
    val imports = Seq("acme.crm.domain.Address", "acme.shared.domain.DispatchType")
    val worker  = workers.processWorker("InitIn(a = Address())", imports)(element)
    assert(worker.contains(".Order.*\nimport acme.crm.domain.Address\nimport acme.shared.domain.DispatchType\n\nclass OrderWorker"), worker)
    val test = workers.processWorkerTest("InitIn(a = Address())", imports)(element)
    assert(test.contains("OrderWorker\nimport acme.crm.domain.Address\nimport acme.shared.domain.DispatchType\n"), test)
end WorkerGeneratorTest
