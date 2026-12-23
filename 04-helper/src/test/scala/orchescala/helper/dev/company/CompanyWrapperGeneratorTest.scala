package orchescala.helper.dev.company

import munit.FunSuite
import orchescala.engine.domain.EngineType
import orchescala.engine.domain.EngineType.*
import orchescala.helper.util.{DevConfig, SbtConfig}

/** The company wrappers for each combination of engines - `sbt companyCheck` compiles only
  * `C7 C8 Op`, the branching on the engines is checked here.
  */
class CompanyWrapperGeneratorTest extends FunSuite:

  // the engines -> the engine context of CompanyWorkerApp
  private val combinations = Seq(
    Seq(C7)         -> "CompanyEngineContext",
    Seq(C8)         -> "CompanyEngineC8Context",
    Seq(Op)         -> "CompanyEngineOpContext",
    Seq(C7, C8)     -> "CompanyEngineContext",
    Seq(C7, Op)     -> "CompanyEngineContext",
    Seq(C8, Op)     -> "CompanyEngineC8Context",
    Seq(Op, C8)     -> "CompanyEngineOpContext",
    Seq(C7, C8, Op) -> "CompanyEngineContext",
    Seq(Op, C7)     -> "CompanyEngineContext"
  )

  /** A company project in a temporary directory - removed afterwards. */
  private def inCompany(body: DevConfig ?=> os.Path => Unit): Unit =
    val dir = os.temp.dir(prefix = "company-wrapper-")
    try
      os.dynamicPwd.withValue(dir):
        given DevConfig = DevConfig.configForCompany("democompany-orchescala")
        body(dir / "democompany-orchescala")
    finally os.remove.all(dir)

  private def generated(engines: Seq[EngineType])(check: Generated => Unit): Unit =
    inCompany: projectDir =>
      CompanyWrapperGenerator().generate(engines)
      CompanySbtGenerator(engines).generate
      check(Generated(projectDir))

  private case class Generated(projectDir: os.Path):
    private val base                             = os.RelPath("src/main/scala/democompany/orchescala")
    def path(module: String, file: String)       = projectDir / module / base / module.drop(3) / file
    def exists(module: String, file: String)     = os.exists(path(module, file))
    def read(module: String, file: String)       = os.read(path(module, file))
    def worker: String                           = read("03-worker", "CompanyWorker.scala")
    def workerApp: String                        = read("03-worker", "CompanyWorkerApp.scala")
    def simulation: String                       = read("03-simulation", "CompanySimulation.scala")
    def gateway: String                          = read("04-gateway", "GatewayServerApp.scala")
    def sbtSettings: String                      = os.read(projectDir / "project" / "Settings.scala")
  end Generated

  Seq(Seq.empty[EngineType], Seq(Gateway)).foreach: engines =>
    test(s"no company engine (${engines.mkString(" ")}): fails with a clear message"):
      val error = intercept[IllegalArgumentException](generated(engines)(_ => ()))
      assert(error.getMessage.contains("at least one of C7, C8 or Op"), error.getMessage)

  test("a company adding Op later: the worker-op dependency comes with the re-generated Settings"):
    inCompany: projectDir =>
      val settings    = projectDir / "project" / "Settings.scala"
      val workerOpDep = """"io.github.pme123" %% "orchescala-worker-op" % orchescalaV"""
      CompanySbtGenerator(Seq(C7, C8)).generate
      assert(!os.read(settings).contains(workerOpDep))
      CompanySbtGenerator(Seq(C7, C8, Op)).generate
      assert(os.read(settings).contains(workerOpDep))

  test("the company build publishes `<company>-orchescala-<module>_3` - what the release check looks for"):
    inCompany: projectDir =>
      CompanySbtGenerator(Seq(C7)).generate
      val projectDef = os.read(projectDir / "project" / "ProjectDef.scala")
      val settings   = os.read(projectDir / "project" / "Settings.scala")
      assert(projectDef.contains("""val org = "democompany""""), projectDef)
      assert(projectDef.contains("""val name = "democompany-orchescala""""), projectDef)
      assert(settings.contains("""name := s"$projectName-$m""""), settings)
      assertEquals(orchescala.helper.dev.publish.RepoCheck.artifactSuffix(settings), "_3")
      // the poms the check looks for, derived from the generated build: ProjectDef.org/name and
      // the modules of build.sbt (`generalSettings(Some("<module>"))`)
      import orchescala.helper.dev.publish.RepoCheck
      val Org     = """val org = "([^"]+)"""".r
      val Name    = """val name = "([^"]+)"""".r
      val Modules = """generalSettings\(Some\("([^"]+)"\)\)""".r
      val org     = Org.findFirstMatchIn(projectDef).get.group(1)
      val name    = Name.findFirstMatchIn(projectDef).get.group(1)
      val modules = Modules.findAllMatchIn(os.read(projectDir / "build.sbt")).map(_.group(1)).toSeq
      val repo    = orchescala.engine.config.RepoConfig.Gitlab("release", "https://repo")
      val names = RepoCheck.BuildNames.from(projectDir)
      assertEquals(names, RepoCheck.BuildNames(org, name, modules, "_3"))
      assertEquals( // the same poms - build.sbt and the ModuleType order differ
        RepoCheck.releaseUrls("1.2.3", names, repo).sorted,
        RepoCheck.releaseArtifactUrls("https://repo", org, modules.map(m => s"$name-${m}_3"), "1.2.3").sorted
      )

  test("the company build has the docs jar - a module of its own, not in root, not one the release check looks for"):
    inCompany: projectDir =>
      CompanySbtGenerator(Seq(C7)).generate
      val buildSbt = os.read(projectDir / "build.sbt")
      val settings = os.read(projectDir / "project" / "Settings.scala")
      assert(orchescala.helper.dev.company.docs.DocsJar.inBuild(buildSbt), buildSbt)
      assert(buildSbt.contains("""name := s"$projectName-docs""""), buildSbt)
      // `sbt publish` of the company release leaves it alone: its version is its own
      val aggregated = buildSbt.substring(buildSbt.indexOf(".aggregate("), buildSbt.indexOf("lazy val domain"))
      assert(!aggregated.contains("docs"), aggregated)
      // its `crossPaths := false` must not be read as the one of the modules
      assertEquals(orchescala.helper.dev.publish.RepoCheck.artifactSuffix(settings), "_3")
      assert(!orchescala.helper.dev.publish.RepoCheck.BuildNames.modules(buildSbt).contains("docs"))

  // Scala 3.10 stops recursive operations after a fuel of 550 - like the project builds, the
  // company build gets more for the derivation of large classes
  test("the company build gets more fuel for the derivation of large classes"):
    inCompany: projectDir =>
      CompanySbtGenerator(Seq(C7)).generate
      val settings = os.read(projectDir / "project" / "Settings.scala")
      assert(settings.contains("\"-Xmax-fuel:2000\""), settings)

  test("the company's dev config takes orchescala's sbt version - not the one the company build runs with"):
    generated(Seq(C7, C8)): g =>
      val devConfig = g.read("04-helper", "CompanyDevConfig.scala")
      assert(devConfig.contains("CompanyVersionConfig("), devConfig)
      assert(!devConfig.contains("sbtVersion = BuildInfo.sbtVersion"), devConfig)

  test("the gateway is no docker image without the company's settings - no build options either"):
    inCompany: projectDir =>
      CompanySbtGenerator(Seq(C7)).generate
      val settings = os.read(projectDir / "project" / "Settings.scala")
      val buildSbt = os.read(projectDir / "build.sbt")
      assert(settings.contains("lazy val dockerSettings = preventPublication"), settings)
      assert(!settings.contains("dockerBuildSettings"), settings)
      assert(!buildSbt.contains("dockerBuildSettings"), buildSbt)
      assert(buildSbt.contains(".enablePlugins(JavaAppPackaging)"), buildSbt)

  test("the gateway docker image is built with the build options - registry and base image of ProjectDef"):
    val dir = os.temp.dir(prefix = "company-wrapper-")
    try
      os.dynamicPwd.withValue(dir):
        given DevConfig = DevConfig.configForCompany("democompany-orchescala")
          .withSbtConfig(
            SbtConfig(
              dockerRepository = "registry.example.com",
              dockerGatewaySettings = Some(Seq("dockerExposedPorts := Seq(8888)"))
            )
          )
        CompanySbtGenerator(Seq(C7)).generate
        val projectDir = dir / "democompany-orchescala"
        val settings   = os.read(projectDir / "project" / "Settings.scala")
        val buildSbt   = os.read(projectDir / "build.sbt")
        assert(
          settings.contains("""dockerBuildOptions ++= Seq("--platform", "linux/amd64")"""),
          settings
        )
        // the company build reads ProjectDef - not the values of the config
        assert(
          settings.contains(
            s"""lazy val dockerSettings = Seq(
              |    dockerRepository := (if (ProjectDef.dockerRepository.isEmpty) dockerRepository.value else Some(ProjectDef.dockerRepository)),
              |    dockerBaseImage := (if (ProjectDef.dockerBaseImage.isEmpty) "${SbtConfig.defaultBaseImage}" else ProjectDef.dockerBaseImage),
              |    ${SbtConfig.companyGatewayImageSettings.mkString(",\n    ")},
              |    dockerExposedPorts := Seq(8888)
              |  )""".stripMargin
          ),
          settings
        )
        assert(!settings.contains("registry.example.com"), settings)
        assert(buildSbt.contains("dockerSettings,\n    dockerBuildSettings,"), buildSbt)
        assert(buildSbt.contains(".enablePlugins(DockerPlugin, JavaAppPackaging)"), buildSbt)
    finally os.remove.all(dir)

  test("ProjectDef: the registry, base image and repos in one place - also in BuildInfo"):
    inCompany: projectDir =>
      CompanySbtGenerator(Seq(C7)).generate
      val projectDef = os.read(projectDir / "project" / "ProjectDef.scala")
      Seq(
        """val dockerRepository = """"",
        """val dockerBaseImage = "" // "docker.mycompany.com/openjdk-21-runtime:1.0.0"""",
        """val artifactoryUrl = "" // "https://artifactory.mycompany.com/artifactory"""",
        """val releaseRepoName = """"",
        """val dependencyRepoName = """""
      ).foreach: constant =>
        assert(projectDef.contains(constant), s"$constant\n$projectDef")
      Seq("dockerRepository", "dockerBaseImage", "artifactoryUrl", "releaseRepoName", "dependencyRepoName")
        .foreach: key =>
          assert(projectDef.contains(s"""BuildInfoKey("$key", $key)"""), s"$key\n$projectDef")
      assert(!projectDef.contains("defaultReleaseRepo"), projectDef)
      // one value: the host of the credentials comes from the url
      assert(!projectDef.contains("artifactoryHost"), projectDef)

  test("Settings: the repos of ProjectDef - only the credentials are env variables"):
    inCompany: projectDir =>
      CompanySbtGenerator(Seq(C7)).generate
      val settings = os.read(projectDir / "project" / "Settings.scala")
      assert(settings.contains("resolvers ++= releaseRepo.toSeq"), settings)
      assert(settings.contains("publishTo                    := releaseRepo,"), settings)
      assert(settings.contains("credentials ++= repoCredentials,"), settings)
      assert(
        settings.contains("""artifactoryRealm at s"$artifactoryUrl/$releaseRepoName""""),
        settings
      )
      assert(settings.contains("Credentials(artifactoryRealm, artifactoryHost, user, pwd)"), settings)
      // the host as the helper reads it (RepoConfig.hostOf) - also one java.net.URI does not read
      assert(settings.contains("Option(uri.getHost).orElse(Option(uri.getRawAuthority)"), settings)
      assert(settings.contains(s".replaceAll(${orchescala.engine.config.SbtCode.literal(orchescala.engine.config.SbtCode.authorityToHost)}"), settings)
      // read as the helper reads them - no spaces around, no slashes at the end of the url
      assert(settings.contains("""ProjectDef.artifactoryUrl.trim.replaceAll("/+$", "")"""), settings)
      // the rule of the helper itself, not a copy (SbtCode.trimUrl)
      assertEquals(orchescala.engine.config.SbtCode.trailingSlashes, "/+$")
      assert(settings.contains("ProjectDef.releaseRepoName.trim"), settings)
      assert(settings.contains("ProjectDef.artifactoryUrl has no host"), settings)
      assert(settings.contains("""sys.env.get("DEMOCOMPANY_MVN_REPOSITORY_USERNAME")"""), settings)
      val envReads = """sys\.env\.get\("([^"]+)"\)""".r.findAllMatchIn(settings).map(_.group(1)).toSet
      assertEquals(envReads, Set("DEMOCOMPANY_MVN_REPOSITORY_USERNAME", "DEMOCOMPANY_MVN_REPOSITORY_PASSWORD"))
      assert(!settings.contains("sys.env.getOrElse"), settings)

  test("the company's dev config: registry, base image and repos from BuildInfo"):
    generated(Seq(C7, C8)): g =>
      val devConfig = g.read("04-helper", "CompanyDevConfig.scala")
      Seq(
        "sbtConfig = companySbtConfig",
        "ReposConfig.artifactory(",
        "BuildInfo.artifactoryUrl,",
        "BuildInfo.releaseRepoName,",
        "BuildInfo.dependencyRepoName",
        "dockerRepository = BuildInfo.dockerRepository,",
        "dockerBaseImage = BuildInfo.dockerBaseImage"
      ).foreach: code =>
        assert(devConfig.contains(code), s"$code\n$devConfig")
      assert(!devConfig.contains("sys.env"), devConfig)

  test("a company adding Op later: the existing CompanyWorker misses Op"):
    inCompany: _ =>
      val generator = CompanyWrapperGenerator()
      generator.generate(Seq(C7, C8))
      assertEquals(generator.missingInCompanyWorker(Seq(C7, C8)), Seq.empty)
      generator.generate(Seq(C7, C8, Op))
      assertEquals(generator.missingInCompanyWorker(Seq(C7, C8, Op)), Seq(Op))

  combinations.foreach: (engines, engineContext) =>
    val name  = engines.mkString(" ")
    val hasC7 = engines.contains(C7)
    val hasC8 = engines.contains(C8)
    val hasOp = engines.contains(Op)

    test(s"$name: the engine specific files"):
      generated(engines): g =>
        Seq(
          "02-engine"     -> "CompanyEngineC7Config.scala",
          "02-engine"     -> "CompanyEngineC7App.scala",
          "03-simulation" -> "CompanyC7Simulation.scala",
          "03-worker"     -> "CompanyEngineContext.scala",
          "03-worker"     -> "CompanyC7Client.scala"
        ).foreach((m, f) => assertEquals(g.exists(m, f), hasC7, f))
        Seq(
          "02-engine"     -> "CompanyEngineC8Config.scala",
          "02-engine"     -> "CompanyEngineC8App.scala",
          "03-simulation" -> "CompanyC8Simulation.scala",
          "03-worker"     -> "CompanyEngineC8Context.scala",
          "03-worker"     -> "CompanyC8Client.scala"
        ).foreach((m, f) => assertEquals(g.exists(m, f), hasC8, f))
        Seq(
          "02-engine"     -> "CompanyEngineOpConfig.scala",
          "02-engine"     -> "CompanyEngineOpApp.scala",
          "03-simulation" -> "CompanyOpSimulation.scala",
          "03-worker"     -> "CompanyEngineOpContext.scala",
          "03-worker"     -> "CompanyOpClient.scala"
        ).foreach((m, f) => assertEquals(g.exists(m, f), hasOp, f))
        if hasOp then
          assert(
            g.read("03-simulation", "CompanyOpSimulation.scala")
              .contains("directly against Operaton")
          )

    test(s"$name: CompanyWorker"):
      generated(engines): g =>
        val worker = g.worker
        // always in the order C7, C8, Op - whatever the order of the engines
        val mixins = Seq(C7, C8, Op).filter(engines.contains)
        assert(
          worker.contains(s"extends ${mixins.map(e => s"${e}Worker[In, Out]").mkString(", ")}:"),
          worker
        )
        assertEquals(worker.contains("import orchescala.worker.op.{OpContext, OpWorker}"), hasOp)
        assertEquals(
          worker.contains(
            "protected def operatonContext: OpContext = CompanyEngineOpContext(CompanyRestApiClient())"
          ),
          hasOp
        )
        assertEquals(worker.contains("protected def c7Context: C7Context"), hasC7)
        assertEquals(worker.contains("protected def c8Context: C8Context"), hasC8)
        // C7Worker and OpWorker both implement the logger
        assertEquals(
          worker.contains("override def logger: OrchescalaLogger = super[C7Worker].logger"),
          hasC7 && hasOp
        )

    test(s"$name: CompanyWorkerApp"):
      generated(engines): g =>
        val app = g.workerApp
        assert(app.contains(s"lazy val engineContext: EngineContext = $engineContext("), app)
        val registries = engines.map(e => s"${e}WorkerRegistry(Company${e}Client)").mkString(", ")
        assert(app.contains(s"Seq($registries)"), app)

    test(s"$name: CompanySimulation and GatewayServerApp"):
      generated(engines): g =>
        val simulation = g.simulation
        assertEquals(simulation.contains("EngineType.C7 -> CompanyEngineC7Config.c7CockpitUrl"), hasC7)
        assertEquals(simulation.contains("EngineType.C8 -> CompanyEngineC8Config.c8OperateUrl"), hasC8)
        assertEquals(simulation.contains("EngineType.Op -> CompanyEngineOpConfig.opCockpitUrl"), hasOp)
        val gateway = g.gateway
        assertEquals(gateway.contains("lazy val c7Client = C7DefaultBearerTokenClient(c7RestUrl)"), hasC7)
        assertEquals(
          gateway.contains("lazy val c8Client = C8DefaultBearerTokenClient(c8GrpcUrl, c8RestUrl)"),
          hasC8
        )
        assertEquals(gateway.contains("lazy val opClient = OpDefaultBearerTokenClient(opRestUrl)"), hasOp)
        assert(
          gateway.contains(
            s"given Seq[ProcessEngine] = Seq(${engines.map(e => s"${e.toString.toLowerCase}Engine").mkString(", ")})"
          ),
          gateway
        )

    test(s"$name: worker dependencies of the company build"):
      generated(engines): g =>
        val settings = g.sbtSettings
        // Camunda 7 and 8 are always there (as before the engines were passed)
        assert(settings.contains(""""io.github.pme123" %% "orchescala-worker-c7" % orchescalaV"""))
        assert(settings.contains(""""io.github.pme123" %% "orchescala-worker-c8" % orchescalaV"""))
        assertEquals(
          settings.contains(""""io.github.pme123" %% "orchescala-worker-op" % orchescalaV"""),
          hasOp
        )

end CompanyWrapperGeneratorTest
