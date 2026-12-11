package orchescala.api

import orchescala.BuildInfo
import orchescala.domain.*
import io.circe.Encoder
import sttp.apispec.openapi.*
import sttp.apispec.openapi.circe.yaml.*
import sttp.tapir.*
import sttp.tapir.docs.apispec.DocsExtension
import sttp.tapir.docs.openapi.{OpenAPIDocsInterpreter, OpenAPIDocsOptions}

import java.text.SimpleDateFormat
import java.util.Date
import scala.jdk.CollectionConverters.*

trait ApiCreator extends PostmanApiCreator, TapirApiCreator:

  protected def companyProjectVersion: String
  protected def projectDescr: String
  protected def apiProjectConfig: ApiProjectConfig = ApiProjectConfig(apiConfig.projectConfPath)

  def supportedVariables: Seq[InputParams] =
    InputParams.values.toSeq
      .filterNot(_ == InputParams._identityCorrelationPending) // set by the engine only

  def document(apis: CApi*): Unit =
    val apiDoc = ApiDoc(apis.toList)
    apiConfig.init // pulls all dependencies.
    ModelerTemplGenerator(version,
      apiConfig.modelerTemplateConfigs, 
      projectName, apiProjectConfig.companyName).generate(
      collectApis(apiDoc)
    )
    ModelerTemplUpdater(apiConfig, apiProjectConfig).update()
    writeOpenApis(apiDoc)
    writeCatalog(apiDoc)
  end document

  private def writeOpenApis(apiDoc: ApiDoc): Unit =
    writeOpenApi(
      apiConfig.openApiPath,
      openApi(apiDoc),
      apiConfig.openApiDocuPath
    )
    writeOpenApi(
      apiConfig.postmanOpenApiPath,
      postmanOpenApi(apiDoc),
      apiConfig.postmanOpenApiDocuPath
    )
    println(s"Check Open API Docu: ${apiConfig.openApiDocuPath}")
  end writeOpenApis

  protected lazy val openAPIDocsInterpreter      =
    OpenAPIDocsInterpreter(docsOptions =
      OpenAPIDocsOptions.default.copy(
        defaultDecodeFailureOutput = _ => None,
        schemaName = schemaName
      )
    )

  /** Tapir names a Component by the short class name - so the `In` / `Out` / `InitIn` of every
    * process, worker and mock collapse to `In`, `In1`, `In2`, … and a mock field of type
    * `GetClientSearch.Out` reads as `Out12` in the doc. These generated names get their owner
    * (the enclosing object - the last PascalCase segment) as prefix: `GetClientSearch.Out`.
    * Everything else keeps Tapir's default (`ProductGroup`, `RentalParty`, …).
    */
  protected def schemaName(name: Schema.SName): String =
    val segments = name.fullName.split("[.$]").filter(_.nonEmpty).toSeq
    val short    = segments.lastOption.getOrElse(name.fullName)
    val owner    = segments.dropRight(1).lastOption.filter(_.headOption.exists(_.isUpper))
    val base     =
      if ownedShortNames(short) then owner.map(o => s"$o.$short").getOrElse(short)
      else short
    (base +: name.typeParameterShortNames).mkString("_")
  end schemaName

  protected def ownedShortNames: Set[String] = Set("In", "Out", "InitIn", "InConfig")
  import sttp.tapir.json.circe.*
  protected def openApi(apiDoc: ApiDoc): OpenAPI =
    val endpoints = create(apiDoc)
    removeCoproductTitles(
      openAPIDocsInterpreter
        .toOpenAPI(
          endpoints,
          info(title, Some(description)),
          docsExtensions = List(DocsExtension.of(
            "tags",
            apiDoc.groupTags.asJson
          ))
        )
    )

  end openApi

  protected def postmanOpenApi(apiDoc: ApiDoc): OpenAPI =
    val endpoints = createPostman(apiDoc)
    removeCoproductTitles(
      openAPIDocsInterpreter
        .toOpenAPI(endpoints, info(title, Some(postmanDescription)))
        .servers(servers)
    )
  end postmanOpenApi

  /** Tapir adds a fallback `title` (the Schema name) to every named Component - also to the parent
    * of a Coproduct (`oneOf`). Redoc then labels every `oneOf` Button with that parent title
    * ("RentalParty or RentalParty or ...") instead of the titles of the referenced Components.
    *
    * So we remove the title on `oneOf` Schemas - the Components themselves keep theirs.
    */
  protected def removeCoproductTitles(openApi: OpenAPI): OpenAPI =
    openApi.copy(components =
      openApi.components.map: components =>
        components.copy(schemas =
          components.schemas.map:
            case (name, schema: sttp.apispec.Schema) if schema.oneOf.nonEmpty =>
              name -> schema.copy(title = None)
            case other                                                        =>
              other
        )
    )
  end removeCoproductTitles

  protected def createChangeLog(): String =
    val changeLogFile = basePath / "CHANGELOG.md"
    if changeLogFile.toIO.exists() then
      s"""
         |<details>
         |<summary><b><i>CHANGELOG.md</i></b></summary>
         |<p>
         |
         |${os.read
          .lines(changeLogFile)
          .tail
          .map(_.replace("##", "###"))
          .map(replaceJira(_, apiConfig.jiraUrls))
          .mkString("\n")}
         |
         |</p>
         |</details>
         |""".stripMargin
    else
      ""
    end if
  end createChangeLog

  protected def createGeneralVariables(): String =
    s"""|<p/>
        |<details>
        |<summary>
        |<b><i>General Variables</i></b>
        |</summary>
        |
        |<p>
        |
        |### Mocking
        |""".stripMargin +
      createGeneralVariable(
        InputParams._servicesMocked,
        "Mock all the _ServiceWorkers_ in your process with their default Mock:",
        "process(..)\n  .mockServices",
        s"\"${InputParams._servicesMocked}\": true,"
      ) +
      createGeneralVariable(
        InputParams._mockedWorkers,
        s"""Mock any Process- and/or ExternalTask-Worker with their default Mocks.
           |This is a list of the _Worker topicNames or Process processNames_, you want to mock.
           |${listOfStringsOrCommaSeparated("mySubProcess,myOtherSubProcess,myService")}
           |
           |_Be aware_: For Sub-Processes, this expects an _InitWorker_ where the _topicName_ is equal to the _processName_.
           |""".stripMargin,
        """process(..)
          |  .mockedWorkers("mySubProcess1", "mySubProcess2") // creates a list with SubProcessess
          |  .mockedWorker("myOtherSubProcess") // adds a SubProcess""".stripMargin,
        """"mockedWorkers": ["mySubProcess", "myOtherSubProcess, myService"],"""
      ) +
      createGeneralVariable(
        InputParams._outputMock,
        """Mock the Process or ExternalTask (`Out`)
          | - You find an example in every _Process_ and _ExternalTask_.
          |""".stripMargin,
        """process(..) // or serviceTask(..)/customTask(..)
          |  .mockWith(outputMock)""".stripMargin,
        """"outputMock": {..},"""
      ) +
      createGeneralVariable(
        InputParams._outputServiceMock,
        """Mock the Inner-Service (`MockedServiceResponse[ServiceOut]`)
          | - You find an example in every _ServiceTask_.
          |""".stripMargin,
        """serviceTask(..)
          |  .mockServiceWith(MockedServiceResponse
          |     .success200(inOut.defaultServiceOutMock))""".stripMargin,
        s""""outputServiceMock": ${MockedServiceResponse
            .success200("Example String Body")
            .asJson.deepDropNullValues},""".stripMargin
      ) +
      createGeneralVariable(
        InputParams._remoteServiceMock,
        """Like `_outputServiceMock` - but the worker still calls the service (gateway, auth) and sends
          |the mock along in the header `X-Orchescala-Service-Mock` (Base64 of the JSON).
          |A mock server behind the service answers with it; a real service ignores it.
          |""".stripMargin,
        """serviceTask(..)
          |  .mockRemoteServiceWith(MockedServiceResponse
          |     .success200(inOut.defaultServiceOutMock))""".stripMargin,
        s""""_remoteServiceMock": ${MockedServiceResponse
            .success200("Example String Body")
            .asJson.deepDropNullValues},""".stripMargin
      ) +
      "### Mapping" +
      createGeneralVariable(
        InputParams._outputVariables,
        s"""You can filter the Output with a list of variable names you are interested in.
           |This list may include all variables from the output (`Out`). We included an example for each Process or ExternalTask.
           |${listOfStringsOrCommaSeparated("name,firstName")}
           |""".stripMargin,
        """process(..) // or serviceTask(..)/customTask(..)
          |  .withOutputVariables("name", "firstName") // creates a list with outputVariables
          |  .withOutputVariable("nickname") // adds a outputVariable""".stripMargin,
        """"_outputVariables": ["name", "firstName"],"""
      ) +
      createGeneralVariable(
        InputParams._manualOutMapping,
        s"""By default all output Variables (`Out`) are on the Process for _External Tasks_.
           |If the filter _${InputParams._outputVariables}_ is not enough,
           |you can set this variable - every output variable is then local.
           |
           |_Be aware_ that you must then manually have _output mappings_ for each output variable!
           |""".stripMargin,
        """serviceTask(..) // or customTask(..)
          |  .manualOutMapping""".stripMargin,
        """"_manualOutMapping": true,"""
      ) + "### Mocking" +
      createGeneralVariable(
        InputParams._handledErrors,
        s"""A list of error codes that are handled (`BpmnError`)
           |${listOfStringsOrCommaSeparated("validation-failed,404")}
           |
           |At the moment only _ServiceTasks_ supported.
           |""".stripMargin,
        """serviceTask(..)
          |  .handleErrors(ErrorCodes.`validation-failed`, "404") // create a list of handledErrors
          |  .handleError("404") // add a handledError""".stripMargin,
        s""""_handledErrors": ["validation-failed", "404"],""".stripMargin
      ) +
      createGeneralVariable(
        InputParams._regexHandledErrors,
        s"""You can further filter Handled Errors with a list of Regex expressions that the body error message must match.
           |${listOfStringsOrCommaSeparated(
            "SQL exception,\"errorNr\":\"20000\""
          )}
           |
           |At the moment only _ServiceTasks_ supported.
           |""".stripMargin,
        """serviceTask(..)
          |  .handleErrorWithRegex("SQL exception")
          |  .handleErrorWithRegex("\"errorNr\":\"20000\"")""".stripMargin,
        s""""_regexHandledErrors": ["SQL exception", "\"errorNr\":\"20000\""],""".stripMargin
      ) +
      "### Authorization" +
      createGeneralVariable(
        InputParams._identityCorrelation,
        """Identity correlation for binding user identity to the process instance using HMAC-SHA256 signatures.
          |This prevents replay attacks and tampering by cryptographically binding the user identity to a specific process instance.
          |The correlation is automatically signed with the process instance ID when starting a process.
          |Completing a user task or sending a message does not change it - see `_identityCorrelationOfActor`.
          |Configure the signing key via environment variable `ORCHESCALA_IDENTITY_SIGNING_KEY` or in `EngineConfig`.""".stripMargin,
        """val identity = IdentityCorrelation(
          |  username = "alice@example.com",
          |  email = Some("alice@example.com"),
          |  impersonateProcessValue = Some("department-123")
          |)
          |process(..) // or serviceTask(..)/customTask(..)
          |  .withIdentityCorrelation(identity)""".stripMargin,
        """"_identityCorrelation": {
          |  "username": "alice@example.com",
          |  "email": "alice@example.com",
          |  "impersonateProcessValue": "department-123",
          |  "issuedAt": 1706371200000,
          |  "processInstanceId": "12345",
          |  "signature": "abc123..."
          |},"""
      ) +
      createGeneralVariable(
        InputParams._identityCorrelationOfActor,
        """Set by the engine only: the signed identity of the person who completed a user task or sent a message
          |(only with a `processInstanceId` - the signature needs the process instance).
          |`_identityCorrelation` stays as set at the start - the BPMN decides whether the process takes over the actor's identity.
          |The signature is valid for `_identityCorrelation` as well, so a worker can verify it after the copy.""".stripMargin,
        """// in the BPMN, e.g. output mappings of an empty intermediate event right after the user task:
          |//   _identityCorrelationBefore = _identityCorrelation
          |//   _identityCorrelation       = _identityCorrelationOfActor
          |// and to reset:
          |//   _identityCorrelation       = _identityCorrelationBefore""".stripMargin,
        """"_identityCorrelationOfActor": {
          |  "username": "bob@example.com",
          |  "issuedAt": 1706371200000,
          |  "processInstanceId": "12345",
          |  "signature": "def456..."
          |},"""
      ) +
      """</p>
        |</details>
        |<p/>
        """.stripMargin
  end createGeneralVariables

  def createGeneralVariable(
      key: InputParams,
      descr: String,
      scalaExample: String,
      jsonExample: String
  ) =
    if supportedVariables.contains(key) then
      s"""
         |**$key**:
         |
         |$descr
         |
         |- DSL:
         |```scala
         |$scalaExample
         |```
         |
         |- Json
         |```json
         |...
         |$jsonExample
         |...
         |```
         |
         |""".stripMargin
    else
      ""
  end createGeneralVariable

  protected def replaceJira(
      line: String,
      jiraUrls: Map[String, String]
  ): String =
    JiraLinks.link(line, jiraUrls)

  protected def packageConf =
    if packageConfPath.toIO.exists() then
      s"""# Package Configuration
         |**Check all dependency trees here: [$projectName](../../dependencies/$projectName.html)**
         |
         |<details>
         |<summary>${apiConfig.projectsConfig.projectConfPath}</summary>
         |<p>
         |
         |```
         |
         |${os.read(packageConfPath).trim}
         |
         |```
         |
         |</p>
         |</details>
         |""".stripMargin
    else ""

  protected def postmanInstructions =
      s"""<details>
         |<summary><b><i>Postman Instructions</i></b></summary>
         |<p>
         |You can directly import this OpenApi YAML to [Postman](https://www.postman.com/):
         |**[OpenApi.yml](OpenApi.yml)**
         |
         |Only thing you need to adjust is in the Collection.
         |- **Authorization**: `Bearer Token` with the `{{access_token}}` from the `GetToken` request.
         |- **Variables**: `tenantId`: `{{bank}}`
         |- **Scripts - Pre-Request**:
         |
         |```javascript
         |// Refresh the OAuth token if necessary
         |let tokenDate = new Date(2010, 1, 1);
         |const tokenTimestamp = pm.environment.get("OAuth_Timestamp");
         |if (tokenTimestamp) {
         |  tokenDate = Date.parse(tokenTimestamp);
         |}
         |let expiresInTime = pm.environment.get("ExpiresInTime");
         |if (!expiresInTime) {
         |  expiresInTime = 300000; // Set default expiration time to 5 minutes
         |}
         |if (new Date() - tokenDate >= expiresInTime) {
         |pm.sendRequest(
         |{
         |  url: `$${pm.environment.get(
         |      "tokenService"
         |    )}/auth/realms/$${pm.environment.get(
         |      "bank"
         |    )}/protocol/openid-connect/token`,
         |  method: "POST",
         |  header: {
         |    "Content-Type": "application/x-www-form-urlencoded",
         |  },
         |  body: {
         |    mode: "urlencoded",
         |    urlencoded: [
         |      { key: "grant_type", value: "password" },
         |      { key: "client_id", value: pm.environment.get("clientId")},
         |      { key: "client_secret", value: pm.environment.get("clientSecret")},
         |      { key: "username", value: pm.environment.get("username")},
         |      { key: "password", value: pm.environment.get("pwd") },
         |      { key: "scope", value: pm.environment.get("scope") },
         |    ],
         |  },
         |},
         |  (_, res) => {
         |    pm.environment.set("access_token", res.json().access_token);
         |    pm.environment.set("OAuth_Timestamp", new Date());
         |    // Set the ExpiresInTime variable to the time given in the response if it exists
         |    if (res.json().expires_in) {
         |      expiresInTime = res.json().expires_in * 1000;
         |    }
         |    pm.environment.set("ExpiresInTime", expiresInTime);
         |  });
         |}
         |  ```
         |
         |- **Scripts - Post-Response**:
         |
         |```javascript
         |  // Collection-level test script
         |  pm.test("Auto-set variables", function () {
         |    const response = pm.response.json();
         |
         |    // Set processInstanceId if present
         |    if (response.processInstanceId) {
         |        const id = response.processInstanceId;
         |        pm.collectionVariables.set("processInstanceId", id);
         |        console.log("Set processInstanceId: " + id);
         |    }
         |
         |    // Set taskId for array responses
         |    if (pm.response.headers.get("userTaskId")) {
         |        const id = pm.response.headers.get("userTaskId")
         |        pm.collectionVariables.set("userTaskInstanceId", id);
         |        console.log("userTaskInstanceId: " + id)
         |
         |    }
         |
         |});
         |  ```
         |
         |</p>
         |</details>
         |""".stripMargin

  /** The company's own gateway (e.g. Globex's portal gateway) - only if `ApiConfig.companyPostmanInstructions`
    * is set: the configured markdown plus a link to the PostmanOpenApi.yml (published next to
    * OpenApi.yml, see ProjectWebDAV). Same collapsible layout as the Postman Instructions, so
    * Redoc and orch-doc render it the same way.
    */
  protected def companyPostmanInstructions: String =
    apiConfig.companyPostmanInstructions
      .map: instructions =>
        s"""<details>
           |<summary><b><i>${docProjectConfig.companyName.capitalize} Postman Instructions</i></b></summary>
           |<p>
           |${instructions.trim}
           |
           |Import this OpenApi YAML to [Postman](https://www.postman.com/):
           |**[PostmanOpenApi.yml](PostmanOpenApi.yml)**
           |
           |</p>
           |</details>
           |""".stripMargin
      .getOrElse("")

  private val developmentSection =
    """(?s)<details>\s*<summary><b>Development</b></summary>.*?</details>""".r

  protected def createReadme(): String =
    val readme = basePath / "README.md"
    if readme.toIO.exists() then
      val content = os.read.lines(readme).tail.mkString("\n")
      // the internal dev-setup instructions (Artifactory credentials etc.) don't belong in
      // API documentation - strip that collapsible section, keep the rest of the README as is.
      developmentSection.replaceAllIn(content, "").trim
    else
      "There is no README.md in the Project."
  end createReadme

  protected def description: String =
    s"""
       |
       |$projectDescr
       |
       |Created at ${SimpleDateFormat().format(new Date())}
       |
       |**See the [Orchescala Documentation](https://pme123.github.io/orchescala/)**
       |
       |$postmanInstructions
       |
       |$companyPostmanInstructions
       |
       |$packageConf
       |
       |${createReadme()}
       |
       |${createChangeLog()}
       |
       |${createGeneralVariables()}
       |
       |> Created with:
       |> - [orchescala-api v${BuildInfo.version}](https://github.com/pme123/orchescala)
       |> - ${docProjectConfig.companyName}-orchescala-api $companyProjectVersion
       |> - ${docProjectConfig.companyName}-orchescala-helper
       |
       |""".stripMargin

  protected def postmanDescription: String =
    s"""
       |**This is for Postman - to have example requests. Be aware the Output is not provided!**
       |
       |$description
       |""".stripMargin

  private def writeOpenApi(
      path: os.Path,
      api: OpenAPI,
      docPath: os.Path,
      adjustOpenApi: String => String = identity
  ): Unit =
    if os.exists(path) then
      os.remove(path)
    val yaml = adjustOpenApi(api.toYaml)
    os.write(path, yaml)
    println(s"Created Open API $path")
    println(s"See Open API Html $docPath")
  end writeOpenApi

  private def writeCatalog(apiDoc: ApiDoc): Unit =
    val catalogPath = apiConfig.catalogPath
    if os.exists(catalogPath) then
      os.remove(catalogPath)
    val catalog     = toCatalog(apiDoc)
    os.write(catalogPath, catalog)
    println(s"Created Catalog $catalogPath")
  end writeCatalog

  private def toCatalog(apiDoc: ApiDoc): String =
    val optimizedApis = collectApisWithGroup(apiDoc)
    s"""### $title
       |${toCatalog(optimizedApis)}
       |""".stripMargin
  end toCatalog

  // takes exactly one api
  private def collectApisWithGroup(apiDoc: ApiDoc): List[(InOutApi[?, ?], String)] =
    apiDoc.apis.foldLeft(List.empty[(InOutApi[?, ?], String)]) {
      case (result, groupedApi: ProcessApi[?, ?, ?]) =>
        result ++ (groupedApi.apis :+ groupedApi).map(_ -> groupedApi.name)
      case (result, groupedApi: GroupedApi)          =>
        result ++ groupedApi.apis.map(_ -> groupedApi.name)
      case (result, _)                               =>
        result
    }.distinct

  // takes exactly one api
  private def collectApis(apiDoc: ApiDoc): List[InOutApi[?, ?]] =
    collectApisWithGroup(apiDoc)
      .map:
        _._1

  private def toCatalog(
      apis: List[(InOutApi[?, ?], String)]
  ): String =
    apis
      .map:
        case api -> anchor =>
          s"- ${createLink(api.endpointName(InOutDocu.BOTH), Some(anchor))}"
      .sorted
      .mkString("\n")
  end toCatalog

  private def listOfStringsOrCommaSeparated(example: String) =
    s"""It is also possible to use a _comma separated_ String,
       |like `"$example"`""".stripMargin

  private lazy val packageConfPath = apiConfig.basePath / apiConfig.projectsConfig.projectConfPath
  private lazy val docProjectConfig  = DocProjectConfig(apiProjectConfig)

end ApiCreator
