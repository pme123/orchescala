# Overview

The Engine Gateway provides a RESTful interface to interact with process engines, 
automatically routing requests to the appropriate BPMN engine based on the process definition and the configured engines.

![Gateway Architecture](architecture.png)

## Features

- **RESTful API**: Clean HTTP endpoints for all process operations
- **Automatic Engine Routing**: Gateway automatically selects the right engine (Camunda 7, Camunda 8 and Operaton)
- **OpenAPI Documentation**: Full API documentation
- **Type-Safe**: Leverages Scala 3 and Tapir for compile-time safety
- **ZIO Integration**: Built on ZIO for composable, type-safe effects
- **Bearer Token Authentication**: The token is verified (`tokenValidation`) and passed through to the engines REST API.
- **Public Access**: Selected workers, process starts and messages without a token (`/public/...`).
- **Identity Correlation**: JWT-based user identity extraction for process security
- **Domain Driven**: The API leverages the Domain Driven nature of Orchescala. 
  Meaning the bodies represent the Domain Objects - In-/Out-Objects of the process interactions.

## Architecture

The Gateway module is built on three main components:

### 1. GatewayServer

The `GatewayServer` is an abstract class that extends `EngineApp` and `ZIOAppDefault`. It provides the HTTP server infrastructure and combines all route handlers.

```scala mdoc
import orchescala.gateway.*
import orchescala.engine.*
import orchescala.worker.*
import zio.*

abstract class MyGatewayApp extends GatewayServer:
  def config: GatewayConfig = DefaultGatewayConfig(
    engineConfig = DefaultEngineConfig(),
    workerConfig = DefaultWorkerConfig(DefaultEngineConfig()),
    gatewayPort = 8888
  )
```

### 2. GatewayConfig

The `GatewayConfig` trait defines the configuration interface for the gateway:

- `engineConfig: EngineConfig` - Engine configuration (tenantId, parallelism, etc.)
- `workerConfig: WorkerConfig` - Worker configuration for init worker pattern
- `gatewayPort: Int` - HTTP server port (default: 8888)
- `tokenValidation: TokenValidation` - How the Bearer token is verified (default: `PresenceOnly` - see [Authentication](02-authentication.md))
- `validateToken(token: String)` - Validates the token according to `tokenValidation` - override it for other logic
- `extractCorrelation(token: String, in: JsonObject)` - Extract identity correlation from JWT
- `publicAccess: PublicAccess` - What is reachable without a Bearer token (default: nothing)
- `docsAuth: DocsAuth` - Authentication of the documentation routes `/docs` and `/site` (default: `Disabled`)
- `docsAppUrl` / `uiAppUrl` - The worker app of a project, for its docs (`/site/...`) and its UI (`/app/...`)
- `uiMaxFileSize`, `uiMaxConcurrentForwards`, `uiContentSecurityPolicy`, `docsForwardTimeout` - Limits for the forwarding

The `DefaultGatewayConfig` provides a basic implementation with JWT-based token extraction
(`impersonateProcessKey` takes a value of the input into the identity correlation).

### 3. Route Handlers

The gateway provides these route handlers:

- **ProcessInstanceRoutes**: Starting processes and querying instances
- **UserTaskRoutes**: Getting task variables and completing tasks
- **WorkerRoutes**: Triggering workers via gateway
- **MessageRoutes**: Sending messages to processes
- **SignalRoutes**: Broadcasting signals
- **DeploymentRoutes**: Deploying BPMN / DMN files to the engines (`/deployment`)
- **PublicRoutes**: The calls of `publicAccess` without a Bearer token (`/public/...`)
- **OpenApiRoutes**: The API documentation (`/docs`) and the documentation site (`/site`)
- **AppRoutes**: The UI bundles of the projects (`/app/{projectName}/`, forwarded to their worker app)

## Getting Started

### Basic Setup

```scala mdoc:reset
import orchescala.gateway.*
import orchescala.engine.*
import orchescala.worker.*
import zio.*

object MyGatewayApp extends GatewayServer:
  
  def config: GatewayConfig = DefaultGatewayConfig(
    engineConfig = DefaultEngineConfig(),
    workerConfig = DefaultWorkerConfig(DefaultEngineConfig()),
    gatewayPort = 8888
  )
```

## OpenAPI Documentation

The gateway automatically generates and serves OpenAPI documentation:

- **HTML Documentation**: `http://localhost:8888/docs`
- **OpenAPI YAML**: `http://localhost:8888/docs/OpenApi.yml`
- **Projects**: `http://localhost:8888/docs/openApis/{projectName}` - forwarded to the worker app of the project

## Next Steps

- [Authentication & Security](02-authentication.md) - Learn about token validation and identity correlation
- [Impersonation](03-impersonation.md) - Understand identity correlation and process security
- [BPMN Engine Support](04-engine-support.md) - Supported engines, routing, and worker forwarding
- [Demo Company](https://github.com/pme123/orchescala-democompany) - Check out an Example, on how to set up different BPMN-Engines.

