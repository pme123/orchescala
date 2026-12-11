## General Concerns
(General Variables)

To avoid a lot of boilerplate in your _Input Objects_, we define a list of input variables we handle by default.

We generate a description with the API Documentation under [_General Variables_](exampleApi/OpenApi.html).

- orchescala-api:
    - Creates the documentation of these variables, including example.
    - For mocking, it will generate a concrete example in each Process or ServiceProcess.

- orchescala-simulation:
    - Adds them, if defined to call the Camunda's REST API.

- orchescala-worker:
    - Part of the implementation.

You can override the list of variables, you support in your _ApiProjectCreator_, like

```scala
import orchescala.domain.InputParams.*

override def supportedVariables: Seq[InputParams] = Seq(
  _servicesMocked,
  _outputMock,
  _outputServiceMock,
  _handledErrors,
  _regexHandledErrors,
  _identityCorrelation
)
```

> [!NOTE]
> If you use our Workers - you must use the predefined Variables.

### Mocking
This looks a bit strange, that mocking is at the domain level.
However, it turns out that this is quite helpful:

- API Documentation: You see if a process provides Mocking, and/or if it is possible to mock certain sub processes.
- Simulation: You can simply mock sub processes and workers.
- Postman Requests: You can manipulate with mocks the path taken in the process (even on production).

