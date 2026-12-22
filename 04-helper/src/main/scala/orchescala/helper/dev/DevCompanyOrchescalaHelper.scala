package orchescala.helper.dev

import orchescala.api.VersionHelper
import orchescala.engine.EngineConfig
import orchescala.helper.dev.company.CompanyGenerator
import orchescala.helper.dev.company.docs.DocCreator
import orchescala.helper.dev.publish.PublishHelper.*
import orchescala.helper.dev.publish.RepoCheck.{BuildNames, reportUploaded, verifyVersionFree}
import orchescala.helper.dev.publish.WorkingTree.*
import orchescala.helper.dev.publish.{DockerCheck, ReleaseBranch, ReleaseRun, SbtRuns}
import orchescala.engine.config.RepoConfig
import orchescala.helper.util.{ConfigCheck, ConfigExit, DevConfig, PublishConfig}

import scala.util.{Failure, Success, Try}

// dev-company/company-orchescala/helper.scala
trait DevCompanyOrchescalaHelper extends DocCreator, ConfigExit:
  def engineConfig: EngineConfig
  def devConfig: DevConfig

  def runForCompany(command: String, arguments: String*): Unit =
    val args = arguments.toSeq
    println(s"Running for Company command: $command with args: $args")
    Try(Command.valueOf(command)) match
      case Success(cmd) =>
        if ConfigCheck.orExit({ val _ = devConfig; val _ = engineConfig }, exitOnInvalidConfig) then
          registerPrivateRepoLookup()
          runCommand(cmd, args)
      case Failure(_) =>
        println(s"Command not found: $command")
        println("Available commands: " + Command.values.mkString(", "))
    end match
  end runForCompany

  protected def publishConfig: Option[PublishConfig] = devConfig.publishConfig

  // `cs complete-dep` only sees Maven Central - fall back to the company's own Artifactory
  // repos (if configured) for private packages before defaulting to a placeholder version.
  private def registerPrivateRepoLookup(): Unit =
    val artifactoryRepos = devConfig.sbtConfig.reposConfig.repos.collect:
      case a: RepoConfig.Artifactory => a
    if artifactoryRepos.nonEmpty then
      VersionHelper.registerPrivateRepoLookup: (project, org) =>
        artifactoryRepos.iterator
          .flatMap(_.versionLookup(project, org))
          .nextOption()
  end registerPrivateRepoLookup

  private def runCommand(command: Command, args: Seq[String]): Unit =
    command match
      case Command.update =>
        update()
      case Command.publish if args.size == 1 =>
        publish(args.head)
      case Command.publish =>
        println("Usage: publish <version>")
      case Command.prepareDocs =>
        prepareDocs()
      case Command.publishDocs =>
        publishDocs()
      case Command.publishDocsJar if args.isEmpty || args == Seq("local") =>
        publishDocsJar(local = args.nonEmpty)
      case Command.publishDocsJar =>
        println("Usage: publishDocsJar [local]")

  private enum Command:
    case update, publish, prepareDocs, publishDocs, publishDocsJar

  override protected def docsJarSbtOptions: Seq[String] = devConfig.sbtConfig.publishSbtOptions

  def update(): Unit =
    given EngineConfig = engineConfig
    given DevConfig = devConfig
    println(s"Update Project: ${devConfig.projectName}")
    println(s" - with Subprojects: ${devConfig.subProjects}")
    println(s" - Modules: ${devConfig.modules}")

    CompanyGenerator(isInitCompany = false).generate
    os.remove(os.pwd / "04-gateway" / "src" / "main" / "resources" / "site")
    os.symlink(
      os.pwd / "04-gateway" / "src" / "main" / "resources" / "site",
      os.pwd / "00-docs" / "site"
    )
    updateApiHtml()
  end update

  /** The API page (`OrchDocApi.html`) ships in the orchescala-orch-doc jar - a dependency of
    * helper and gateway. Copies an earlier integration step put into THIS company's resources
    * would shadow it on the classpath - remove them.
    */
  private def updateApiHtml(): Unit =
    Seq("04-helper", "04-gateway")
      .map(os.pwd / _ / "src" / "main" / "resources" / "OrchDocApi.html")
      .filter(os.exists)
      .foreach: legacy =>
        println(s"Removing $legacy - the page now ships in the orchescala jars")
        os.remove(legacy)
  end updateApiHtml

  private def publish(newVersion: String): Unit =
    println(s"Publishing ${devConfig.projectName}: $newVersion")
    val isSnapshot = ReleaseBranch.isSnapshot(newVersion)
    val branch     = if isSnapshot then ReleaseBranch.Develop else ReleaseBranch.verify(newVersion, workDir)
    if !isSnapshot then
      verifyCleanWorkingTree()
      verifyNextVersion(newVersion)
    verifyVersion(newVersion)
    verifySnapshots()
    verifyChangelog(newVersion)
    lazy val names = BuildNames.from(workDir) // what the build publishes under
    if !isSnapshot then verifyVersionFree(newVersion, devConfig, names, lastRelease = lastRelease())
    lazy val gatewayAppFile: os.Path =
      workDir / "04-gateway" / "src" / "main" / "scala" /
        devConfig.projectPath / "gateway" / "GatewayServerApp.scala"
    val hasGateway = os.exists(gatewayAppFile) && devConfig.sbtConfig.dockerGatewaySettings.nonEmpty
    // every check before the version is rewritten - a failing one leaves the tree as it is
    if hasGateway then DockerCheck.verifyBuildx(devConfig.sbtConfig.dockerBuildOptions)
    // armed now, with the clean tree - right before the version is rewritten
    val restore    = restoreForRetry(isSnapshot)
    restoring(restore):
      replaceVersion(newVersion, projectFile)
    println("Versions replaced")
    println(s"isSnapshot: $isSnapshot")
    // the company project has no docs to upload - its site is `publishDocs`
    ReleaseRun(
      SbtRuns.company(hasGateway, devConfig.sbtConfig.publishSbtOptions),
      uploadDocs = () => (),
      git = () => git(newVersion, newVers => replaceVersion(newVers, projectFile), branch),
      hooks = ReleaseRun.Hooks(
        onFailure = restore,
        afterFailedUpload = () => reportUploaded(newVersion, devConfig, names)
      ),
      isSnapshot = isSnapshot
    ).run(ReleaseRun.steps(isSnapshot, hasDocs = false))
  end publish

end DevCompanyOrchescalaHelper
