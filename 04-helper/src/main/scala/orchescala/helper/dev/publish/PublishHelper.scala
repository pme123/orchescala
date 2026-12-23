package orchescala.helper.dev.publish

import orchescala.api.{ApiConfig, VersionConfig}
import orchescala.helper.util.{DevConfig, Helpers, PublishConfig}

case class PublishHelper()(using
    devConfig: DevConfig,
    apiConfig: ApiConfig
) extends Helpers:

  import PublishHelper.*
  import RepoCheck.{BuildNames, reportUploaded}
  import WorkingTree.*

  def publish(version: String): Unit =
    println(s"Publishing ${apiConfig.companyName} Package: $version")
    val isSnapshot = ReleaseBranch.isSnapshot(version)
    // a snapshot has no git step - it is published from any branch
    val branch     = if isSnapshot then ReleaseBranch.Develop else ReleaseBranch.verify(version, workDir)
    if !isSnapshot then
      verifyCleanWorkingTree()
      verifyNextVersion(version)
    verify(version)
    if !isSnapshot then RepoCheck.verifyVersionFree(version, devConfig, buildNames, lastRelease = lastRelease())
    // the one outward step before the build: the docs (`api/run`) take the references from the
    // remote - it pushes committed work only (a clean tree), a next try pushes nothing
    pushBranch(branch)
    lazy val workerAppFile: os.Path =
      workDir / "03-worker" / "src" / "main" / "scala" /
        devConfig.projectPath / "worker" / "WorkerApp.scala"
    println(s"workerAppFile ${os.exists(workerAppFile)}: $workerAppFile")
    // every check before the versions are rewritten - a failing one leaves the tree as it is
    if os.exists(workerAppFile) then DockerCheck.verifyBuildx(devConfig.sbtConfig.dockerBuildOptions)
    // armed now, with the clean tree - right before the versions are rewritten
    val restore    = restoreForRetry(isSnapshot)
    restoring(restore):
      setApiVersion(version)
      replaceVersion(version)
    ReleaseRun(
      SbtRuns.project(
        hasWorkerApp = os.exists(workerAppFile),
        devConfig.sbtConfig.publishSbtOptions,
        // not for a security patch: the API is the one of the release, and `api/run` of an older
        // orchescala can not read its version (`1.2.3-1`)
        withDocs = branch == ReleaseBranch.Develop
      ),
      uploadDocs = () => publishToWebserver(),
      git = () => git(version, replaceVersion, branch),
      hooks = ReleaseRun.Hooks(
        onFailure = restore,
        afterFailedUpload = () => reportUploaded(version, devConfig, buildNames)
      ),
      isSnapshot = isSnapshot
      // the docs of a maintenance release would replace the ones of the newest version
    ).run(ReleaseRun.steps(isSnapshot, hasDocs = devConfig.publishConfig.nonEmpty && branch == ReleaseBranch.Develop))
  end publish

  // what the build publishes under - from its own `project/` files
  private lazy val buildNames: BuildNames = BuildNames.from(workDir)

  private lazy val apiFile: os.Path =
    workDir / "03-api" / "src" / "main" / "scala" / devConfig.projectPath / "api" / "ApiProjectCreator.scala"

  private def setApiVersion(newVersion: String): Unit =
    if apiFile.toIO.exists() then
      val apiFileStr = os.read(apiFile)

      val pattern     = """ version\s*=\s*"(\d+\..*\d+(-.+)?)""""
      val updatedFile =
        apiFileStr.replaceFirst(pattern, s""" version = "$newVersion"""")

      os.write.over(apiFile, updatedFile)

  private def replaceVersion(newVersion: String): Unit =
    PublishHelper.replaceVersion(newVersion, projectFile)
    PublishHelper.replaceVersion(newVersion, apiConfig.projectConfPath)
  end replaceVersion

  private def publishToWebserver(): Unit =
    // push it to Documentation Webserver
    // the site itself (index, catalogs, …) is the company's publishDocs - a project only
    // publishes its own folder (/site/<company>/<project>/)
    devConfig.publishConfig.foreach: config =>
      ProjectWebDAV(devConfig.projectName, apiConfig, config).upload()

end PublishHelper

object PublishHelper extends Helpers:
  val projectFile: os.Path = workDir / "project" / "ProjectDef.scala"

  /** The released versions of the `tags` (`v1.9.19`, `v1.9.19-1`). */
  private def releases(tags: Seq[String]): Seq[VersionConfig] =
    tags.flatMap(t => ReleaseBranch.released(t.stripPrefix("v")))

  /** The highest release among the `tags` (`v1.9.19` -> `1.9.19`) - None before the first. */
  def lastRelease(tags: Seq[String]): Option[String] =
    releases(tags).maxOption.map(_.toString)

  /** The last release of this repository - its tags, as [[verifyNextVersion]] fetched them. */
  def lastRelease(repo: os.Path = workDir): Option[String] =
    lastRelease(os.proc("git", "tag", "--list").call(cwd = repo).out.lines())

  /** The security patches of `release` among the `tags`, and the release itself - highest last. */
  def securityPatches(release: VersionConfig, tags: Seq[String]): Seq[VersionConfig] =
    releases(tags).filter(_.release == release).distinct.sorted

  /** Why `newVersion` does not follow the releases (`tags`, e.g. `v1.9.19`) - None if it does: the
    * next patch of its `Major.Minor` line, else the next minor (`.0`) or major (`.0.0`) after the
    * highest release. A typo (1.19.20 for 1.9.20) was released, its docker image deployed as missing.
    * A security patch (`1.9.19-1`) follows its own release: `-1`, `-2` ...
    */
  def nextVersionProblem(newVersion: String, tags: Seq[String]): Option[String] =
    // the security patches do not count for the next version
    val normal = releases(tags).filter(_.securityPatch.isEmpty)
    ReleaseBranch.released(newVersion) match
      case Some(version) if version.securityPatch.nonEmpty =>
        securityPatches(version.release, tags).lastOption match
          case None       =>
            Some(s"$newVersion is a security patch of ${version.release} - but this version is not released.")
          case Some(last) =>
            val next = version.copy(securityPatch = Some(last.securityPatch.getOrElse(0) + 1))
            Option.when(version != next):
              s"Version $newVersion does not follow the security patches (last: $last) - expected $next"
      case Some(version) if normal.nonEmpty                =>
        val highest     = normal.max
        val nextMinor   = VersionConfig(highest.major, highest.minor + 1, 0)
        val nextMajor   = VersionConfig(highest.major + 1, 0, 0)
        // a patch of an existing line (also an older one, e.g. 1.9.20 after 1.10.0)
        val nextPatch   = normal
          .filter(_.minorVersion == version.minorVersion)
          .maxOption
          .map(r => r.copy(patch = r.patch + 1))
        val accepted    = nextPatch.map(Seq(_)).getOrElse(Seq(nextMinor, nextMajor))
        val suggestions =
          (nextPatch.toSeq ++ Seq(highest.copy(patch = highest.patch + 1), nextMinor, nextMajor)).distinct
        Option.unless(accepted.contains(version)):
          s"Version $newVersion does not follow the releases (last: $highest) - " +
            s"expected ${suggestions.mkString(", ")}"
      case _                                               => None
    end match
  end nextVersionProblem

  /** Checks [[nextVersionProblem]] against the release tags (fetched first) - asks before going on. */
  def verifyNextVersion(
      newVersion: String,
      repo: os.Path = workDir,
      confirm: String => Boolean = askToContinue,
      warn: String => Unit = println
  ): Unit =
    // offline, or without access: the local tags may be behind the releases. No prompt for
    // credentials and at most a minute - a hung network must not hold the release
    scala.util.Try(
      os.proc("git", "fetch", "--tags", "--quiet")
        .call(cwd = repo, stderr = os.Pipe, env = Map("GIT_TERMINAL_PROMPT" -> "0"), timeout = 60_000)
    )
      .failed.foreach: e =>
        val reason = Option(e.getMessage).flatMap(_.linesIterator.nextOption()).getOrElse(e.toString)
        warn(s"WARNING: could not fetch the tags - the version is checked against the local tags only: $reason")
    val tags = os.proc("git", "tag", "--list").call(cwd = repo).out.lines()
    nextVersionProblem(newVersion, tags).foreach: problem =>
      if !confirm(problem) then
        throw IllegalArgumentException(s"$problem - release stopped.")
  end verifyNextVersion

  /** Without a terminal (a pipeline) there is no one to ask - a no. */
  def askToContinue(problem: String): Boolean =
    println(s"$problem\nContinue anyway? [y/N]")
    val answer = Option(scala.io.StdIn.readLine())
    if answer.isEmpty then println("No terminal to answer - taken as no.")
    answer.exists(_.trim.equalsIgnoreCase("y"))

  /** All checks that need no configuration - run them BEFORE the `DevConfig`/`ApiConfig` are
    * evaluated, as these look up the dependency versions in the repositories (`cs complete-dep`).
    */
  def verify(newVersion: String): Unit =
    verifySnapshots()
    verifyChangelog(newVersion)
    verifyVersion(newVersion)
  end verify

  def verifyVersion(newVersion: String): Unit =
    val releaseVersion = """^(\d+)\.(\d+)\.(\d+)(-.*)?$"""
    // `1.2.3-0`, `1.2.3-01`: a mistyped security patch - as a snapshot it was published without any check
    val wrongNumber    = newVersion.matches("""^[\d.]+-\d+$""") && ReleaseBranch.released(newVersion).isEmpty
    if !newVersion.matches(releaseVersion) || wrongNumber then
      throw new IllegalArgumentException(
        "Your Version has not the expected format (2.1.2, 2.1.2-SNAPSHOT or 2.1.2-1 for a security patch)"
      )
  end verifyVersion

  def verifyChangelog(newVersion: String): Unit =
    // ssh remotes are turned into https ones by ChangeLogUpdater.repositoryWebAddress
    ChangeLogUpdater.verifyChangelog(newVersion)

  def verifySnapshots(): Unit =
    hasSnapshots("Settings")
    hasSnapshots("ProjectDef")

  private def hasSnapshots(fileName: String): Unit =
    if os.read.lines(os.pwd / "project" / s"$fileName.scala")
        .exists(l => l.contains("-SNAPSHOT") && !l.contains("val version ="))
    then
      throw new IllegalArgumentException(
        s"There are SNAPSHOT dependencies in `project/$fileName.scala`"
      )

    // as projectUpdate for reference creation gets the newest changes from remote
  def pushBranch(branch: ReleaseBranch, repo: os.Path = workDir): Unit =
    branch match
      case ReleaseBranch.Develop => os.proc("git", "push").callOnConsole(repo)
      // a new maintenance branch is not on the remote yet
      case maintenance           =>
        os.proc("git", "push", "--set-upstream", "origin", maintenance.name).callOnConsole(repo)

  def replaceVersion(newVersion: String, versionFile: os.Path): Unit =
    val versionFileStr = os.read(versionFile)

    val regexPattern = """version = "(\d+\.\d+\.\d+(-.+)?)""""
    val updatedFile  = versionFileStr
      .replaceAll(regexPattern, s"""version = "$newVersion"""") + "\n"

    os.write.over(versionFile, updatedFile)
  end replaceVersion

  /** The git step of a release: commit, tag, next SNAPSHOT version and push. From `develop` it is
    * merged into `master`; a maintenance release changes neither of the two.
    */
  def git(
      version: String,
      replaceVersion: String => Unit,
      branch: ReleaseBranch,
      repo: os.Path = workDir
  ): Unit =
    def git(args: String*): Unit = os.proc("git" +: args).callOnConsole(repo)
    git("fetch", "--all")
    git("commit", "-a", "-m", s"Released Version $version")
    git("tag", "-a", "--no-sign", s"v$version", "-m", s"Version $version")
    if branch == ReleaseBranch.Develop then
      git("checkout", "master")
      git("merge", branch.name)
    // the new tag only - `--tags` pushed every local tag
    git("push", "origin", s"v$version")
    if branch == ReleaseBranch.Develop then git("checkout", branch.name)

    branch.nextSnapshot(version).foreach: newVersion =>
      replaceVersion(newVersion)
      git("commit", "-a", "-m", s"Init new Version $newVersion")
    // the branches of the release - `--all` pushed every local branch (unfinished work too)
    val branches = branch match
      case ReleaseBranch.Develop => Seq("master", branch.name)
      case maintenance           => Seq(maintenance.name)
    git(("push" +: "origin" +: branches)*)
    println(s"Published Version: $version")
  end git

end PublishHelper
