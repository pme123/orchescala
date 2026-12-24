# Versions and Requirements

What you need to build and run Orchescala @VERSION@, and how to run the process engines locally.
The source of truth for all versions is the build: [project/Dependencies.scala](https://github.com/pme123/orchescala/blob/develop/project/Dependencies.scala),
[project/Settings.scala](https://github.com/pme123/orchescala/blob/develop/project/Settings.scala) and
[project/build.properties](https://github.com/pme123/orchescala/blob/develop/project/build.properties).

## Build

| | Version | |
|---|---|---|
| Scala | 3.10.1 | `scalaV` in `project/Settings.scala` |
| sbt | 2.1.0 | `project/build.properties` |
| Java | 17 or newer | Java sources are compiled for 17; CI and releases run on Java 21 |
| Node | 22.18 or newer | the front-end modules (Orch Spec, Orch Ops, Orch Doc, Orch Studio); 22.12 for the docs and the DMN Tester client |
| Docker image | [orchescala-base-image](https://github.com/pme123/orchescala-base-image) | the default base image of the generated apps (`dockerBaseImage` in the company's `project/ProjectDef.scala` overrides it) |

## Process Engines

| Engine | Version | Library |
|---|---|---|
| Camunda 7 | 7.24.0 | `camunda-external-task-client`, `camunda-engine-rest-client-openapi-java` |
| Camunda 8 | 8.10.9 | `camunda-client-java` (job workers); the engine services use the REST API v2 |
| Operaton | 1.1.0 | `operaton-external-task-client` |

## Main Libraries

| Library | Version | Used for |
|---|---|---|
| ZIO | 2.1.27 | effects of the engines, workers and simulations |
| zio-http | 3.11.6 | the gateway and the worker app |
| Tapir | 1.14.1 | API definitions and the OpenAPI documentation |
| sttp client | 3.11.0 | REST calls of the Service Workers and the simulations |
| Circe | 0.14.17 | JSON |
| Iron | 3.4.1 (`iron-circe`) | refined types in the domain |
| Chimney | 2.1.1 | mappings between domain objects |
| dmn-scala | 1.12.6 | the DMN Tester |
| HikariCP / PostgreSQL | 7.1.0 / 42.7.14 | [Persistence](../functionalityDsls/persistence.md) |

## Local Engines

To run your processes locally, start the engines you need - each on its own port:

| Engine | Port | Setup |
|---|---|---|
| Camunda 7 | 8080 | your Camunda 7 Run or Spring Boot app |
| Camunda 8 Run | 8181 (Zeebe gRPC 26500) | [CAMUNDA8-LOKAL.md](https://github.com/pme123/orchescala/blob/develop/06-gateway/CAMUNDA8-LOKAL.md) |
| Operaton Run | 8282 | [OPERATON-LOKAL.md](https://github.com/pme123/orchescala/blob/develop/06-gateway/OPERATON-LOKAL.md) |

The two guides are in German; the scripts are in `06-gateway`.

### Camunda 8

`./c8run-setup.sh` checks the JDK (21 - 25), downloads the C8 Run release and sets the port to 8181
(`--port`, `--version`, `--start`, `--list`, `--url` to change that).
Start it with the generated `start-8181.sh`, stop it with `shutdown.sh`.

- Operate: http://localhost:8181/operate, Tasklist: http://localhost:8181/tasklist - login `demo` / `demo`
- C8 Run has no OIDC/Keycloak and no Optimize - auth and cluster behaviour you test elsewhere.
- Prefer 8.9 or newer: older versions start an Elasticsearch that needs much more memory and does not start with JDK 24+.

The generated `CompanyEngineC8Config` uses port 8080 by default (gRPC 26500 fits) - for C8 Run set:

```bash
export CAMUNDA_C8_REST_URL=http://localhost:8181
export CAMUNDA_C8_OPERATE_URL=http://localhost:8181/operate/processes/
```

### Operaton

`./operaton-setup.sh` checks the JDK (17 or newer), downloads the Operaton Run release and sets the port to 8282
(`--port`, `--version`, `--start`, `--list`, `--url`). Start it with the generated `start-8282.sh`.
Or with Docker:

```bash
docker run -d --name operaton -p 8282:8080 operaton/operaton:latest
```

- Cockpit: http://localhost:8282/operaton/app/cockpit/, REST: http://localhost:8282/engine-rest/
- The generated `CompanyEngineOpConfig` uses these URLs by default (`OPERATON_REST_URL`, `OPERATON_COCKPIT_URL`).

Operaton is the community fork of Camunda 7 - API-compatible with Camunda 7.24, so moving a Camunda 7 process
to Operaton is much less work than moving it to Camunda 8 (see [Migration C7 to C8](migrationC7toC8.md)).
