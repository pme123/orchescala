package orchescala
package api

import orchescala.domain.*
import orchescala.engine.{DefaultEngineConfig, EngineConfig}
import sttp.apispec.openapi.Contact
import zio.{Runtime, Unsafe, ZIO}

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.locks.ReentrantLock
import scala.util.control.NonFatal
import scala.util.{Failure, Success, Try}

case class ApiConfig(
    engineConfig: EngineConfig,
    // your company name like 'mycompany'
    companyName: String,
    // contact email / phone, if there are questions
    contact: Option[Contact] = None,
    // REST endpoint (for testing API)
    endpoint: String = "http://localhost:8080/engine-rest",
    // Base Path of your project (if changed - all doc paths will be adjusted)
    basePath: os.Path = os.pwd,
    // If you work with JIRA, you can add matchers that will create automatically URLs to JIRA Tasks
    jiraUrls: Map[String, String] = Map.empty,
    // Configure your project setup
    projectsConfig: ProjectsConfig = ProjectsConfig(),
    // Configure your template generation
    modelerTemplateConfigs: Seq[ModelerTemplateConfig] = Seq(
      ModelerTemplateConfig(),
      ModelerTemplateConfig(
        supportedEngine = SupportedEngine.C8,
        templateRelativePath = os.rel / ".camunda" / "element-templates" / "c8"
      )
    ),
    // The URL of your published documentations
    // s"http://myCompany/bpmnDocs"
    docBaseUrl: Option[String] = None,
    // Path, where the Git Projects are cloned - for dependency check.
    // the default is for the structure: dev-myCompany/projects/myProject
    tempGitDir: os.Path = os.pwd / os.up / os.up / os.up / "git-temp",
    // Projects that are NOT part of this company's own catalog/docs, but must be scanned for
    // usages ("Used in ..." / "Uses ..." and worker compositions) - e.g. another company's
    // projects that call this company's workers (globex-* calling initech-core-banking). They are
    // cloned into tempGitDir like the own projects, but never show up in catalog or docs.
    referenceProjectsConfigs: Seq[ProjectsConfig] = Seq.empty,
    // Additionally scan every project checkout found in tempGitDir for usages - so another
    // company's projects calling this company's workers are found WITHOUT either company having
    // to list the other's projects in its config (no mutual config dependency). Only the usage
    // scans see them; catalog and docs stay strictly config-driven. Company meta-repos
    // (`*-orchescala`, `orchescala-*`) are skipped.
    scanTempGitDirForUsages: Boolean = true,
    // Markdown instructions for the company's own gateway (e.g. Globex's portal gateway instead of the
    // Orchescala gateway). If set, every project API gets a second collapsible
    // "<Company> Postman Instructions" with this text and a link to its PostmanOpenApi.yml -
    // and PostmanOpenApi.yml is published next to OpenApi.yml.
    companyPostmanInstructions: Option[String] = None
):
  val catalogPath: os.Path = basePath / catalogFileName

  lazy val openApiPath: os.Path             = basePath / ApiConfig.openApiPath
  lazy val postmanOpenApiPath: os.Path      = basePath / ApiConfig.postmanOpenApiPath
  lazy val openApiDocuPath: os.Path         = basePath / ApiConfig.openApiHtmlPath
  lazy val postmanOpenApiDocuPath: os.Path  = basePath / ApiConfig.postmanOpenApiHtmlPath
  lazy val tenantId: Option[String]         = engineConfig.tenantId
  lazy val projectGroups: Seq[ProjectGroup] = projectsConfig.projectConfigs
    .map(_.group)
    .distinct

  lazy val init: Unit =
    Unsafe.unsafe:
      implicit unsafe =>
        Runtime.default.unsafe.run(
          projectsConfig.init(tempGitDir, companyName, engineConfig.parallelism) *>
            ZIO.foreachDiscard(referenceProjectsConfigs)(
              _.init(tempGitDir, companyName, engineConfig.parallelism)
            )
        ).getOrThrow()

  end init

  def withTenantId(tenantId: String): ApiConfig =
    copy(engineConfig = engineConfig.withTenantId(tenantId))

  def withCompanyPostmanInstructions(markdown: String): ApiConfig =
    copy(companyPostmanInstructions = Some(markdown))

  def withBasePath(path: os.Path): ApiConfig =
    copy(
      basePath = path
    )

  def withEndpoint(ep: String): ApiConfig =
    copy(endpoint = ep)

  def withPort(port: Int): ApiConfig =
    copy(endpoint = s"http://localhost:$port/engine-rest")

  def withDocBaseUrl(url: String): ApiConfig =
    copy(docBaseUrl = Some(url))

  def withProjectsConfig(gitConfigs: ProjectsConfig): ApiConfig =
    copy(projectsConfig = gitConfigs)

  /** Projects scanned for usages only (see referenceProjectsConfigs) - e.g. the other company's
    * projects that call this company's workers. Not part of catalog or docs.
    */
  def withReferenceProjectsConfigs(configs: ProjectsConfig*): ApiConfig =
    copy(referenceProjectsConfigs = referenceProjectsConfigs ++ configs)

  def withModelerTemplateConfig(modelerTemplateConfig: ModelerTemplateConfig): ApiConfig =
    copy(modelerTemplateConfigs = modelerTemplateConfigs :+ modelerTemplateConfig)

  def addGitConfig(gitConfig: ProjectsPerGitRepoConfig): ApiConfig =
    copy(projectsConfig =
      projectsConfig.copy(perGitRepoConfigs = projectsConfig.perGitRepoConfigs :+ gitConfig)
    )

  def withJiraUrls(urls: (String, String)*): ApiConfig =
    copy(jiraUrls = urls.toMap)

  def addJiraUrl(jiraTag: String, url: String): ApiConfig =
    copy(jiraUrls = jiraUrls + (jiraTag -> url))

  def withContact(contact: Contact): ApiConfig =
    copy(contact = Some(contact))

  def refIdentShort(refIdent: String): String =
    projectsConfig.refIdentShort(refIdent, companyName)

  def refIdentShort(refIdent: String, projectName: String): String =
    projectsConfig.refIdentShort(refIdent, companyName, projectName)

  lazy val projectConfPath: os.Path = basePath / projectsConfig.projectConfPath
