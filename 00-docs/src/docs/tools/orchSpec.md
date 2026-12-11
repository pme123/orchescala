# Orch Spec

_Orch Spec_ is the process specification as an app instead of a wiki page: analysts and developers
describe a process together - its flow, data model, services and mappings - and the app turns it
into what _Orchescala_ needs: the BPMN for Camunda 7 / Operaton or Camunda 8, the domain classes
and a description for the implementation.

It is a pure client app (React, TypeScript, bpmn-js) without a backend. The specifications are JSON
files in a shared folder: a **local folder** (File System Access API - Chrome/Edge, also a synced
OneDrive or Drive folder) or a **SharePoint** library (Microsoft Graph with the Entra login, any browser).

> [!NOTE]
> The app itself is in German - the names of buttons and dialogs below are quoted as the app shows them.
> Its full manual is the [README of 04-orch-spec](https://github.com/pme123/orchescala/blob/develop/04-orch-spec/README.md).

## Where it runs

- **With the documentation site:** the sbt build bundles _Orch Spec_ with the documentation apps
  (`04-orch-doc`). On the site it is served under `spec/` - through the gateway at `/site/spec/`
  (see [Engine Gateway](../gateway/01-overview.md)) - and the top bar of the site shows a **Spec** button.
  The app finds the process catalog of the site at `../`.
- **Locally**, for development:
  ```bash
  cd 04-orch-spec
  npm install && npm run dev   # http://localhost:3002/orch-spec/
  ```
  With `?demo` the app starts with the example data of `sample-data/` (dev server only).

Every company has a folder for its specifications - by convention `00-docs/testdata/spec` in the
company project (`docsSpecDir` of the `CompanyOrchescalaDevHelper`). `./helper.scala prepareDocs`
creates it, and the local preview of the documentation site offers it on the start page.

The shared folder looks like this:

```text
<shared folder>/
├── config/model.json        service catalog, domain types, login, patterns
├── users.json               who works here (for @ in comments)
├── pages/                   the pages of the app
├── services/                the service collections
└── processes/
    ├── <slug>.json          the specification
    ├── <slug>.bpmn          its diagram
    └── <slug>.audit.jsonl   its history
```

Changes are saved about a second after the last input; conflicts are detected (`lastModified` / ETag).

## Concepts

### The process as a tree

An imported BPMN is shown as a **tree**, not a table: a gateway carries its branches until they join,
a subprocess its steps, a jump back is a **loop**, retries, link events, error and side paths are
recognized. Each step has a **status** (draft, adjusted, final, implemented …), and findings - a
wrong FEEL expression, a missing mandatory field, an unknown service - are marked in the tree.

Next to the tree is the **BPMN editor** (bpmn-js): changes in the diagram and in the specification
are matched in both directions.

### Data model and interactions

The class builder holds the data model of the process, as the [BPMN DSL](../bpmnDsl.md) needs it:

- The process with its `In`, `Out`, `InitIn` and `InConfig`. The `InConfig` is mostly generated from
  the flow: per loop its `max…`, `counter…` and `timerWait…`, per service and subprocess its mock
  (`…Mock: Option[<Object>.Out] = None`).
- An **interaction** per point where the process talks to the outside - each with its own `In`
  and/or `Out`:

| Step                                             | becomes                        |
|--------------------------------------------------|--------------------------------|
| user task                                        | `CompanyBpmnUserTaskDsl`       |
| own worker (topic starts with the process)       | `CompanyBpmnCustomTaskDsl`     |
| signal of the process (thrown or caught)         | `CompanyBpmnSignalEventDsl`    |
| message                                          | `CompanyBpmnMessageEventDsl`   |
| DMN decision (`decisionRef` starts with the process) | `CompanyBpmnDecisionDsl`   |

Classes, fields, enums (also as ADT with cases) and maps are edited in the app; types of other
projects come from the **domain catalog**.

### Services, catalog and mappings

The **service catalog** comes from the OpenAPI of the projects (`03-api/OpenApi.yml`) - workers,
processes, user tasks and signals with their inputs and outputs, i.e. what is deployed.
The domain catalog is read from the Scala sources of the projects (or from the documentation site).

At a service task or a call activity you choose the service and map its inputs and outputs with
**FEEL** expressions. On export they are written in the form of the engine (see below).

- **«Services»** - a **service collection** is what an OpenAPI of a service project offers, wrapped as
  _Orchescala_ does it: per operation a service task with `In`/`Out` and `ServiceIn`/`ServiceOut`,
  plus its [Service Worker](../functionalityDsls/worker.md#service-worker).
- A **service orchestration** («Neue Orchestrierung») is a worker that calls services of the
  collections - modelled like a process with service and script tasks and gateways. It is exported as
  a [Custom Worker](../functionalityDsls/worker.md#custom-worker) (`CompanyBpmnCustomTaskDsl`) whose
  `runWorkZIO` calls the services. Service tasks and orchestrations offer the same tools as processes.

### Patterns

Much of a BPMN is a convention that looks the same in every process. Such building blocks are
**patterns**: you choose one at an element instead of drawing it; the import recognizes them and the
export writes them in the form of the engine.

_Orchescala_ brings these **standard patterns** for Camunda 7 and 8 (`04-orch-spec/src/standardPatterns.ts`):

| Pattern                                      | Where                     | What it does                                                              |
|----------------------------------------------|---------------------------|---------------------------------------------------------------------------|
| Init Process (`init-process`)                | service task              | the first step, topic = process id; a mocked process ends with `output-mocked` |
| Identität übernehmen (`identity-take-over`)  | intermediate event        | from here the process works with the identity of the user who did the task |
| Identität zurücksetzen (`identity-reset`)    | intermediate event        | back to the identity before                                               |
| Mocks und Identität weitergeben (`propagate-mocks`) | call activity      | passes `_servicesMocked`, `_mockedWorkers` and `_identityCorrelation` on  |
| Einmalige Ausführung (`unique-execution`)    | process                   | starts by message with a `businessKey`; a second start for the same case lands in the running instance |
| Prozess-Status am Ende (`process-status`)    | end event                 | sets `processStatus` (default `succeeded`)                                |
| Prozess mit Fehler stoppen (`stop-with-error`) | end or throw event      | stops the process with an incident whose message describes the problem    |
| Prozess-Event senden (`send-process-event`)  | call activity             | reports a step (e.g. `started`, `finished`) to an own event process       |
| Abbruch per Signal (`cancel-by-signal`)      | process                   | the signal `cancel-<instance>` cancels the instance with `processStatus = canceled` |

Example processes and their documentation are in `democompany-patterns` of the
[democompany](https://github.com/pme123/orchescala-democompany). A company adds its own patterns
in the admin area («Pattern»); an own pattern with the same ID replaces a standard one.

### Camunda 7 / Operaton and Camunda 8

The specification only knows the BPMN; which engine a project runs on is set in _Orchescala_
(`engineType` in `PROJECT.conf`). A click on the engine in the header converts the diagram to the
other engine and back - layout, IDs, topics and names stay, patterns go over in their form for the
other engine.

## Abgleich - specification and implementation

**«Mit BPMN abgleichen»** reads the BPMN again and takes over its structure. The business texts
(description, note, open question, meaning of the mappings) stay - matched by the stable BPMN element ID.
Nothing is taken over at once: a **preview** shows what is new, changed or gone, in the flow and in the
data model.

With the domain of the project (from the catalog, a project folder or a ZIP) the data model is
**merged**, not replaced: the structure (fields, types, `Option`/`Seq`/`Map`, values) comes from the
domain; descriptions, examples and IDs stay. What the domain no longer knows is reported, and only
removed if you want - a draft is ahead of the domain, not outdated.

## Export

| Export         | for                     | content                                                            |
|----------------|-------------------------|--------------------------------------------------------------------|
| **Fachlich**   | business, review        | the flow in prose, descriptions, open points                       |
| **Orchescala** | implementation and AI   | per step: topic, service, mappings, errors, mocks, branches         |
| **Scala**      | implementation          | the data model as _Orchescala_ domain, file by file                 |
| **BPMN**       | implementation, import  | the diagram for Camunda 7 / Operaton or Camunda 8                  |
| **JSON**       | backup                  | the specification itself                                           |

In the BPMN export the mappings are written in the form of the engine: FEEL with `zeebe:ioMapping` for
Camunda 8; for Camunda 7 JUEL with Spin (`prop("…").stringValue()`), translated from FEEL by its
syntax tree. What has no JUEL counterpart stays as FEEL and is reported as «Stelle zum Prüfen».
Control variables like `_manualOutMapping`, `_outputVariables` and the mocks (`_outputMock`) are set
as the workers expect them (see [General Concerns](../generalConcerns.md)).

## From the spec to the code

The helper brings a specification into the project:

- **A new process:** in _Export_ **«Process from Spec»** copies the whole command
  `./helper.scala processFromSpec orchspec:…` - pasted in the project it creates the BPMN, the domain
  classes and everything else a process needs.
  See [processFromSpec](../development/projectDev.md#processfromspec).
- **Changes later:** when the spec lives in the project (`spec/`), `./helper.scala processFromSpec --check`
  shows what changed in the spec and the plan, `--merge` brings it into the code - the code is the
  basis, the implementation is not lost. Conflicts stay, or get markers with `--markers`.
  See [Merge from Orch Spec](../development/projectDev.md#merge-from-orch-spec---check-and---merge).

Service collections and orchestrations go the same way: the helper creates what is missing,
compares what exists (it never overwrites) and registers the workers in the `WorkerApp`.

## More

- **Pages of the app** («Seiten»): a designer for pages that read data or start a process - public
  (`/public` at the gateway) or with login and roles.
- **Comments and history:** comments per step with mentions (`@`), and a history of who changed what.
- **AI mode:** when [Orch Studio](orchStudio.md) enables it, the app drafts pages and processes with Claude.
- **CLI:** the same logic for scripts and CI, e.g. `node tools/bpmn2spec.ts <file.bpmn> [target.json]`
  and `node tools/domain2catalog.ts <folder…> --out model.json`.

> [!IMPORTANT]
> _Orch Spec_ is not MIT licensed like the rest of _Orchescala_: it is under the
> **Business Source License 1.1** (z9nai GmbH) - non-production use is free, and four years after
> publication it becomes MIT. See `04-orch-spec/LICENSE`.
