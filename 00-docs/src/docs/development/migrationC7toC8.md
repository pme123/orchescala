# Migration C7 > C8

This guide provides step-by-step instructions for migrating your Orchescala application from Camunda 7 to Camunda 8.
The migration involves changes to BPMNs/ DMNs, Engine-, Worker- and Simulation configuration.

> [!NOTE]
> This is a work in progress. I will add more details as I go along.
>
> For now, it describes running C7 and C8 next to each other.
>
> The documentation is based on the [Demo Company](https://github.com/pme123/orchescala-democompany). 
> Check it out for the whole context.

## Overview

Camunda 8 introduces significant architectural changes compared to Camunda 7:

- **Architecture**: Camunda 8 uses Zeebe as the process engine (cloud-native, distributed)
- **Variables**: JSON-only variable handling (no Java objects)
- **Deployment**: Different deployment mechanisms and APIs

## Migration Checklist

### Each Project

- Update BPMNs/ DMNs for Camunda 8 compatibility
    - Replace Scripts with FEEL or Workers
    - Convert JUEL expressions to FEEL

### Company Project

- Configure for Camunda 8:
    - Engine settings
    - Worker settings
    - Simulation settings

### What works out of the box

In your projects you don't need to change anything in:

- Domain Models
- API Documentation
- Workers
- Simulations
- Helper

### Preparation

Before you migrate a process, make sure you have:
- migrated every logic to workers.
- that all your subprocesses are migrated.

### Future Work

- Postman Open API (the Postman collection calls the REST API of Camunda 7)

The DMN Tester runs Camunda 8 DMNs too (see [03-dmn](../company/03-dmn.md)) and you can
deploy to Camunda 8 by Simulation (see [deploy](projectDev.md#deploy)).

---

## 1. BPMNs

### Key Differences

**Camunda 7 vs Camunda 8 BPMN Changes:**

| Aspect          | Camunda 7                  | Camunda 8                   |
|-----------------|----------------------------|-----------------------------|
| **Task Types**  | External Tasks with topics | Job Types                   |
| **Variables**   | Java objects + JSON        | JSON only                   |
| **Forms**       | Embedded/Generated Forms   | Tasklist Forms              |
| **Expressions** | JUEL expressions           | FEEL expressions            |
| **Scripts**     | Inline/External Scripts    | FEEL expressions or Workers |
| **Listeners**   | Execution/Task Listeners   | Workers                     |

### Migration Steps
Use the [Migration Guide](https://docs.camunda.io/docs/next/guides/migrating-from-camunda-7) to update your BPMNs

1. Create a Camunda 8 directory in your project:

     ```bash
     mkdir src/main/resources/camunda8
     ```
   
1. Use the [Migration Analyzer](https://migration-analyzer.consulting-sandbox.camunda.cloud)
    - This creates a Camunda 8 compatible BPMN.
    - And a report with stuff you need to adjust manually.

1. Adjust the BPMN manually.
    - Use the report from the Migration Analyzer.
    - Or just go through the BPMN.
    - Replace Scripts with FEEL or Workers.
    - Convert JUEL expressions to FEEL.

1. Deploy the BPMN to Camunda 8 - with `./helper.scala deploy MyProcessC8Simulation`
   (see [deploy](projectDev.md#deploy)).

1. Run the Simulation.

---

## 2. Engine Configuration
This depends on your Camunda 8 setup. `./helperCompany.scala init` generates the engine
configuration for each engine of the company in `02-engine` - the company wide settings in
`CompanyEngineConfig`, the Camunda 8 settings in `CompanyEngineC8Config`:

### Migration Steps

1. **C8 Engine Configuration**

   ```scala
   package mycompany.orchescala.engine

   /** Camunda 8 settings. */
   trait CompanyEngineC8Config extends CompanyEngineConfig:

     lazy val c8GrpcUrl: String =
       sys.env.getOrElse("CAMUNDA_C8_GRPC_URL", "http://localhost:26500")
     lazy val c8RestUrl: String =
       sys.env.getOrElse("CAMUNDA_C8_REST_URL", "http://localhost:8080")
     lazy val c8OperateUrl: String =
       sys.env.getOrElse("CAMUNDA_C8_OPERATE_URL", "http://localhost:8080/operate/processes/")

   end CompanyEngineC8Config
   ```

   `CompanyEngineConfig.engineConfig` is a `DefaultEngineConfig` - with the `tenantId` and the
   `supportedEngines` (the first one is the default engine of the gateway):

   ```scala
   def engineConfig: DefaultEngineConfig = DefaultEngineConfig(
     tenantId = None, // set your tenant ID if needed
     supportedEngines = Seq(EngineType.C7, EngineType.C8)
   )
   ```

2. **C8 Engine**

   `CompanyEngineC8App` creates the engine - by default with `C8NoAuthClient` (e.g. a local c8run).
   For Camunda SaaS use `C8SaasClient` instead, it needs `audience`, `clientId`, `clientSecret`
   and `oAuthAPI`:

   ```scala
   object CompanyEngineC8App extends EngineApp, CompanyEngineC8Config, C8NoAuthClient:

     protected def zeebeGrpc: String = c8GrpcUrl
     protected def zeebeRest: String = c8RestUrl

     override lazy val engineZIO: ZIO[Any, Nothing, ProcessEngine] =
       C8ProcessEngine.withClient(this)(using engineConfig)
         .provideLayer(SharedC8ClientManager.layer)

     lazy val requiredLayers: Seq[ZLayer[Any, Nothing, Any]] = Seq(
       SharedC8ClientManager.layer
     )

   end CompanyEngineC8App
   ```

   The engine services use the REST API v2 of Camunda 8 (`zeebeRest`).

3. **Environment Variables**

   ```bash
   export CAMUNDA_C8_GRPC_URL="https://<cluster-id>.<region>.zeebe.camunda.io:443"
   export CAMUNDA_C8_REST_URL="https://<region>.zeebe.camunda.io/<cluster-id>"
   export CAMUNDA_C8_OPERATE_URL="https://<region>.operate.camunda.io/<cluster-id>/processes/"
   ```

4. **Update Dependencies**

   Add the engine gateway to your `project/Settings.scala`:

   ```scala
    lazy val engineDeps = Seq(
      "io.github.pme123" %% "orchescala-engine-gateway" % orchescalaV
    )
   ```
   With the `engine-gateway` we can abstract our engines, and we can use both engines at the same time
   (`CompanyEngineGApp`).

---

## 3. Worker Configuration
Workers are independent of the engine. So you can use the same workers for both engines.
`./helperCompany.scala init` generates the following in `03-worker`:

### Migration Steps

1. **Worker Base Class**

   ```scala
    trait CompanyWorker[In <: Product : InOutCodec, Out <: Product : InOutCodec]
      extends C7Worker[In, Out], C8Worker[In, Out]:
        protected def c7Context: C7Context = CompanyEngineContext(CompanyRestApiClient())
        protected def c8Context: C8Context = CompanyEngineC8Context(CompanyRestApiClient())
   ```

2. **Worker Registry**

   ```scala
   trait CompanyWorkerApp extends WorkerApp:
     lazy val workerRegistries: Seq[WorkerRegistry] =
       Seq(
         C7WorkerRegistry(CompanyC7Client),
         C8WorkerRegistry(CompanyC8Client)
       )
   ```
   `CompanyC8Client` is the client of the job workers - by default a `C8NoAuthClient`
   (Camunda SaaS: `C8SaasClient`).

3. **Context Implementation**

   The C8 context just extends the `C8Context`:

   ```scala
   package mycompany.orchescala.worker

   import mycompany.orchescala.engine.CompanyEngineC8Config
   import orchescala.worker.c8.C8Context

   import scala.reflect.ClassTag

   class CompanyEngineC8Context(restApiClient: CompanyRestApiClient)
       extends C8Context, CompanyEngineC8Config:

     def workerConfig: WorkerConfig = CompanyWorker.companyWorkerConfig

     override def sendRequest[ServiceIn: Encoder, ServiceOut: {Decoder, ClassTag}](
         request: RunnableRequest[ServiceIn]
     ): SendRequestType[ServiceOut] =
       restApiClient.sendRequest(request)

   end CompanyEngineC8Context
   ```


---

## 4. Simulation Configuration
`./helperCompany.scala init` generates the Simulations for all engines in `03-simulation`
(see [03-simulation](../company/03-simulation.md)):

- `CompanySimulation` runs against all engines (`CompanyEngineGApp` - the gateway engine).
- `CompanyC7Simulation` / `CompanyC8Simulation` run directly against one engine.

```scala
trait CompanySimulation extends SimulationRunner, CompanyEngineGApp:

  override def config =
    super.config
      // login for the worker app (`/worker`), that verifies the tokens (tokenValidation)
      .withWorkerAppAuth(clientCredentials)
      .withCockpitUrl(
        Map(
          EngineType.C7 -> CompanyEngineC7Config.c7CockpitUrl,
          EngineType.C8 -> CompanyEngineC8Config.c8OperateUrl
        )
      )

end CompanySimulation
```
What you need is:
- the engines in `CompanyEngineGApp` (with their ZIO layers).
- the `cockpitUrl` in the `SimulationConfig` for both engines (`withCockpitUrl`).

## 5. Testing and Validation

### Testing Strategy

Just run both C7 and C8 **Simulations** side by side.

```scala
  override def engineZIO: ZIO[Any, Nothing, ProcessEngine] =
    for
      c8Engine <- CompanyEngineC8App.engineZIO
      c7Engine <- CompanyEngineC7App.engineZIO
      // the first engine is the default engine - change the order to change it
      given Seq[ProcessEngine] = Seq(c8Engine, c7Engine)
    yield GProcessEngine()(using engineConfig)
```
You can just change the order in your `CompanyEngineGApp` to change the default engine.
Or you provide separate _Simulations_ for both engines (examples from `democompany-cards`).

C7:
```scala
class OrderCreditcardC7Simulation extends OrderCreditcardSimulation, CompanyC7Simulation
```
C8:
```scala
class OrderCreditcardC8Simulation extends OrderCreditcardSimulation, CompanyC8Simulation
```
Both (gateway):
```scala
class OrderCreditcardGSimulation extends OrderCreditcardSimulation, CompanySimulation
```
Using the same _Simulation_ (the engine wiring comes from the concrete classes):
```scala
abstract class OrderCreditcardSimulation extends SimulationRunner:

simulate(
  scenario(`OrderCreditcard`)(
    `Check Order approved UT`
  ),
  ...
```

> [!WARNING]
>
> Throwing an error in an end event is treated in:
> - C8: is an unhandled BPMN error, which can interrupt the process and propagate the error.
> - C7: is ignored if there is no boundary error event to catch it. 
>
> So in this case, you have to have different Scenarios.
---
Here an example:

```scala
abstract class OrderCreditcardSimulation extends SimulationRunner:
  // only needed for an end event that throws an error. see documentation
  protected def engineType: EngineType = EngineType.C8

  simulate(
    ...,
    // because handled differently
    if engineType == EngineType.C8 then
      incidentScenario( // thrown in the end event
        `OrderCreditcard handled error`,
        "Expected to throw an error event with the code 'client-not-found', but it was not caught."
      )
    else
      scenario(`OrderCreditcard handled error`)
  )
```

## 6. Resources

- [Camunda 8 Migration Guide](https://docs.camunda.io/docs/next/guides/migrating-from-camunda-7)
- [Demo Company Repository](https://github.com/pme123/orchescala-democompany)
- Create issues in the [Orchescala GitHub repository](https://github.com/pme123/orchescala/issues)