end ApiConfig
object ApiConfig:
  lazy val openApiPath: os.RelPath            = os.rel / "03-api" / "OpenApi.yml"
  lazy val postmanOpenApiPath: os.RelPath     = os.rel / "03-api" / "PostmanOpenApi.yml"
  lazy val openApiHtmlPath: os.RelPath        = os.rel / "03-api" / "OpenApi.html"
  lazy val postmanOpenApiHtmlPath: os.RelPath = os.rel / "03-api" / "PostmanOpenApi.html"
end ApiConfig

case class ProjectsConfig(
    // Path to your ApiProjectConf - default is os.pwd / PROJECT.conf
    projectConfPath: os.RelPath = defaultProjectConfigPath,
    // grouped configs per GitRepos - so it is possible to use projects from different Repos
    perGitRepoConfigs: Seq[ProjectsPerGitRepoConfig] = Seq.empty
):

  lazy val isConfigured: Boolean = perGitRepoConfigs.nonEmpty

  def withProjectConfPath(path: os.RelPath): ProjectsConfig =
    copy(projectConfPath = path)

  def projectCloneUrl(projectName: String): Option[String] =
    perGitRepoConfigs
      .find(_.containsProject(projectName))
      .map(_.cloneBaseUrl)

  def init(tempGitDir: os.Path, companyName: String, parallelism: Int) =
    ZIO.logInfo(s"Init Projects in $tempGitDir") *>
      ZIO.foreachPar(perGitRepoConfigs)(_.init(tempGitDir, companyName))
        .withParallelism(parallelism)
  end init

  def initProject(projectName: String, tempGitDir: os.Path, companyName: String): Unit =
    perGitRepoConfigs.foreach(_.initProject(tempGitDir, projectName, companyName))
  end initProject

  /** Is the project in one repo for all (`singleRepo`)? */
  def inSingleRepo(projectName: String): Boolean =
    perGitRepoConfigs.exists(c => c.singleRepo && c.containsProject(projectName))

  /** The company clone of a project in one repo for all, updated - nothing for a project of an own repo.
    * Only the clone: the docs export the project's folder at its tag from it.
    *
    * Once per `UpdateValidMs` per clone path and JVM: a long-lived JVM (sbt shell, a watch mode) works with
    * a clone up to 5 minutes old; the remote is the one of the clone, a changed `cloneBaseUrl` needs a new
    * clone (git-temp removed).
    */
  def updateSingleRepoClone(projectName: String, tempGitDir: os.Path, companyName: String): Unit =
    perGitRepoConfigs.find(c => c.singleRepo && c.containsProject(projectName))
      .foreach(_.updateClone(tempGitDir, companyName, CloneUpdate.CachedOrAsIs))

  def projectConfig(projectName: String): Option[ProjectConfig] =
    projectConfigs.find(_.name == projectName)

  lazy val projectConfigs: Seq[ProjectConfig] = perGitRepoConfigs.flatMap(_.projects)

  lazy val colors: Seq[(String, String)] = projectConfigs.map { project =>
    project.name -> project.color
  }

  def colorForId(refName: String, ownProjectName: String): Option[(String, String)] =
    colors.find:
      case (id, _) => refName.startsWith(id) && !refName.startsWith(ownProjectName)

  def hasProjectGroup(
      projectName: String,
      projectGroup: ProjectGroup
  ): Boolean =
    perGitRepoConfigs
      .flatMap(_.projects)
      .find(_.name == projectName)
      .exists(_.group == projectGroup)

  def refIdentShort(refIdent: String, companyId: String, projectName: String): String =
    refIdent
      .replace(s"$companyId-", "") // mycompany-myproject-myprocess -> myproject-myprocess
      .replace(
        s"${projectName.replace(s"$companyId-", "")}-",
        ""
      )                            // myproject-myprocess -> myprocess
  end refIdentShort

  // if projectName is not known
  def refIdentShort(refIdent: String, companyId: String): String =
    val projectNames = projectConfigs.map(pc => pc.name)

    projectNames.find(refIdent.startsWith)
      .map(pn =>
        refIdent.replace(s"$pn-", "") // case myCompany-myProject-myProcess
          .replace(s"$companyId-", "") // case myCompany-myProject > where no myProcess
      )
      .orElse(     // case myProject-myProcess
        projectNames.map(_.replace(s"$companyId-", ""))
          .find(refIdent.startsWith)
          .map(pn =>
            refIdent.replace(s"$pn-", "")
          )
      ).getOrElse( // or any other process
        refIdent
      )
  end refIdentShort

  def projectNameForRef(processRef: String): String =
    projectConfigs
      .find(pc => processRef.startsWith(pc.name))
      .map(_.name)
      .getOrElse("NO PROJECT FOUND")
  end projectNameForRef

