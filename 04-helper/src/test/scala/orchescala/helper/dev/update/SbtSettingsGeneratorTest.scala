package orchescala.helper.dev.update

import munit.FunSuite
import orchescala.api.{ApiProjectConfig, ModuleType, VersionConfig}
import orchescala.helper.util.{DevConfig, SbtConfig}

/** The generated sbt build of a project (`project/Settings.scala`, `build.sbt`) - the compiler
  * never sees it, it is written as strings.
  */
class SbtSettingsGeneratorTest extends FunSuite:

  private def inProject(sbtConfig: SbtConfig)(body: DevConfig ?=> os.Path => Unit): Unit =
    val dir = os.temp.dir(prefix = "project-sbt-")
    try
      os.dynamicPwd.withValue(dir):
        given DevConfig = DevConfig(
          ApiProjectConfig(
            "democompany-customer",
            VersionConfig("0.1.0-SNAPSHOT"),
            Seq.empty,
            Seq.empty,
            Seq.empty,
            ModuleType.projectModules
          )
        ).withSbtConfig(sbtConfig)
        body(dir / "democompany-customer")
    finally os.remove.all(dir)

  test("Settings.scala: dockerBuildSettings next to the company's dockerSettings"):
    inProject(SbtConfig(dockerSettings = Seq("dockerExposedPorts := Seq(8080)"))): projectDir =>
      SbtSettingsGenerator(isGateway = false).generate
      val settings = os.read(projectDir / "project" / "Settings.scala")
      assert(settings.contains("import sbt.*"), settings)
      assert(settings.contains("import com.typesafe.sbt.packager.Keys.*"), settings)
      assert(
        settings.contains("""dockerBuildOptions ++= Seq("--platform", "linux/amd64")"""),
        settings
      )
      assert(
        settings.contains(
          s"""lazy val dockerSettings = Seq(
            |    dockerBaseImage := "${SbtConfig.defaultBaseImage}",
            |    dockerEntrypoint := "/opt/sbin/entrypoint.sh" +: dockerEntrypoint.value,
            |    dockerExposedPorts := Seq(8080)
            |  )""".stripMargin
        ),
        settings
      )

  test("Settings.scala: without docker settings and without build options"):
    inProject(SbtConfig(dockerBuildOptions = Seq.empty)): projectDir =>
      SbtSettingsGenerator(isGateway = false).generate
      val settings = os.read(projectDir / "project" / "Settings.scala")
      assert(settings.contains("lazy val dockerBuildSettings: Seq[Setting[?]] = Seq()"), settings)
      // not the default of sbt-native-packager (`openjdk:8`) - it is no longer on Docker Hub
      assert(
        settings.contains(
          s"""lazy val dockerSettings = Seq(
            |    dockerBaseImage := "${SbtConfig.defaultBaseImage}",
            |    dockerEntrypoint := "/opt/sbin/entrypoint.sh" +: dockerEntrypoint.value
            |  )""".stripMargin
        ),
        settings
      )

  test("Settings.scala: the registry and base image of the company - its values written into the build"):
    val sbtConfig = SbtConfig(
      dockerRepository = "registry.example.com",
      dockerBaseImage = "registry.example.com/jre:21",
      dockerSettings = Seq("""dockerEntrypoint := Seq("/opt/sbin/entrypoint.sh")"""),
      dockerGatewaySettings = Some(Seq("dockerExposedPorts := Seq(8888)"))
    )
    inProject(sbtConfig): projectDir =>
      SbtSettingsGenerator(isGateway = false).generate
      val settings = os.read(projectDir / "project" / "Settings.scala")
      assert(
        settings.contains(
          """lazy val dockerSettings = Seq(
            |    dockerRepository := Some("registry.example.com"),
            |    dockerBaseImage := "registry.example.com/jre:21",
            |    dockerEntrypoint := Seq("/opt/sbin/entrypoint.sh")
            |  )""".stripMargin
        ),
        settings
      )
      assert(!settings.contains("sys.env.get(\"DEMOCOMPANY_DOCKER"), settings)
      SbtSettingsGenerator(isGateway = true).generate
      val gateway = os.read(projectDir / "project" / "Settings.scala")
      assert(
        gateway.contains(
          """lazy val dockerSettings = Seq(
            |    dockerRepository := Some("registry.example.com"),
            |    dockerBaseImage := "registry.example.com/jre:21",
            |    dockerExposedPorts := Seq(8888)
            |  )""".stripMargin
        ),
        gateway
      )

  test("the docker default: the base image of orchescala, with a released version"):
    assert(
      SbtConfig.defaultBaseImage.matches("""ghcr\.io/pme123/orchescala-base-image:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}"""),
      SbtConfig.defaultBaseImage
    )
    assertEquals(SbtConfig().baseImage, SbtConfig.defaultBaseImage)
    // as a company passes an empty ProjectDef.dockerBaseImage
    assertEquals(SbtConfig(dockerBaseImage = "").baseImage, SbtConfig.defaultBaseImage)
    assertEquals(SbtConfig(dockerBaseImage = "registry.example.com/jre:21").baseImage, "registry.example.com/jre:21")

  test("Settings.scala: the base image of orchescala from a mirror, for a gateway"):
    val sbtConfig = SbtConfig(
      // a mirror of ghcr.io
      dockerBaseImage = "registry.example.com/ghcr/pme123/orchescala-base-image:9.9.9",
      dockerGatewaySettings = Some(Seq("dockerExposedPorts := Seq(8888)"))
    )
    inProject(sbtConfig): projectDir =>
      SbtSettingsGenerator(isGateway = true).generate
      val settings = os.read(projectDir / "project" / "Settings.scala")
      assertParses(settings, "project/Settings.scala")
      assert(
        settings.contains(
          """lazy val dockerSettings = Seq(
            |    dockerBaseImage := "registry.example.com/ghcr/pme123/orchescala-base-image:9.9.9",
            |    dockerEntrypoint := "/opt/sbin/entrypoint.sh" +: dockerEntrypoint.value,
            |    dockerEnvVars ++= Map("WORKER_APP_PORT" -> "8888"),
            |    dockerExposedPorts := Seq(8888)
            |  )""".stripMargin
        ),
        settings
      )

  test("the base image of orchescala is recognised in each registry - no other image"):
    Seq(
      SbtConfig.defaultBaseImage,
      "registry.example.com/ghcr/pme123/orchescala-base-image:1.0.0",
      "ghcr.io/pme123/orchescala-base-image@sha256:abc",
      "ghcr.io/pme123/orchescala-base-image"
    ).foreach(image => assert(SbtConfig.isOrchescalaImage(image), image))
    Seq("eclipse-temurin:21-jre", "ghcr.io/x/orchescala-base-image-old:1.0.0", "ghcr.io/x/my-orchescala-base-image:1")
      .foreach(image => assert(!SbtConfig.isOrchescalaImage(image), image))

  test("Settings.scala: an own entrypoint of the company comes after the default - so it wins"):
    val own = """dockerEntrypoint := Seq("/my/entrypoint.sh")"""
    inProject(SbtConfig(dockerSettings = Seq(own))): projectDir =>
      SbtSettingsGenerator(isGateway = false).generate
      val settings = os.read(projectDir / "project" / "Settings.scala")
      val default  = settings.indexOf("""dockerEntrypoint := "/opt/sbin/entrypoint.sh" +:""")
      assert(default >= 0 && settings.indexOf(own) > default, settings)

  test("Settings.scala: the repos of the company - their urls and host written into the build"):
    val repos = orchescala.engine.config.ReposConfig.artifactory(
      "democompany",
      "https://bin.example.com/artifactory",
      "releases",
      "virtual"
    )
    inProject(SbtConfig(reposConfig = repos)): projectDir =>
      SbtSettingsGenerator(isGateway = false).generate
      val settings = os.read(projectDir / "project" / "Settings.scala")
      assert(settings.contains("credentials ++= Seq(democompanyCredentials)"), settings)
      assert(settings.contains("resolvers ++= Seq(releaseRepo, mavenRepo)"), settings)
      assert(
        settings.contains("""lazy val releaseRepoStr = "https://bin.example.com/artifactory/releases""""),
        settings
      )
      assert(
        settings.contains("""lazy val mavenRepoStr = "https://bin.example.com/artifactory/virtual""""),
        settings
      )
      assert(
        settings.contains("""Credentials("Artifactory Realm", "bin.example.com", user, pwd)"""),
        settings
      )
      // only the credentials are env variables
      assert(settings.contains("""sys.env.get("DEMOCOMPANY_MVN_REPOSITORY_USERNAME")"""), settings)
      assert(!settings.contains("_MVN_RELEASE_REPOSITORY") && !settings.contains("_MVN_DEPENDENCY_REPOSITORY"), settings)

  test("build.sbt: the worker gets both settings - the build options after the company's"):
    inProject(SbtConfig()): projectDir =>
      SbtGenerator().generate
      val buildSbt = os.read(projectDir / "build.sbt")
      assert(buildSbt.contains("dockerSettings,\n    dockerBuildSettings,"), buildSbt)
      assert(buildSbt.contains("enablePlugins(DockerPlugin, JavaAppPackaging)"), buildSbt)

  /** The release check builds the pom URLs from the company name and `<project>-<module>` without
    * a suffix - what the generated build publishes: `organization := ProjectDef.org`, the name,
    * `crossPaths := false`.
    */
  test("the generated build publishes what the release check looks for"):
    inProject(SbtConfig()): projectDir =>
      SbtGenerator().generate
      SbtSettingsGenerator(isGateway = false).generate
      val projectDef = os.read(projectDir / "project" / "ProjectDef.scala")
      val settings   = os.read(projectDir / "project" / "Settings.scala")
      assert(projectDef.contains("""val org = "democompany""""), projectDef)
      assert(projectDef.contains("""val name = "democompany-customer""""), projectDef)
      assert(settings.contains("organization := ProjectDef.org"), settings)
      // the check uses the first repo of the config - the one the generated build publishes to
      val first = summon[DevConfig].sbtConfig.reposConfig.repos.head.name
      assert(settings.contains(s"publishTo := Some(${first}Repo)"), settings)
      assert(settings.contains("""name := s"${ProjectDef.name}${module.map(p => s"-$p").getOrElse("")}""""), settings)
      assertEquals(orchescala.helper.dev.publish.RepoCheck.artifactSuffix(settings), "")
      // the poms the check looks for, derived from the generated build: ProjectDef.org/name and
      // the modules of build.sbt (`projectSettings(Some("<module>"))`)
      import orchescala.helper.dev.publish.RepoCheck
      val Org     = """val org = "([^"]+)"""".r
      val Name    = """val name = "([^"]+)"""".r
      val Modules = """projectSettings\(Some\("([^"]+)"\)\)""".r
      val org     = Org.findFirstMatchIn(projectDef).get.group(1)
      val name    = Name.findFirstMatchIn(projectDef).get.group(1)
      val modules = Modules.findAllMatchIn(os.read(projectDir / "build.sbt")).map(_.group(1)).toSeq
      val repo    = orchescala.engine.config.RepoConfig.Gitlab("release", "https://repo")
      // the names read from the generated project/ files are the ones the check uses
      val names = RepoCheck.BuildNames.from(projectDir)
      assertEquals(names, RepoCheck.BuildNames(org, name, modules, ""))
      assertEquals(
        RepoCheck.releaseUrls("1.2.3", names, repo).sorted,
        RepoCheck.releaseArtifactUrls("https://repo", org, modules.map(m => s"$name-$m"), "1.2.3").sorted
      )

  /** Parses the generated sbt code as sbt 2 does (Scala 3, top-level terms in build.sbt) - a syntax error in a
    * template shows up here, not only in the build of a project.
    *
    * The semantics are not checked here (the sbt API is not on the test classpath): CI loads a
    * generated project build with sbt and checks its resolvers, credentials, publishTo, registry
    * and base image (ProjectBuildCheckGenerator, .github/company-build-check.sh). Whether the
    * repos really load (`worker/update` with the credentials) needs a company's Artifactory.
    */
  // sbt 2 compiles the build definition with Scala 3 - scalameta has no sbt 2 dialect
  private lazy val sbt2Dialect = scala.meta.dialects.Scala3.withAllowToplevelTerms(true)

  private def assertParses(code: String, file: String): Unit =
    import scala.meta.*
    sbt2Dialect(code).parse[Source] match
      case Parsed.Success(_)   => ()
      case error: Parsed.Error => fail(s"$file does not parse: $error\n$code")

  test("the parse check finds a syntax error"):
    import scala.meta.*
    assert(sbt2Dialect("object Settings { lazy val x = { }").parse[Source].isInstanceOf[Parsed.Error])

  test("the parse check reads Scala 3 - the `Setting[?]` wildcard"):
    import scala.meta.*
    assert(sbt2Dialect("object Settings { val x: Seq[Setting[?]] = Seq() }").parse[Source].isInstanceOf[Parsed.Success[?]])

  test("the generated build parses - the repos and the docker settings of the company"):
    import orchescala.engine.config.{RepoConfig, RepoCredentials, ReposConfig}
    val company = ReposConfig.artifactory(
      "democompany",
      "https://bin.example.com/artifactory",
      "releases",
      "virtual"
    )
    // and a GitLab repo with its token - the other templates
    val repos   = company.copy(
      credentials = company.credentials :+ RepoCredentials.PrivateToken("gitlab", "gitlab.example.com", "GITLAB_TOKEN"),
      repos = company.repos :+ RepoConfig.Gitlab("gitlab", "https://gitlab.example.com/api/v4/projects/1/packages/maven")
    )
    val sbtConfig = SbtConfig(
      reposConfig = repos,
      dockerRepository = "registry.example.com",
      dockerBaseImage = "registry.example.com/jre:21",
      dockerSettings = Seq(
        """dockerEntrypoint := Seq(
          |      "/opt/sbin/entrypoint.sh",
          |      s"${(Docker / defaultLinuxInstallLocation).value}/bin/${ProjectDef.name}-worker"
          |    )""".stripMargin
      ),
      dockerGatewaySettings = Some(Seq("dockerExposedPorts := Seq(8888)"))
    )
    inProject(sbtConfig): projectDir =>
      SbtGenerator().generate
      SbtSettingsGenerator(isGateway = false).generate
      assertParses(os.read(projectDir / "project" / "Settings.scala"), "project/Settings.scala")
      assertParses(os.read(projectDir / "build.sbt"), "build.sbt")
      SbtSettingsGenerator(isGateway = true).generate
      assertParses(os.read(projectDir / "project" / "Settings.scala"), "project/Settings.scala (gateway)")

  test("a quote or backslash in the base image and registry: the generated value is exactly theirs"):
    // the project path writes them with SbtCode.literal - the company build reads them as plain
    // Scala strings of its ProjectDef (loaded by .github/company-build-check.sh)
    val baseImage  = "registry.example.com/jre:21\"x\\y"
    val repository = "registry.example.com/a\"b"
    inProject(SbtConfig(dockerRepository = repository, dockerBaseImage = baseImage)): projectDir =>
      SbtSettingsGenerator(isGateway = false).generate
      val code = os.read(projectDir / "project" / "Settings.scala")
      assertParses(code, "project/Settings.scala")
      import scala.meta.*
      val values = sbt2Dialect(code).parse[Source].get.collect:
        case Term.ApplyInfix.After_4_6_0(Term.Name(key), Term.Name(":="), _, Term.ArgClause(List(arg), _)) =>
          key -> arg
      .collect:
        case (key, Lit.String(value))                                                       => key -> value
        case (key, Term.Apply.After_4_6_0(Term.Name("Some"), Term.ArgClause(List(Lit.String(value)), _))) => key -> value
      .toMap
      assertEquals(values.get("dockerBaseImage"), Some(baseImage), code)
      assertEquals(values.get("dockerRepository"), Some(repository), code)

  test("the generated build parses - the defaults"):
    inProject(SbtConfig()): projectDir =>
      SbtGenerator().generate
      SbtSettingsGenerator(isGateway = false).generate
      assertParses(os.read(projectDir / "project" / "Settings.scala"), "project/Settings.scala")
      assertParses(os.read(projectDir / "build.sbt"), "build.sbt")

  // Scala 3.10 stops recursive operations after a fuel of 550 - not enough for the derivation of
  // a class with a few hundred fields (e.g. a client with all its attributes)
  test("Settings.scala: more fuel for the derivation of large classes"):
    inProject(SbtConfig()): projectDir =>
      SbtSettingsGenerator(isGateway = false).generate
      val settings = os.read(projectDir / "project" / "Settings.scala")
      assert(settings.contains("\"-Xmax-fuel:2000\""), settings)

  // javaOptions without `fork` are ignored - sbt 2 warns once per module. Only the simulations
  // fork (their HTTP clients outlive the class loader of sbt's JVM), so the options are theirs.
  test("Settings.scala: only the simulations fork - with their javaOptions"):
    val SetsFork        = """(?m)^(?!\s*//).*\bfork\s*:=.*$""".r
    val SetsJavaOptions = """(?m)^(?!\s*//).*\bjavaOptions\b.*$""".r
    inProject(SbtConfig()): projectDir =>
      Seq(false, true).foreach: isGateway =>
        SbtSettingsGenerator(isGateway).generate
        val settings   = os.read(projectDir / "project" / "Settings.scala")
        val start      = settings.indexOf("lazy val simulationSettings")
        val end        = settings.indexOf("lazy val zioTestSettings")
        assert(start >= 0 && end > start, s"simulationSettings before zioTestSettings - gateway: $isGateway\n$settings")
        val simulation = settings.substring(start, end)
        assertEquals(SetsFork.findAllIn(settings).map(_.trim).toList, List("Test / fork := true,"), s"gateway: $isGateway")
        assert(SetsFork.findFirstIn(simulation).isDefined, s"gateway: $isGateway\n$simulation")
        assertEquals(SetsJavaOptions.findAllIn(settings).map(_.trim).toList, List("Test / javaOptions ++= Seq("), s"gateway: $isGateway")
        assert(SetsJavaOptions.findFirstIn(simulation).isDefined, s"gateway: $isGateway\n$simulation")

end SbtSettingsGeneratorTest
