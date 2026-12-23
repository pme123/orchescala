package orchescala.helper.dev.company

import orchescala.BuildInfo
import orchescala.engine.config.SbtCode
import orchescala.engine.domain.EngineType
import orchescala.helper.dev.update.*
import orchescala.helper.util.SbtConfig

/** @param supportedEngines
  *   only decides on the Operaton worker (`EngineType.Op`): the Camunda 7 and 8 workers are always
  *   in the company build, as before - a company with one Camunda engine keeps both, so
  *   regenerating `Settings.scala` never removes a dependency its workers may use.
  */
case class CompanySbtGenerator(
    supportedEngines: Seq[EngineType] = Seq(EngineType.C7, EngineType.C8)
)(using
    config: DevConfig
):
  lazy val companyName = config.companyName

  lazy val sbtGenerator   = SbtGenerator()
  lazy val generate: Unit =
    println("Generate Company Sbt")
    createOrUpdate(buildSbtDir, buildSbt)
    sbtGenerator.generateBuildProperties(helperCompanyDoNotAdjustText)
    createOrUpdate(config.sbtProjectDir / "plugins.sbt", pluginsSbt)
    createIfNotExists(config.sbtProjectDir / "ProjectDef.scala", projectDev)
    createOrUpdate(config.sbtProjectDir / "Settings.scala", settings)
  end generate

  private lazy val opWorkerDep =
    if supportedEngines.contains(EngineType.Op) then
      "\n       |    \"io.github.pme123\" %% \"orchescala-worker-op\" % orchescalaV,"
    else ""

  private lazy val projectConf      = config.apiProjectConfig
  private lazy val buildSbtDir      = config.projectDir / "build.sbt"
  // the gateway is a docker image - only with the company's settings for it
  private lazy val hasGatewayDocker = config.sbtConfig.dockerGatewaySettings.nonEmpty
  // the build options after the company's settings - so they stay with a `dockerBuildOptions :=`
  private lazy val gatewaySettings  =
    Seq("dockerSettings") ++ Option.when(hasGatewayDocker)("dockerBuildSettings") ++
      Seq("unitTestSettings", "zioTestSettings")
  private lazy val companyNameUpper = SbtCode.companyEnvPrefix(companyName)
  // the registry and base image from ProjectDef - the further settings of the company
  private lazy val gatewayDockerSettings =
    config.sbtConfig.dockerGatewaySettings
      .map: otherSettings =>
        SbtConfig.dockerSettingsCode(
          // empty: the registry sbt has so far (as the projects, which leave the setting out) -
          // a company's dockerSettings may set one before
          Some("(if (ProjectDef.dockerRepository.isEmpty) dockerRepository.value else Some(ProjectDef.dockerRepository))"),
          // empty: the base image of this orchescala version
          s"(if (ProjectDef.dockerBaseImage.isEmpty) ${SbtCode.literal(SbtConfig.defaultBaseImage)} else ProjectDef.dockerBaseImage)",
          SbtConfig.companyGatewayImageSettings ++ otherSettings
        )
      .getOrElse("preventPublication")

  private lazy val projectDev =
    s"""import sbtbuildinfo.BuildInfoPlugin.autoImport.BuildInfoKey
       |
       |object ProjectDef {
       |  val org = "$companyName"
       |  val name = "$companyName-orchescala"
       |  val version = "0.1.0-SNAPSHOT"
       |
       |  // val myLibraryVersion = 1.2.3
       |
       |  // The registry, base image and Maven repos of the company - in this one place: the build
       |  // here reads them, the helper gets them through BuildInfo and writes them into the builds
       |  // of the projects. Only the credentials are env variables:
       |  // ${companyNameUpper}_MVN_REPOSITORY_USERNAME / ${companyNameUpper}_MVN_REPOSITORY_PASSWORD
       |
       |  // docker - the registry the images are pushed to (empty: the one of sbt-native-packager)
       |  val dockerRepository = "" // "docker.mycompany.com"
       |  // the base image - empty: the one of the orchescala version (github.com/pme123/orchescala-base-image)
       |  val dockerBaseImage = "" // "docker.mycompany.com/openjdk-21-runtime:1.0.0"
       |
       |  // Maven repos (Artifactory) - without releaseRepoName: no repo (nothing is published)
       |  val artifactoryUrl = "" // "https://artifactory.mycompany.com/artifactory" - the credentials are for its host
       |  val releaseRepoName = "" // "releases"
       |  val dependencyRepoName = "" // "dependencies"
       |
       |  def additionalBuildInfoKeys = Seq[BuildInfoKey](
       |    BuildInfoKey("dockerRepository", dockerRepository),
       |    BuildInfoKey("dockerBaseImage", dockerBaseImage),
       |    BuildInfoKey("artifactoryUrl", artifactoryUrl),
       |    BuildInfoKey("releaseRepoName", releaseRepoName),
       |    BuildInfoKey("dependencyRepoName", dependencyRepoName),
       |    // BuildInfoKey("MyLibraryVersion", myLibraryVersion)
       |  )
       |
       |  def additionalLoadingMessage = "" // "- MyLibraryVersion: $$myLibraryVersion"
       |}
       |""".stripMargin

  private lazy val settings =
    s"""$helperCompanyDoNotAdjustText
       |
       |import com.typesafe.sbt.SbtNativePackager.Docker
       |import com.typesafe.sbt.packager.Keys.*
       |import sbt.*
       |import sbt.Keys.*
       |import sbtbuildinfo.BuildInfoPlugin.autoImport.{BuildInfoKey, buildInfoKeys, buildInfoPackage}
       |
       |object Settings {
       |
       |  val scalaV = "${BuildInfo.scalaVersion}"
       |  val orchescalaV = "${BuildInfo.version}"
       |  val camundaV = "${BuildInfo.camundaVersion}"
       |  val mUnitVersion = "${BuildInfo.mUnitVersion}"
       |  val zioVersion = "${BuildInfo.zioVersion}"
       |  val zioLoggingVersion = "${BuildInfo.zioLoggingVersion}"
       |  val logbackVersion = "${BuildInfo.logbackVersion}"
       |  val jaxbApiVersion = "${BuildInfo.jaxbApiVersion}"
       |
       |  // project
       |  val projectOrg = ProjectDef.org
       |  val projectV = ProjectDef.version
       |  val projectName = ProjectDef.name
       |
       |  def buildInfoSettings() = Seq(
       |    // BuildInfoKey(...) around the keys: Scala 3 (sbt 2) converts them only in .sbt files
       |    buildInfoKeys := Seq[BuildInfoKey](
       |      BuildInfoKey("name", s"$$projectOrg-orchescala"),
       |      BuildInfoKey(version),
       |      BuildInfoKey(scalaVersion),
       |      BuildInfoKey(sbtVersion),
       |      BuildInfoKey("orchescalaV", orchescalaV),
       |    ) ++ ProjectDef.additionalBuildInfoKeys,
       |    buildInfoPackage := s"$$projectOrg.orchescala"
       |  )
       |
       |  def generalSettings(module: Option[String] = None) = Seq(
       |    scalaVersion := scalaV,
       |    autoImportSetting(module),
       |    scalacOptions ++= Seq(
       |      "-Xmax-inlines:200", // is declared as erased, but is in fact used
       |      "-Xmax-fuel:2000" // Scala 3.10: the derivation of large classes needs more than the default 550
       |      // "-Vprofile",
       |    ),
       |    resolvers ++= releaseRepo.toSeq,
       |
       |  ) ++ module.map(m => name := s"$$projectName-$$m").toSeq
       |
       |  def autoImportSetting(module: Option[String] = None) =
       |    scalacOptions +=
       |      (module.toSeq.map(m => s"orchescala.$$m") ++
       |        Seq(
       |          "java.lang", "java.time", "scala", "scala.Predef", "orchescala.domain",
       |          "io.circe",
       |          "io.circe.generic.semiauto", "io.circe.derivation", "io.circe.syntax", "sttp.tapir",
       |          "sttp.tapir.json.circe"
       |        )).mkString(start = "-Yimports:", sep = ",", end = "")
       |
       |  def loadingMessage = s\"\"\"Successfully started.
       |                          |- Project: $$projectOrg : $$projectName : $$projectV
       |                          |- Orchescala: $$orchescalaV
       |                          |- Scala: $$scalaV
       |                          |- Camunda: $$camundaV
       |                          |$${ProjectDef.additionalLoadingMessage}
       |                          |\"\"\".stripMargin
       |
       |  // dependencies
       |  val typesafeConfigDep = "com.typesafe" % "config" % "1.4.3"
       |
       |  lazy val domainDeps = Seq(
       |    "io.github.pme123" %% "orchescala-domain" % orchescalaV
       |  )
       |  lazy val engineDeps = Seq(
       |    "io.github.pme123" %% "orchescala-engine-gateway" % orchescalaV,
       |  )
       |  lazy val apiDeps = Seq(
       |    "io.github.pme123" %% "orchescala-api" % orchescalaV,
       |    typesafeConfigDep
       |  )
       |  lazy val dmnDeps = Seq(
       |    // The DMN Tester - brings orchescala-dmn (the DSL) and
       |    // orchescala-dmntester (the model) with it.
       |    // The DMN engine is a Scala 2.13 jar whose FEEL parser drags in
       |    // geny_2.13, while os-lib brings geny_3 - the same library in two
       |    // cross versions, which sbt refuses. The engine works fine with
       |    // geny_3, so the 2.13 one is excluded here as well as upstream.
       |    ("io.github.pme123" %% "orchescala-dmntester-server" % orchescalaV)
       |      .excludeAll(ExclusionRule("com.lihaoyi", "geny_2.13"))
       |  )
       |  lazy val simulationDeps = Seq(
       |    "io.github.pme123" %% "orchescala-simulation" % orchescalaV,
       |  )
       |  lazy val workerDeps = Seq(
       |    "io.github.pme123" %% "orchescala-worker-c7" % orchescalaV,
       |    "io.github.pme123" %% "orchescala-worker-c8" % orchescalaV,$opWorkerDep
       |  )
       |
       |  lazy val gatewayDeps = Seq(
       |      "ch.qos.logback" % "logback-classic" % logbackVersion % Runtime,
       |      "dev.zio" %% "zio-logging-slf4j2" % zioLoggingVersion,
       |      "jakarta.xml.bind" % "jakarta.xml.bind-api" % jaxbApiVersion,
       |      "io.github.pme123" %% "orchescala-gateway" % orchescalaV
       |    )
       |
       |  lazy val helperDeps = apiDeps ++ Seq(
       |    "io.github.pme123" %% "orchescala-helper" % orchescalaV
       |  )
       |
       |  lazy val unitTestSettings = Seq(
       |    libraryDependencies += "org.scalameta" %% "munit" % mUnitVersion % Test,
       |    testFrameworks += new TestFramework("munit.Framework")
       |  )
       |
       |  lazy val zioTestSettings = Seq(
       |    libraryDependencies ++= zioTestDependencies,
       |    Test / parallelExecution := true,
       |    testFrameworks += new TestFramework("zio.test.sbt.ZTestFramework")
       |  )
       |  lazy val zioTestDependencies =
       |    Seq(
       |      "dev.zio" %% "zio-test" % zioVersion % Test,
       |      "dev.zio" %% "zio-test-sbt" % zioVersion % Test,
       |    )
       |
       |  // REPOS - from ProjectDef, only the credentials are env variables
       |  lazy val artifactoryRealm = "Artifactory Realm"
       |  // as the helper reads them (SbtCode.trimUrl): no spaces around, no slashes at the end of the url
       |  lazy val artifactoryUrl: String = ProjectDef.artifactoryUrl.trim.replaceAll(${SbtCode.literal(SbtCode.trailingSlashes)}, "")
       |  lazy val releaseRepoName: String = {
       |    val name = ProjectDef.releaseRepoName.trim
       |    // one segment of the url - the rule of the helper (SbtCode.repoNameError)
       |    if (name.nonEmpty && !name.matches(${SbtCode.literal(SbtCode.repoNamePattern)}))
       |      throw new IllegalArgumentException(
       |        s"ProjectDef.releaseRepoName must be one repo name - ${SbtCode.repoNameRule}: '$$name'"
       |      )
       |    name
       |  }
       |  // the host of the credentials - from the url, so the two cannot disagree. The rule of the
       |  // helper (RepoConfig.hostOf): a host URI cannot read (e.g. with a `_`) from the authority
       |  lazy val artifactoryHost: String =
       |    scala.util.Try(new java.net.URI(artifactoryUrl)).toOption
       |      .flatMap(uri => Option(uri.getHost).orElse(Option(uri.getRawAuthority).map(_.replaceAll(${SbtCode.literal(SbtCode.authorityToHost)}, ""))))
       |      .filter(_.nonEmpty)
       |      .getOrElse(
       |        throw new IllegalArgumentException(
       |          s"ProjectDef.artifactoryUrl has no host: '$${ProjectDef.artifactoryUrl}' - set it to https://<host>/artifactory (ProjectDef.releaseRepoName is set)."
       |        )
       |      )
       |  lazy val releaseRepo: Option[MavenRepository] =
       |    if (releaseRepoName.isEmpty) None
       |    else {
       |      val _ = artifactoryHost // without one: the message above, not a 401 when publishing
       |      Some(artifactoryRealm at s"$$artifactoryUrl/$$releaseRepoName")
       |    }
       |  lazy val repoCredentials: Seq[Credentials] = releaseRepo.toSeq.map { _ =>
       |    (for {
       |      user <- sys.env.get("${companyNameUpper}_MVN_REPOSITORY_USERNAME")
       |      pwd  <- sys.env.get("${companyNameUpper}_MVN_REPOSITORY_PASSWORD")
       |    } yield Credentials(artifactoryRealm, artifactoryHost, user, pwd))
       |      .getOrElse(
       |        throw new IllegalArgumentException(
       |          "System Environment Variables ${companyNameUpper}_MVN_REPOSITORY_USERNAME and/ or ${companyNameUpper}_MVN_REPOSITORY_PASSWORD are not set."
       |        )
       |      )
       |  }
       |  // publish
       |
       |  lazy val publicationSettings = Seq(
       |    credentials ++= repoCredentials,
       |    isSnapshot                   := false,
       |    publishTo                    := releaseRepo,
       |    // Enables publishing to maven repo
       |    publishMavenStyle            := true,
       |    packageDoc / publishArtifact := false,
       |    // disable using the Scala version in output paths and artifacts
       |    // crossPaths := false,
       |    // logLevel := Level.Debug,
       |  )
       |
       |  lazy val preventPublication = Seq(
       |    publish := {},
       |    publishArtifact := false,
       |    publishLocal := {}
       |  )
       |
       |  // gateway
       |${
        if hasGatewayDocker then SbtConfig.dockerBuildSettings(config.sbtConfig.dockerBuildOptions)
        else ""
      }
       |  lazy val dockerSettings = $gatewayDockerSettings
       |}
       |""".stripMargin

  private lazy val buildSbt =
    s"""// $helperCompanyDoNotAdjustText
       |import sbt.*
       |import sbt.Keys.*
       |import Settings.*
       |
       |ThisBuild / version := projectV
       |ThisBuild / organization := projectOrg
       |ThisBuild / versionScheme := Some("early-semver")
       |ThisBuild / onLoadMessage := loadingMessage
       |// sbt 2 keeps the build loaded in a server - reload it when `./helper.scala update` changed it
       |Global / onChangedBuildSource := ReloadOnSourceChanges
       |
       |lazy val root = (project in file("."))
       |  .settings(name := projectName, sourcesInBase := false)
       |  .settings(preventPublication)
       |  .aggregate(
       |    domain,
       |    engine,
       |    api,
       |    dmn,
       |    simulation,
       |    worker,
       |    gateway,
       |    helper
       |  )
       |
       |lazy val domain = project
       |  .in(file("./01-domain"))
       |  .settings(generalSettings(Some("domain")))
       |  .settings(publicationSettings)
       |  .settings(libraryDependencies ++= domainDeps)
       |  .settings(buildInfoSettings())
       |  .enablePlugins(BuildInfoPlugin)
       |
       |lazy val engine = project
       |  .in(file("./02-engine"))
       |  .settings(generalSettings(Some("engine")))
       |  .settings(publicationSettings)
       |  .settings(libraryDependencies ++= engineDeps)
       |  .dependsOn(domain)
       |
       |lazy val api = project
       |  .in(file("./03-api"))
       |  .settings(generalSettings(Some("api")))
       |  .settings(publicationSettings)
       |  .settings(unitTestSettings)
       |  .settings(libraryDependencies ++= apiDeps)
       |  .dependsOn(engine)
       |
       |lazy val dmn = project
       |  .in(file("./03-dmn"))
       |  .settings(generalSettings(Some("dmn")))
       |  .settings(publicationSettings)
       |  .settings(libraryDependencies ++= dmnDeps)
       |  .dependsOn(domain)
       |
       |lazy val simulation = project
       |  .in(file("./03-simulation"))
       |  .settings(generalSettings(Some("simulation")))
       |  .settings(publicationSettings)
       |  .settings(libraryDependencies ++= simulationDeps)
       |  .dependsOn(engine)
       |
       |lazy val worker = project
       |  .in(file("./03-worker"))
       |  .settings(generalSettings(Some("worker")))
       |  .settings(publicationSettings)
       |  .settings(unitTestSettings)
       |  .settings(zioTestSettings)
       |  .settings(libraryDependencies ++= workerDeps)
       |  .dependsOn(engine)
       |
       |lazy val gateway = project
       |  .in(file("./04-gateway"))
       |  .settings(generalSettings(Some("gateway")))
       |  .settings(publicationSettings)
       |  .settings(libraryDependencies ++= gatewayDeps)
       |  .settings(
       |    ${gatewaySettings.mkString(",\n    ")}
       |  )
       |  .dependsOn(worker)
       |  .enablePlugins(${if hasGatewayDocker then "DockerPlugin, " else ""}JavaAppPackaging)
       |
       |lazy val helper = project
       |  .in(file("./04-helper"))
       |  .settings(generalSettings(Some("helper")))
       |  .settings(publicationSettings)
       |  .settings(libraryDependencies ++= helperDeps)
       |  .dependsOn(api, simulation)
       |
       |// The documentation site (00-docs/site) as a jar of its own: only the site, under `site/` as on the
       |// classpath of the gateway, no Scala version in its name. Not part of `root`:
       |// `./helper.scala publishDocsJar` publishes it with a version of its own, the Orch Studio loads the
       |// newest one. Its settings are here, not in Settings.scala: `crossPaths` there is the one of the modules.
       |lazy val docs = project
       |  .in(file("./00-docs"))
       |  .settings(publicationSettings)
       |  .settings(
       |    name := s"$$projectName-docs",
       |    crossPaths := false,
       |    autoScalaLibrary := false,
       |    Compile / unmanagedSourceDirectories := Nil,
       |    Compile / unmanagedResourceDirectories := Nil,
       |    Compile / packageSrc / publishArtifact := false,
       |    Compile / packageDoc / publishArtifact := false,
       |    Compile / packageBin / mappings := {
       |      val site = baseDirectory.value / "site"
       |      val converter = fileConverter.value
       |      Path
       |        .allSubpaths(site)
       |        .filter(_._1.isFile)
       |        .map { case (file, path) => (converter.toVirtualFile(file.toPath): xsbti.HashedVirtualFileRef) -> s"site/$$path" }
       |        .toSeq
       |    }
       |  )
       |
       |""".stripMargin
  end buildSbt

  private lazy val pluginsSbt =
    s"""$helperCompanyDoNotAdjustText
       |addSbtPlugin("com.github.sbt" % "sbt-native-packager" % "${BuildInfo.sbtNativePackager}")
       |
       |addSbtPlugin("com.github.sbt" % "sbt-ci-release" % "${BuildInfo.sbtCiRelease}")
       |
       |addSbtPlugin("com.eed3si9n" % "sbt-buildinfo" % "${BuildInfo.sbtBuildInfo}")
       |""".stripMargin

end CompanySbtGenerator