end ProjectsConfig

case class ProjectsPerGitRepoConfig(
    // Base URL for the Git Repos
    // The pattern must be $cloneBaseUrl/$projectName.git
    cloneBaseUrl: String,
    // Definition of the projects
    projects: Seq[ProjectConfig],
    // if all projects are in one repo (one repo for whole company)
    singleRepo: Boolean = false
):

  /** @param retryPausesMs an own repo that cannot be cloned or pulled is tried again after each of them: with
    *                      many projects one lost connection stopped a whole release
    */
  def init(
      gitDir: os.Path,
      companyName: String,
      retryPausesMs: Seq[Long] = ProjectsPerGitRepoConfig.RetryPausesMs
  ) =
    if singleRepo then
      ZIO
        // git - not on the compute pool; init pulls every time (the cache is for the docs' many projects)
        .attemptBlocking(updateClone(gitDir, companyName, CloneUpdate.Always))
        .flatMap: _ =>
          ZIO.foreachPar(projects): project =>
            ZIO.attemptBlocking: // copying - not on the compute pool
              val gitTemp    = gitDir / s"orchescala-$companyName" / "projects" / project.name
              val projectGit = project.absGitPath(gitDir)
              println(s"Copy init $gitTemp to $projectGit")
              if os.exists(projectGit) then
                os.remove.all(projectGit)
              os.copy(gitTemp, projectGit)
            .withParallelism(DefaultEngineConfig().parallelism)
    else
      ZIO.foreachPar(projects): project =>
        ZIO.attemptBlocking: // git, and the pauses between its tries - not on the compute pool
          val gitRepo = s"$cloneBaseUrl/${project.name}.git"
          updateProject(project.absGitPath(gitDir), gitRepo, retryPausesMs = retryPausesMs)
        .withParallelism(DefaultEngineConfig().parallelism)

  /** Makes a project's checkout in git-temp - blocks (git clone/pull, copy): call it from a blocking
    * thread (`ZIO.attemptBlocking`), as DocCreator does.
    */
  def initProject(gitDir: os.Path, projectName: String, companyName: String): Unit =
    // ProjectsConfig asks every repo config - only the one with the project acts
    if singleRepo && containsProject(projectName) then
      // the same clone as init, updated once per run (also with projects in parallel), the project copied
      // from it
      val clone      = updateClone(gitDir, companyName)
      val gitTemp    = clone / "projects" / projectName
      if !os.isDir(gitTemp) then
        throw new Exception(s"$projectName is not in the company repo $clone (no projects/$projectName)")
      val projectGit = gitDir / projectName
      println(s"Copy initProject $gitTemp to $projectGit")
      if os.exists(projectGit) then
        os.remove.all(projectGit)
      os.copy(gitTemp, projectGit)
    else if !singleRepo then
      projects.find(_.name == projectName)
        .foreach: project =>
          val gitRepo = s"$cloneBaseUrl/${project.name}.git"
          updateProject(project.absGitPath(gitDir), gitRepo)
  end initProject

  /** The company clone `orchescala-<company>` (one repo for all), made or pulled - also with callers in
    * parallel (init, initProject, the docs).
    * @return the clone
    */
  def updateClone(gitDir: os.Path, companyName: String, mode: CloneUpdate = CloneUpdate.Cached): os.Path =
    val clone = gitDir / s"orchescala-$companyName"
    // a clone killed midway has a .git, but no commit - it does not serve
    def usable = Try(os.proc("git", "-C", clone.toString, "rev-parse", "--verify", "-q", "HEAD")
      .call(check = false, stdout = os.Pipe, stderr = os.Pipe).exitCode == 0).getOrElse(false)
    // gone meanwhile (git-temp wiped): made again, whatever the last update was
    val force  = mode == CloneUpdate.Always || !os.exists(clone / ".git")
    val update = Try(ProjectsPerGitRepoConfig.once(clone, force = force):
      updateProject(
        clone,
        s"$cloneBaseUrl/orchescala-$companyName.git",
        batch = mode == CloneUpdate.CachedOrAsIs,
        // the docs take the releases out of it, also when the remote cannot be reached
        withOldFiles = true
      )
    )
    update match
      case Success(_)                                                => clone
      case Failure(e) if mode == CloneUpdate.CachedOrAsIs && usable =>
        println(s"  ! $clone not updated (${e.getMessage}) - the clone as it is")
        clone
      case Failure(e)                                                => throw e

  def containsProject(projectName: String): Boolean =
    projects.exists(_.name == projectName)

  /** @param batch no prompt and a timeout (the docs: the clone's lock is held, every project of the company
    *              waits) - else on the console, as `init` always did
    * @param withOldFiles a new clone gets the files of all commits - else only those of the branch, which is
    *                     faster. Commits and tags are there, git loads an old file when it is needed
    */
  private def updateProject(
      gitProjectDir: os.Path,
      gitRepo: String,
      batch: Boolean = false,
      withOldFiles: Boolean = false,
      retryPausesMs: Seq[Long] = Seq.empty
  ): Unit =
    println(s"Git Project Dir: $gitProjectDir")
    println(s"Git Repo: $gitRepo")
    os.makeDir.all(gitProjectDir)
    def git(args: String*) =
      val proc = os.proc("git", args)
      if batch then
        proc.call(
          cwd = gitProjectDir,
          stdin = "",
          stdout = os.Inherit,
          env = ProjectsPerGitRepoConfig.BatchGitEnv,
          timeout = ProjectsPerGitRepoConfig.BatchGitTimeoutMs
        )
      else proc.callOnConsole(gitProjectDir)
    // a run that was killed can have left a half clone: git writes the index at the end of the checkout.
    // A complete clone always has it, also one without .gitignore - that is never removed
    val gitDir      = gitProjectDir / ".git"
    val isHalfClone = os.isDir(gitDir) && !os.exists(gitDir / "index")
    if isHalfClone || (!os.exists(gitDir) && !os.exists(gitProjectDir / ".gitignore")) then
      if !isHalfClone && os.list(gitProjectDir).nonEmpty then
        throw IllegalStateException(s"$gitProjectDir is no clone of $gitRepo, but has files - remove or move them.")
      // made beside its place and moved when it is complete: a run that is killed leaves no half clone there.
      // Hidden: what it leaves is no project for the usages (scanTempGitDirForUsages)
      val made = gitProjectDir / os.up / s".${gitProjectDir.last}.clone"
      val filter = Option.when(!withOldFiles)("--filter=blob:none").toSeq
      ProjectsPerGitRepoConfig.retrying(gitRepo, retryPausesMs):
        os.remove.all(made)
        git(("clone" +: filter :+ gitRepo :+ made.toString)*)
        // a new clone is on the default branch of the repo (master: the last release) - the projects are
        // worked on in develop, as every later update takes it. Asked in the clone itself: it has every
        // branch of origin. The checkout loads its files, that can fail as the clone
        if hasClonedBranch(made, "develop") then git("-C", made.toString, "checkout", "develop")
      os.remove.all(gitProjectDir) // empty or the half clone
      os.move(made, gitProjectDir)
    else
      // develop, the branch Orchescala's repos work on - a repo without it: its default branch (main, master)
      val branch = if hasRemoteBranch(gitProjectDir, "develop") then "develop" else defaultBranch(gitProjectDir)
      ProjectsPerGitRepoConfig.retrying(gitRepo, retryPausesMs):
        git("checkout", branch)
        git("pull", "origin", branch)
    end if
  end updateProject

  // only «origin has no such branch» (exit 2) counts - offline (another code) it stays develop, as before,
  // and says why, before the pull fails on the same cause
  private def hasRemoteBranch(dir: os.Path, branch: String): Boolean =
    Try(os.proc("git", "ls-remote", "--exit-code", "--heads", "origin", branch)
      .call(
        cwd = dir,
        check = false,
        stdout = os.Pipe,
        stderr = os.Pipe,
        env = ProjectsPerGitRepoConfig.BatchGitEnv,
        timeout = 60000
      )) match
      case Success(r) if r.exitCode == 2 => false
      case Success(r) if r.exitCode == 0 => true
      case other                          =>
        val why = other.fold(_.getMessage, r => r.err.text().trim)
        println(s"  ! origin of $dir not asked for '$branch' ($why) - $branch it is")
        true

  private def hasClonedBranch(dir: os.Path, branch: String): Boolean =
    Try(os.proc("git", "rev-parse", "--verify", "--quiet", s"refs/remotes/origin/$branch")
      .call(cwd = dir, check = false, stdout = os.Pipe, stderr = os.Pipe).exitCode == 0).getOrElse(false)

  private def defaultBranch(dir: os.Path): String =
    Try(os.proc("git", "symbolic-ref", "--short", "refs/remotes/origin/HEAD")
      .call(cwd = dir, stdout = os.Pipe, stderr = os.Pipe).out.text().trim.stripPrefix("origin/"))
      .toOption.filter(_.nonEmpty).getOrElse("develop")
