# BPMN Engine Support

Orchescala is designed to be **engine-agnostic**. The Gateway abstracts away the differences between
BPMN engines and provides a unified REST API regardless of which engine runs your processes.

## Supported Engines

Currently, Orchescala supports three BPMN engines:

| Engine        | Module                 | Client     | Description                                                        | State            |
|---------------|------------------------|------------|--------------------------------------------------------------------|------------------|
| **Camunda 7** | `orchescala-engine-c7` | `C7Client` | The classic Camunda Platform via REST API                          | Production       |
| **Camunda 8** | `orchescala-engine-c8` | `C8Client` | Zeebe Engine via REST API                                          | Proof of Concept |
| **Operaton**  | `orchescala-engine-op` | `OpClient` | [Operaton](https://operaton.org/) – the open-source Camunda 7 fork | Proof of Concept |

### Camunda 7

Camunda 7 is the classic, well-established BPMN engine with a REST API.
Orchescala communicates via the community REST client library.

**Authentication Options:**

- `C7LocalClient` – No authentication (local development)
- `C7BasicAuthClient` – Username/password authentication
- `C7OAuth2Client` – OAuth2 client credentials flow
- `C7BearerTokenClient` – The Bearer token of the caller is passed through (gateway)

```scala
// Local development
object MyC7Client extends C7LocalClient:
  val camundaRestUrl = "http://localhost:8080/engine-rest"

// Basic Auth
object MyC7Client extends C7BasicAuthClient:
  val camundaRestUrl = "http://localhost:8080/engine-rest"
  val username = "demo"
  val password = "demo"
```

### Camunda 8

The engine services call the Camunda 8 **REST API v2** (`C8RestClient`, `zeebeRest`).
Only the job workers use the official Camunda Java Client (`CamundaClient` - job streaming, `zeebeGrpc`).

**Authentication Options:**

- `C8SaasClient` – For Camunda 8 SaaS (OAuth2)
- `C8BearerTokenClient` – For self-managed with Bearer token authentication (passed through)
- `C8NoAuthClient` – For local development without authentication

```scala
// SaaS
object MyC8Client extends C8SaasClient:
  val zeebeGrpc = "https://xxx.zeebe.camunda.io:443"
  val zeebeRest = "https://xxx.operate.camunda.io:443"
  val audience = "zeebe.camunda.io"
  val clientId = "your-client-id"
  val clientSecret = "your-secret"
  val oAuthAPI = "https://login.cloud.camunda.io/oauth/token"

// Self-managed with Bearer token
object MyC8Client extends C8BearerTokenClient:
  val zeebeGrpc = "http://localhost:26500"
  val zeebeRest = "http://localhost:8080"
```

**Messages - correlation:**

`POST /message/{messageName}` takes the `processInstanceId` or the `businessKey` -
the same for all engines: the `processInstanceId` wins, a `businessKey` is then ignored.
Without both only a message start event can be triggered.

Camunda 8 correlates by the correlation key of the message.
So the BPMN decides which of the two it takes:

```xml
<bpmn:message id="Message_Reset" name="my-process-reset">
  <bpmn:extensionElements>
    <!-- sent with processInstanceId -->
    <zeebe:subscription correlationKey="=string(camunda.processInstance.key)" />
    <!-- or sent with businessKey -->
    <!-- <zeebe:subscription correlationKey="=camunda.processInstance.businessId" /> -->
  </bpmn:extensionElements>
</bpmn:message>
```

- `camunda.processInstance.key` is the own process instance - from _Camunda 8.10_, in every process.
- `camunda.processInstance.businessId` is the `businessKey` - from _Camunda 8.10_. The Gateway starts
  the process (by its id or by message) with it as the instance's
  [business id](https://docs.camunda.io/docs/components/concepts/process-instance-creation/#business-id),
  not as a variable: shown and searchable in Operate, passed on to call activities (no input mapping
  needed; `zeebe:calledElement businessId="=…"` overrides it), and the workers get it with their job.
  At most 256 characters; a cluster that enforces unique business ids answers a second start with the
  same `businessKey` with 409 while the first instance runs.
- Any variable works too: send its value as `businessKey`.

**Start by message with a `businessKey`:** the `businessKey` is the message's correlation key and
business id. A running instance waiting for this message with it gets it (e.g. the event subprocess
of the pattern «Einmalige Ausführung») - no process is started, the Gateway answers 409. Otherwise a
new instance starts, also when another instance with the same `businessKey` runs.

Limit: if the start with key is refused (an instance started with it runs and waits for no such
message), the message is sent again without correlation key, with the business id. Its instance may
then be created on another partition, and is taken as started there. A message without key lands in
a running instance only through an event with an empty correlation key (`""`) - with
`=camunda.processInstance.businessId` that does not happen, with an empty correlation key it would
give no 409.

### Operaton

[Operaton](https://operaton.org/) is the open-source fork of Camunda 7, maintained by the community.
Since Operaton keeps the Camunda 7 REST API, Orchescala reuses the same client library internally.

**Authentication Options:**

- `OpLocalClient` – No authentication (local development)
- `OpBasicAuthClient` – Username/password authentication
- `OpOAuth2Client(operatonRestUrl, clientCredentials)` – OAuth2 client credentials flow (a class)
- `OpBearerTokenClient` – The Bearer token of the caller is passed through (gateway)

```scala
// Local development
object MyOpClient extends OpLocalClient:
  val operatonRestUrl = "http://localhost:8080/engine-rest"
```

## Unified Architecture

All three engines implement the same `ProcessEngine` trait, which defines a common interface
for process operations:

```
ProcessEngine (trait)
├── processInstanceService     – Start processes, query variables
├── historicProcessInstanceService – Query process history
├── historicVariableService    – Query historic variables
├── incidentService            – Manage incidents
├── jobService                 – Query and manage jobs
├── messageService             – Correlate messages
├── signalService              – Broadcast signals
├── userTaskService            – Query and complete user tasks
└── deploymentService          – Deploy BPMN / DMN files
```

Each engine provides its own implementation:

- `C7ProcessEngine` → uses the Camunda 7 REST API
- `C8ProcessEngine` → uses the Camunda 8 REST API v2
- `OpProcessEngine` → uses the Operaton REST API

## Gateway: Automatic Engine Routing

The **Engine Gateway** (`GProcessEngine`) sits on top of the engine-specific implementations.
It enables you to run **multiple engines simultaneously** and routes each request to the correct engine automatically.

### How Routing Works

1. **Try all configured engines** – The Gateway tries each engine in sequence until one succeeds.
2. **Cache the result** – Once a process instance is found on a specific engine,
   the mapping is cached (15 minutes, max 100 entries) so subsequent requests go directly to the right engine.
3. **Heuristic optimization** – Without a cache entry, the format of a process instance ID decides
   which engines are tried first (the others follow in the configured order):
    - **Numeric format** (e.g., `2251799813685249`) → likely **Camunda 8** (its keys are always numbers)
    - **UUID format** (e.g., `f150c3f1-13f5-11ec-936e-0242ac1d0007`) → likely **Camunda 7 / Operaton**
      (the default ID generator of their Spring Boot starters)
    - **Anything else** (e.g., a business key like `order-4711`) → the configured order

   Only the format counts: a purely numeric business key (e.g., `4711`) is tried on Camunda 8 first too.

   It is only a guess for the order: a Camunda 7 / Operaton engine with numeric IDs (`DbIdGenerator`)
   is still found, after Camunda 8 answered with an error: a 404 (the ID is unknown) or any other
   error except a 409 - only a 409 stops the Gateway from trying the next engine.

### Configuration Example

The engines come from `engineZIO` - the generated `GatewayServerApp` (company `04-gateway`) looks like this:

```scala
import orchescala.gateway.*
import orchescala.engine.*
import orchescala.engine.c7.{C7DefaultBearerTokenClient, C7ProcessEngine, SharedC7ClientManager}
import orchescala.engine.c8.{C8DefaultBearerTokenClient, C8ProcessEngine, SharedC8ClientManager}
import orchescala.engine.gateway.GProcessEngine
import zio.ZIO

object GatewayServerApp extends GatewayServer, CompanyEngineGApp, CompanyEngineC7Config, CompanyEngineC8Config:

  override lazy val config: GatewayConfig = DefaultGatewayConfig(
    engineConfig = engineConfig, // supportedEngines = Seq(EngineType.C7, EngineType.C8)
    workerConfig = companyWorkerConfig,
    tokenValidation = tokenValidation
  )

  // the caller's (verified) token is passed through to the engines
  lazy val c7Client = C7DefaultBearerTokenClient(c7RestUrl)
  lazy val c8Client = C8DefaultBearerTokenClient(c8GrpcUrl, c8RestUrl)

  override def engineZIO: ZIO[Any, Nothing, ProcessEngine] =
    (for
      c7Engine <- C7ProcessEngine.withClient(c7Client)(using engineConfig)
      c8Engine <- C8ProcessEngine.withClient(c8Client)(using engineConfig)
      // the first engine is the default engine - change the order to change it
      given Seq[ProcessEngine] = Seq(c7Engine, c8Engine)
    yield GProcessEngine()(using engineConfig))
      .provideLayer(SharedC7ClientManager.layer ++ SharedC8ClientManager.layer)
```

With this setup, the Gateway provides a **single REST API** that transparently handles processes
on Camunda 7/ Operaton and Camunda 8.

## Worker Support per Engine

Workers also have engine-specific implementations, following the same pattern:

| Engine        | Worker Module          | Description                                | State            |
|---------------|------------------------|--------------------------------------------|------------------|
| **Camunda 7** | `orchescala-worker-c7` | External Task workers via Camunda 7 Worker | Production       |
| **Camunda 8** | `orchescala-worker-c8` | Job workers via Camunda 8 Worker           | Proof of Concept |
| **Operaton**  | `orchescala-worker-op` | External Task workers via Operaton Worker  | Proof of Concept |

All workers share the same base `Worker` abstraction from `orchescala-worker`,
so your business logic remains **engine-independent**.

## Worker Forwarding

The Gateway supports **forwarding worker requests** to remote Worker applications via HTTP.
This allows you to deploy workers as independent microservices.

The `EngineConfig.workerAppUrl` function determines where a worker request should be sent,
based on the topic name. If it returns `None`, the worker is executed locally.

```scala
// Default (DefaultEngineConfig.defaultWorkerAppUrl):
// - on localhost: http://localhost:5555
// - else: the first two parts of the topic name as host, e.g. `mycompany-myproject-get-account` -> http://mycompany-myproject:5555
workerAppUrl = topicName => DefaultEngineConfig.defaultWorkerAppUrl(topicName, EnvironmentDetector.isLocalhost)

// All workers in one app
workerAppUrl = _ => Some("http://my-worker-app:5555")
```

## Adding a New Engine

The modular architecture makes it straightforward to add support for additional BPMN engines.
The key steps are:

1. **Implement `ProcessEngine`** – Provide implementations for all service traits
   (`ProcessInstanceService`, `UserTaskService`, etc.)
2. **Create a Client** – Define a client trait for connection management
3. **Register in the Gateway** – Add the new engine to the `GProcessEngine` configuration
4. **Implement Workers** (optional) – Provide engine-specific worker implementations

The shared `orchescala-engine` module defines all interfaces, ensuring that any new engine
integrates seamlessly with the existing Gateway, API documentation, and simulation infrastructure.