> [!NOTE]
> The mocking is done with General Variables - see also the chapter above.
>
> **The Usage** is described here under [_General Variables_](exampleApi/OpenApi.html)
>
> As **Simulations** use mocking the most, we describe it [there](functionalityDsls/simulation.md#mocking)
> in more detail.

We have four ways to mock. Each possibility is done with a dedicated Process Variable.

#### 1. Services mocked

- Variable: `_servicesMocked: Boolean` - default: _false_

In a process, this mocks every _ServiceTask_ (_ServiceWorker_),
with the `serviceMock` (`MockedServiceResponse[ServiceOut]`).

#### 2. Mocked Workers

- Variable: `_mockedWorkers: StringOrSeq` - default: _none_
  (`StringOrSeq` is a list or a comma-separated String: `Seq("a", "b")` or `"a, b"`)

In a process, this mocks the _SubProcesses_ and _ServiceTasks_,
if their _topicName_ or _processName_ is in this list.

_Processes_ must have an _InitWorker_ and you need to add an _In Mapping_ in the _BPMN_!

#### 3. Mocked Output

- Variable: `_outputMock: Option[Out]` - default: _None_

A Process or a Worker, can be mocked with its `Out` object.

_Processes_ must have an _InitWorker_!

#### 4. Mocked Service Output

- Variable: `_outputServiceMock: Option[MockedServiceResponse[ServiceOut]]` - default: _None_

A _ServiceWorker_, can be mocked with its `ServiceOut` object.

This allows you also to mock failures in the Service, e.g. `MockedServiceResponse.error(404)`.

#### 5. Mocked Service Output - by the service

- Variable: `_remoteServiceMock: Option[MockedServiceResponse[ServiceOut]]` - default: _None_

Like `_outputServiceMock` - but the _ServiceWorker_ still calls the service, so the way to it runs
as well (API gateway, authentication, token). It sends the mock along:

- `X-Orchescala-Service-Mock`: the `MockedServiceResponse` as JSON, Base64 (UTF-8)
- `X-Orchescala-Service-Mock-Status`: its `respStatus`
- `X-Orchescala-Service-Mock-Body`: its `respBody` as is (JSON, Base64) - a simple mock server
  returns it decoded, without parsing

A mock server behind the service answers with it; a real service does not know the headers and
ignores them - so a forgotten `_remoteServiceMock` fakes nothing in production.

In a simulation: `serviceTask(..).mockRemoteServiceWith(MockedServiceResponse.success200(..))`.

#### Mocking Input (`_outputMock` & `_outputServiceMock`)

We define specific Mocks of a Process in its Input Class (`In`).

```scala
  case class In(
                 //..
                 mocks: Option[Mocks] = None
               )
```
For better readability we put all Mocks in a separate _case class_:

```scala
  case class Mocks(
                    @description(serviceOrProcessMockDescr(GetAccount.Out()))
                    getAccountMock: Option[GetAccount.Out] = None,
                    @description(serviceOrProcessMockDescr(GetAccount.serviceMock))
                    getServiceAccountMock: Option[MockedServiceResponse[GetAccount.ServiceOut]] = None,
                  )
```
This class contains all mocks as optional variables.

- In the _BPMN_ you map the mocks to the according `_outputMock` or `_outputServiceMock`.

    - `getAccountMock` -> `_outputMock`
    - `getServiceAccountMock` -> `_outputServiceMock`

### Process Configuration
The configuration of a process is also part of the Input object (`In`),
and so part of the domain specification.

Like the _Mocks_, this has these advantages:

- API Documentation: You see if there are technical variables that you can adjust. E.g. _Timers_ etc.
- Simulation: You can simply set a _Timer_ to 0, to also test _Timers_.
- Postman Requests: A Business Analyst can test the process also, without waiting until a _Timer_ is due.

We define the configuration of a Process in its Input Class (`In`).

```scala
  case class In(
                 //..
                 inConfig: Option[InConfig] = None,
               )
```
For better readability we put all Configurations in a separate _case class_:

```scala
  case class InConfig(
                       @description("Timer to wait....")
                       waitForInput: String = "PT2H"
                     )
```

The class contains all variables with its default values.

### Mapping
By default, all output variables (`Out`) of a Worker are on the process (External Task completion).

To reduce the variables you have two possibilities, that also can be combined:

#### 1. Filter Output Variables

- Variable: `_outputVariables: StringOrSeq` - default: _none_

You can filter the Output with a list of variable names you are interested in.
This list may include all variables from the output (`Out`).

If you want no Output at all, you can set this variable to `"NoOutput"` or any other name that is not in the output.

#### 2. Manual Output Mapping

- Variable: `_manualOutMapping: Boolean` - default: _false_

This will complete the External Task only with **local** output variables.
And you must do the output mapping manually in the _BPMN_.


> [!NOTE]
> This is needed, if you have the output variable already in the process with another value.

### Exception Handling

To handle an Exception in a Worker, we can do the following:

#### 1. List of Error Codes

- Variable: `_handledErrors: StringOrSeq` - default: _none_

To handle Errors in a _ServiceTask_, you need to define a list of error codes.
If an error has this error code, it will complete with a _BpmnError_, instead a Failure.

If you want to handle **all** Errors, you can use `CatchAll` instead of listing all possible error codes.

#### 2. List of Error Messages

- Variable: `_regexHandledErrors: StringOrSeq` - default: _none_

If the error code is not enough, you can also add a list of regex expressions, to filter the Errors you handle.

For example, you want to handle a _400_ error, but only if the message contains _bad response_.

#### Error Variables

If an error is handled, the worker will add the following variables to the process:

- `errorCode: String` - the error code (`WorkerError.errorCode`)
- `errorMsg: String` - the error message (`WorkerError.errorMsg`)

### Authorization

#### Identity Correlation

- Variable: `_identityCorrelation: Option[IdentityCorrelation]` - set by the engine when the process is started

The signed identity of the user who started the process (user, email, impersonation id, issue time
and a signature bound to the process instance). Workers use it to call services in the name of that user -
also when the user's token expired long ago in a long-running process.

- Variable: `_identityCorrelationOfActor: Option[IdentityCorrelation]` - set by the engine

The signed identity of the user who completed a _User Task_ or sent a _Message_.
The BPMN decides whether the process takes it over (`_identityCorrelation = _identityCorrelationOfActor`).

See [Identity Correlation & Impersonation](gateway/03-impersonation.md) for the details.

### Idempotency

- Variable: `_idempotentId: Option[IdempotentId]` - default: _none_

An id that makes a service call idempotent: a _ServiceWorker_ gets it in
`inputHeaders(in: In, idempotentId: Option[IdempotentId])` - override it to send it as a header.
`idempotentIdToUUID(idempotentId, in)` turns it into a UUID (from the whole input if there is none).

### Validation

The Validation is handled by all [_Workers_](functionalityDsls/worker.md) and no additional variables are needed.

The following objects are handled:
- Input Variables (`In`)
- Service Output Variables (Service Output Body `ServiceOut`)