end ProjectsPerGitRepoConfig

/** An update of a clone that failed just before - each caller its own, with the failure as its cause. */
final class CloneUpdateFailed(clone: os.Path, cause: Throwable)
    extends Exception(s"$clone could not be updated just before: ${cause.getMessage}", cause)

/** How the company clone is updated. */
enum CloneUpdate:
  /** pulled every time (init) - a failure fails */
  case Always
  /** pulled once per `UpdateValidMs` (initProject) - a failure fails */
  case Cached
  /** as Cached, but no prompt, a timeout, and a failure leaves the clone as it is, with a warning (the docs) */
  case CachedOrAsIs

object ProjectsPerGitRepoConfig:
  /** What is known of a clone's last update - replaced as a whole, never changed. */
  private final case class Updated(doneAt: Option[Long] = None, failed: Option[(Long, Throwable)] = None)
  // a ReentrantLock, not synchronized: a clone or pull would pin a virtual thread's carrier
  private final class Update:
    val lock  = ReentrantLock()
    val state = AtomicReference(Updated()) // also read without the lock (updateFailure)
  private[api] val UpdateValidMs       = 5 * 60 * 1000L
  private[api] val FailedUpdateValidMs = 30 * 1000L
  /** git without asking: a login fails at once - on the terminal and by an askpass program (an empty
    * GIT_ASKPASS: none, not core.askPass). An SSH passphrase prompt or a stalled origin ends with the
    * caller's timeout. C: git's messages in English (some are recognised).
    */
  private[orchescala] val BatchGitEnv = Map("GIT_TERMINAL_PROMPT" -> "0", "GIT_ASKPASS" -> "", "LC_ALL" -> "C")
  private val BatchGitTimeoutMs       = 5 * 60 * 1000L

  private val RetryPausesMs           = Seq(5 * 1000L, 20 * 1000L)

  /** `update`, again after each pause if it fails - the last failure is the one of the caller. */
  private[api] def retrying(gitRepo: String, pausesMs: Seq[Long])(update: => Unit): Unit =
    try update
    catch
      case NonFatal(e) if pausesMs.nonEmpty =>
        println(s"  ! $gitRepo failed (${e.getMessage}) - again in ${pausesMs.head / 1000} s")
        Thread.sleep(pausesMs.head)
        retrying(gitRepo, pausesMs.tail)(update)

  /** Why the last update of a clone failed - None if it worked or did not run (for the docs' errors). */
  def updateFailure(clone: os.Path): Option[String] =
    Option(updates.get(clone)).flatMap(_.state.get.failed.map((_, e) => Option(e.getMessage).getOrElse(e.toString)))
  private val updates = ConcurrentHashMap[os.Path, Update]()

  /** `update` of a clone once per run - a caller at the same time waits for it, then goes on. A successful
    * update counts `UpdateValidMs` (a process that runs on pulls again for its next docs run), a failed one
    * `FailedUpdateValidMs` - its callers get that failure again.
    * @param force read under the lock - e.g. the clone is gone: then it updates whatever the last time
    */
  private[api] def once(clone: os.Path, now: => Long = System.currentTimeMillis(), force: => Boolean = false)(
      update: => Unit
  ): Unit =
    val entry = updates.computeIfAbsent(clone, _ => Update())
    entry.lock.lockInterruptibly()
    try
      val start  = now // read once
      val forced = force // under the lock: a caller that waited sees what the one before did
      val known  = entry.state.get
      known.failed match
        // failed just now: the same failure, not another pull per project - a new exception per caller
        case Some((at, e)) if !forced && start - at < FailedUpdateValidMs => throw CloneUpdateFailed(clone, e)
        case _ if !forced && known.doneAt.exists(start - _ < UpdateValidMs) => ()
        case _ =>
          // from its end: a slow clone does not use up the window it opens
          try
            update
            entry.state.set(Updated(doneAt = Some(now)))
          catch
            case NonFatal(e) =>
              // a failure ends an earlier success - after its window the next caller pulls again
              entry.state.set(Updated(failed = Some(now -> e)))
              throw e
    finally entry.lock.unlock()
end ProjectsPerGitRepoConfig

case class ProjectConfig(
    // Name of the project
    name: String,
    // you can group your projects - for better overview
    group: ProjectGroup,
    // the color of your project - for better overview and visualization in the BPMN diagrams
    color: String = "#fff",
    // processType to create new BPMN diagrams - default is Camunda 7
    bpmnProcessType: BpmnProcessType = BpmnProcessType.C7()
):
  def absGitPath(gitDir: os.Path): os.Path  = gitDir / name
  def absBpmnPath(gitDir: os.Path): os.Path = absGitPath(gitDir) / bpmnProcessType.diagramPath
end ProjectConfig

case class ProjectGroup(
    name: String,
    // line color
    color: String = "purple",
    fill: String = "#ddd"
)
enum SupportedEngine:
  case C7, C8, Op
object SupportedEngine:
  given InOutCodec[SupportedEngine] = deriveEnumInOutCodec
  given ApiSchema[SupportedEngine]  = deriveApiSchema

case class ModelerTemplateConfig(
    supportedEngine: SupportedEngine = SupportedEngine.C7,
    templateRelativePath: os.RelPath = os.rel / ".camunda" / "element-templates",
    generateGeneralVariables: Boolean = true
):
  lazy val templatePath: os.Path = os.pwd / templateRelativePath

  lazy val schemaC7 =
    s"https://unpkg.com/@camunda/element-templates-json-schema@0.16.0/resources/schema.json"
  lazy val schemaC8 =
    "https://unpkg.com/@camunda/zeebe-element-templates-json-schema/resources/schema.json"
end ModelerTemplateConfig
