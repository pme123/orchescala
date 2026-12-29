package orchescala.helper.dev.company.docs

import orchescala.api.{
  ApiProjectConfig,
  DocProjectConfig,
  JiraLinks,
  ProjectConfig,
  ProjectGroup,
  ProjectsPerGitRepoConfig,
  catalogFileName
}
import orchescala.helper.dev.company.docs.site.{
  LocalSiteServer,
  ProjectRepo,
  ReleaseNotFound,
  SiteAssembler
}
import orchescala.helper.dev.publish.{SbtChild, SbtRuns, SiteWebDAV}
import orchescala.helper.util.{Helpers, PublishConfig, SbtConfig}
import os.Path

import java.time.LocalDate
import java.time.format.DateTimeFormatter
import scala.util.control.NonFatal
import scala.util.{Failure, Success, Try}

/** the idea is use Orchescala to create Company's Process documentation.
  *
  * For a Start you can create a Catalog.
  */
trait DocCreator extends DependencyCreator, Helpers:

  protected def publishConfig: Option[PublishConfig]
  protected def gitBasePath: os.Path                                           = apiConfig.tempGitDir
  protected def configs: Seq[DocProjectConfig]                                 = setupConfigs()
  protected def apiProjectConfig(projectConfigPath: os.Path): ApiProjectConfig =
    ApiProjectConfig(projectConfigPath)

  /** The port of the local preview at the end of `prepareDocs` (`http://localhost:<port>/`).
    * Override it when several companies preview on the same machine, or when an identity
    * provider has a fixed redirect URI registered for it.
    */
  protected def docsPreviewPort: Int = LocalSiteServer.defaultPort

  /** The company's folders for orch-spec and orch-ops - by convention `00-docs/testdata/spec`
    * and `00-docs/testdata/ops`. `prepareDocs` creates them, and the local preview names them on
    * the apps' start screen (`spec/folder.json`, `ops/folder.json`). A browser cannot be given a
    * folder, so it is linked once per preview port; the browser remembers it afterwards.
    */
  protected def docsSpecDir: os.Path = apiConfig.basePath / "testdata" / "spec"
  protected def docsOpsDir: os.Path  = apiConfig.basePath / "testdata" / "ops"

  lazy val projectConfigs: Seq[ProjectConfig] =
    apiConfig.projectsConfig.projectConfigs

  /** Generates the docs data (catalog, statistics, release page) and ends with the local
    * preview: the site is assembled into `00-docs/site` and served, the URL printed (the command
    * keeps running - Ctrl-C stops the server). The preview is best-effort: neither the spec
    * catalog nor the sibling companies' repos (git pull over SSH) may prevent it - a failure is
    * printed and the preview goes on with what is available (at least this company's own docs).
    * Both are only fatal in publishDocs.
    */
  def prepareDocs(): Unit =
    println(s"API Config: $apiConfig")
    apiConfig.init
    createCompanyFolders()
    generateDocsData()
    previewLocally()
  end prepareDocs

  /** The docs data of the company from its projects at their released versions: the catalog, the
    * statistics, the release page. After `apiConfig.init`.
    */
  private def generateDocsData(): Unit =
    createCatalog()
    DevStatisticsCreator(gitBasePath, apiConfig.basePath, apiConfig.companyName).create()
    createDynamicConf()
    createReleasePage()
  end generateDocsData

  private def previewLocally(): Unit =
    val docsDirs = scala.util.Try(allCompanyDocsDirs()).recover:
      case ex =>
        println(s"Sibling companies skipped (non-fatal for preview): ${ex.getMessage}")
        Seq(apiConfig.basePath)
    .get
    val site = scala.util.Try(assembleSite(docsDirs)).recover:
      case ex =>
        println(s"Spec catalog / APIs incomplete (non-fatal for preview): ${ex.getMessage}")
        siteDir
    .get
    LocalSiteServer.serve(site, docsPreviewPort, LocalSiteServer.folderHints(companyFolders))
  end previewLocally

  private def companyFolders: Seq[(String, os.Path)] = Seq("spec" -> docsSpecDir, "ops" -> docsOpsDir)

  /** Creates the company's orch-spec and orch-ops folders - first thing in `prepareDocs`, so a
    * later failing step does not leave them out. Best-effort: a folder that cannot be created is
    * printed, and the preview then names no folder for that app.
    */
  private def createCompanyFolders(): Unit =
    companyFolders.foreach: (app, dir) =>
      Try(os.makeDir.all(dir)) match
        case Success(_)  => println(s"Folder for orch-$app: $dir")
        case Failure(ex) => println(s"Folder for orch-$app not created (non-fatal): $dir - ${ex.getMessage}")

  /** Builds the documentation site (this company and its siblings, the APIs at their released
    * versions, orch-spec, orch-ops) into `00-docs/site` - what the company gateway serves - and uploads it
    * to `/site` (see SiteWebDAV). Needs Java and git only; Node.js for the spec catalog.
    */
  def publishDocs(): Unit =
    createDynamicConf()
    println(s"Releasing Docs started")
    publishConfig match
      case None         =>
        throw new IllegalStateException("No Publish Config found - nothing published.")
      case Some(config) =>
        val site = assembleSite(allCompanyDocsDirs())
        SiteWebDAV(apiConfig, config).upload(site)
  end publishDocs

  /** The options of the sbt run that publishes the docs jar (`SbtConfig.publishSbtOptions`). */
  protected def docsJarSbtOptions: Seq[String] = SbtConfig.defaultSbtOptions

  /** The sbt run of `publishDocsJar` - replaced in the tests. */
  protected def runSbt(cmd: Seq[String]): Unit = SbtChild.run(cmd)

  /** The documentation as a jar of its own, for the Orch Studio (`STUDIO_SITE_JAR`): generates the docs
    * data as `prepareDocs` does (without its preview), builds the site as `publishDocs` does - a failure
    * of the spec catalog or of a sibling company stops it - and publishes it as the module `docs` of the
    * company build, with a version of its own ([[DocsJar.version]]): into the repository of the company
    * as its other modules, or with `local` to `~/.ivy2/local`.
    *
    * Run it after a release of a project, with its version in `VERSIONS.conf` - the «Freigeben» of the
    * studio does it with the command `docs` of the project.
    */
  def publishDocsJar(local: Boolean, version: String = DocsJar.version()): Unit =
    // before the minutes of generating: a build without the module could not publish it
    val buildSbt = os.pwd / "build.sbt"
    if !os.exists(buildSbt) || !DocsJar.inBuild(os.read(buildSbt)) then
      throw new IllegalStateException(
        s"The build has no module `${DocsJar.module}` ($buildSbt) - run `./helper.scala update` first. " +
          "A build.sbt you adjusted is not updated: add the module as CompanySbtGenerator writes it."
      )
    println(s"Docs jar $version started - API Config: $apiConfig")
    apiConfig.init
    generateDocsData()
    val site = assembleSite(allCompanyDocsDirs())
    println(s"Docs jar $version: the site is built ($site) - publishing${if local then " locally" else ""}")
    runSbt(DocsJar.sbtRun(version, local, docsJarSbtOptions))
    println(s"Docs jar published: ${apiConfig.companyName}-orchescala-${DocsJar.module} $version")
  end publishDocsJar

  private def assembleSite(docsDirs: Seq[os.Path]): os.Path =
    SiteAssembler(docsDirs, gitBasePath, siteDir)
      .assemble(catalogSourceDirs(), Some(specCatalogMdPath), apiConfig.projectsConfig.colors)

  /** The sources of the spec catalog: the company project itself FIRST - its `01-domain` holds
    * the types every project shares (`ProcessCallOrigin`, `ValidationError` ...), and first means
    * they win on a name clash - then the project checkouts. `basePath` is the docs folder of the
    * company project (`00-docs`) or the project itself, whichever holds the `01-domain`.
    */
  private def catalogSourceDirs(): Seq[os.Path] =
    val company = Seq(apiConfig.basePath, apiConfig.basePath / os.up)
      .find(d => os.exists(d / "01-domain"))
    company.toSeq ++ ownProjectDirs().filterNot(company.contains)

  /** The built site: `00-docs/site` - the company gateway serves it from its classpath (the
    * `04-gateway/src/main/resources/site` symlink set by the company's `update`).
    */
  private def siteDir: os.Path = apiConfig.basePath / "site"

  protected def createCatalog(): Unit =

    val catalogs    = s"""<!-- auto generated - do not change! -->
                      |## Catalog
                      |${projectConfigs
                       .collect:
                         case pc @ ProjectConfig(projectName, _, _, _)
                             if projectName.startsWith(apiConfig.companyName) =>
                           val path = pc.absGitPath(gitBasePath) / catalogFileName
                           if os.exists(path) then
                             os.read(path)
                           else
                             s"""### $projectName
                                |Sorry there is no $path.
                                |""".stripMargin
                           end if
                       .mkString("\n")}""".stripMargin
    val catalogPath = apiConfig.basePath / "src" / "docs" / catalogFileName
    println(s"Catalog Path: $catalogPath")
    if os.exists(catalogPath) then
      os.write.over(catalogPath, catalogs)
    else
      os.write(catalogPath, catalogs, createFolders = true)
  end createCatalog

  /** `src/docs/directory.conf`: the release tag and the generation day - read by the
    * documentation app's data tool (orch-doc `tools/docs2json.ts`).
    */
  protected def createDynamicConf(): Unit =
    val table =
      s"""// auto generated - do not change!
         |release.tag = "${releaseConfig.releaseTag}"
         |created.day = "${LocalDate
          .now()
          .format(DateTimeFormatter.ofPattern("dd.MM.yyyy"))}"
         |""".stripMargin
    os.write.over(apiConfig.basePath / "src" / "docs" / "directory.conf", table)
  end createDynamicConf

  private def createReleasePage(): Unit =
    given configs: Seq[DocProjectConfig] = setupConfigs()
    val bpmnConfigs                      = configs.filter(!_.isWorker)
    val workerConfigs                    = configs.filter(_.isWorker)
    given ReleaseConfig                  = releaseConfig
    DependencyValidator().validateDependencies
    val indexGraph                       = DependencyGraphCreator().createIndex
    DependencyLinkCreator().createIndex(indexGraph)
    val dependencyGraph                  = DependencyGraphCreator().createDependencies
    DependencyLinkCreator().createDependencies(dependencyGraph)
    DependencyGraphCreator().createProjectDependencies
    val releaseNotes                     = setupReleaseNotes
    DependencyValidator().validateOrphans
    val tableFooter                      =
      "(\\*) New in this Release / (\\*\\*) Patched in this Release - check below for the details"
    val table                            =
      s"""
         |<!-- auto generated - do not change! -->
         |
         |# Release ${releaseConfig.releaseTag}
         | ${releaseConfig.releasedLabel}
         |
         |${releaseConfig.jiraReleaseUrl.map(u => s"[JIRA Release Planing]($u)").getOrElse("")}
         |
         |## Camunda Dependencies
         |
         |${
          if bpmnConfigs.size > 1 then dependencyTable(bpmnConfigs) + s"\n\n$tableFooter"
          else "No Dependencies"
        }
         |
         |## Worker Dependencies
         |
         |${
          if workerConfigs.size > 1 then dependencyTable(workerConfigs) + s"\n\n$tableFooter"
          else "No Dependencies"
        }
         |
         |$releaseNotes
         """.stripMargin

    val releasePath = apiConfig.basePath / "src" / "docs" / "release.md"
    os.write.over(releasePath, table)
  end createReleasePage

  private def setupConfigs(): Seq[DocProjectConfig] =
    val configsLines         = os.read.lines(apiConfig.basePath / "VERSIONS.conf")
    val previousConfigsLines = os.read.lines(apiConfig.basePath / "VERSIONS_PREVIOUS.conf")
    val versions             = extractVersions(configsLines)
    val previousVersions     = extractVersions(previousConfigsLines)

    // Use ZIO to run fetchConf in parallel
    import zio.*

    // one repo for all needs tar for its exports - said once, before N projects fail on it in parallel
    val inOneRepo = versions.keys.map(_.stripSuffix("-worker"))
      .exists(p => apiConfig.projectsConfig.perGitRepoConfigs.exists(c => c.singleRepo && c.containsProject(p)))
    if inOneRepo && !ProjectRepo.hasTar then
      throw new Exception("the docs of a repo for all projects need a tar with --no-same-owner and --strip-components")
    // the projects in parallel, the BPMN and worker version of one after the other (they share its folder);
    // every project to its end, then all failures together. Projects of one repo share its tag fetch
    val results = Unsafe.unsafe { implicit unsafe =>
      Runtime.default.unsafe.run(
        ZIO.foreachPar(DocCreator.byProject(versions)) { case (project, projectVersions) =>
          ZIO.foreach(projectVersions) { v =>
            // git and tar processes - not on the threads of the ZIO scheduler
            ZIO.attemptBlocking {
              val previousVersion =
                previousVersions.get(v.name).map(_._1).getOrElse(DocProjectConfig.defaultVersion)
              fetchConf(project, v.version, previousVersion, v.isWorker)
            }.either.map(v.name -> _)
          }
        }.withParallelism(apiConfig.engineConfig.parallelism)
      ).getOrThrow()
    }.flatten
    DocCreator.failureOf(results.collect { case (name, Left(e)) => name -> e }).foreach(e => throw e)

    // built from a clone that could not be pulled or fetched: said again at the end, not only in the middle
    ProjectsPerGitRepoConfig.updateFailure(companyClone).foreach: why =>
      println(s"  ! the docs are from $companyClone as it was - it could not be updated: $why")
    versions.keys.map(_.stripSuffix("-worker")).toSeq.distinct.sorted.foreach: project =>
      apiConfig.projectsConfig.projectConfig(project).map(_.absGitPath(gitBasePath)).foreach: path =>
        ProjectRepo.fetchFailure(path).foreach: why =>
          println(s"  ! the docs of $project are from the tags $path had - $why")

    // Flatten the results and filter out None values
    results.collect { case (_, Right(conf)) => conf }.flatten
  end setupConfigs

  private def extractVersions(
      versions: Seq[String]
  ): Map[String, String] =
    versions
      .filter(l => l.contains("Version") && !l.contains("\"\""))
      .map: l =>
        val projectName =
          DocCreator.projectOfVersionKey(l.trim, apiConfig.projectsConfig.projectConfigs.map(_.name))
        val regex       = """"(\d+\.\d+\.\d+(?:-\d+)?)"""".r
        val version     = regex.findFirstMatchIn(l.trim).get.group(1)
        projectName -> version
      .toMap

  private def fetchConf(
      project: String,
      version: String,
      versionPrevious: String,
      isWorker: Boolean
  ) =
    for
      projConfig <- apiConfig.projectsConfig.projectConfig(project)
      projectPath = projConfig.absGitPath(gitBasePath)
      _           = println(s"Project Git Path $projectPath / $gitBasePath")
      // one repo for all: the company clone updated, the project's folder exported at its tag;
      // else its own clone (made if not there), checked out at the tag
      singleRepo  = apiConfig.projectsConfig.inSingleRepo(project)
      _           =
        if singleRepo then apiConfig.projectsConfig.updateSingleRepoClone(project, gitBasePath, apiConfig.companyName)
      _           = if singleRepo then exportFromCompanyRepo(project, version, projectPath)
                    else checkoutOwnClone(project, version, projectPath)
    yield DocProjectConfig(
      apiProjectConfig(projectPath / apiConfig.projectsConfig.projectConfPath),
      os.read.lines(projectPath / "CHANGELOG.md"),
      versionPrevious,
      isWorker
    )

  private def companyClone = gitBasePath / s"orchescala-${apiConfig.companyName}"

  /** The project's folder of the company clone at its release tag into `projectPath`. */
  private def exportFromCompanyRepo(project: String, version: String, projectPath: os.Path): Unit =
    val exported =
      try ProjectRepo.exportRelease(gitBasePath, project, version, projectPath)
      catch
        // not found after the company clone could not be pulled: that is the cause to name
        case e: ReleaseNotFound =>
          ProjectsPerGitRepoConfig.updateFailure(companyClone).fold(throw e): why =>
            throw ReleaseNotFound(s"${e.getMessage} - the company clone was not updated: $why", e)
    exported match
      case Some(tag) => println(s"Exported $project at '$tag'")
      case None      => throw new Exception(s"$project is not in the company repo $companyClone (no projects/$project)")

  /** A project's own clone (made if not there) checked out at its release tag. */
  private def checkoutOwnClone(project: String, version: String, projectPath: os.Path): Unit =
    if !os.exists(projectPath) then apiConfig.projectsConfig.initProject(project, gitBasePath, apiConfig.companyName)
    // the tags fetched once - resolveTagRef only reads what is there then
    val fetched = fetchAllTags(projectPath)
    val tagRef  = resolveTagRef(projectPath, version, fetched)
    println(s"Checkout $project to 'tags/$tagRef'")
    try os.proc("git", "checkout", s"tags/$tagRef").callOnConsole(projectPath)
    catch
      case NonFatal(e) =>
        // only local changes are a reason for -f, which discards them (said); another failure is the error
        val changes = scala.util.Try(
          // tracked changes only - untracked files never block a checkout
          os.proc("git", "status", "--porcelain", "--untracked-files=no")
            .call(cwd = projectPath, stdout = os.Pipe).out.text().trim
        ).getOrElse("")
        if changes.isEmpty then throw e
        println(s"Checkout failed, retrying with '-f' - discarding the local changes:\n$changes")
        os.proc("git", "checkout", "-f", s"tags/$tagRef").callOnConsole(projectPath)

  /** `git fetch --all --tags` in a project's own clone - ProjectRepo.fetchTags (no prompt, no prune, the
    * failure logged), two minutes at most: a tag that is there locally still counts (resolveTagRef).
    */
  private def fetchAllTags(projectPath: os.Path): Boolean =
    // once per clone and run, as in the single repo - the BPMN and the worker version share the clone
    val fetchAll   = ProjectRepo.fetchTags(_, more = Seq("--all"), timeoutMs = 120000)
    val fetchedNow = ProjectRepo.fetchTagsOnce(projectPath, fetch = fetchAll)
    val ok         = ProjectRepo.fetchFailure(projectPath).isEmpty
    if fetchedNow && ok then println(s"  fetched the tags of $projectPath (git fetch --all --tags)")
    ok

  // Add this helper to resolve tags with/without 'v' and ensure tags are fetched.
  private def resolveTagRef(projectPath: os.Path, version: String, fetched: Boolean): String =
    val candidates = Seq(s"v$version", version)

    // check local tags first
    val localTags =
      os.proc("git", "tag", "-l")
        .call(cwd = projectPath, stdout = os.Pipe)
        .out.text().linesIterator.map(_.trim).toSet

    candidates.find(localTags.contains).getOrElse {
      // the tags were just fetched (fetchConf) - re-check against remote; origin not reachable: say so
      if !fetched then
        throw ReleaseNotFound(
          s"Tag not found in $projectPath: ${candidates.mkString(" or ")} - " +
            "fetching the tags failed, not checked on origin"
        )

      // as the fetch: no credential prompt, a minute at most; the tag names exactly (`v1.0` is not `v1.0.1`)
      val remoteTags =
        scala.util.Try(
          os.proc("git", "ls-remote", "--tags", "origin")
            .call(
              cwd = projectPath,
              stdout = os.Pipe,
              stderr = os.Pipe,
              env = ProjectsPerGitRepoConfig.BatchGitEnv,
              timeout = 60000
            )
            .out.text()
        ).getOrElse("")
          .linesIterator.map(_.split('\t').last.stripSuffix("^{}").stripPrefix("refs/tags/")).toSet

      // fetched just now and still not here: on origin it would be a tag git did not take (moved there,
      // «would clobber») - said clearly, not left to an opaque failing checkout
      candidates.find(remoteTags.contains) match
        case Some(tag) =>
          throw ReleaseNotFound(
            s"Tag $tag is on origin but not in $projectPath after the fetch - moved there? (see above)"
          )
        case None      => throw ReleaseNotFound(s"Tag not found: ${candidates.mkString(" or ")}")
    }
  end resolveTagRef

  private def dependencyTable(configs: Seq[DocProjectConfig]) =

    val filteredConfigs =
      configs
        .filter(c =>
          configs.exists(c2 =>
            c.projectName != c2.projectName && c2.dependencies.exists(d =>
              d.projectName == c.projectName
            )
          ) // && c.version.matches(d.version)) )
        )
        .sortBy(_.projectName)

    "| **Package** | **Version** | Previous Version " +
      filteredConfigs
        .map(c => s"**${c.projectName}** ${c.projectVersion}")
        .mkString("| ", " | ", " |") +
      "\n||----| :----:  | :----:  " + filteredConfigs
        .map(_ => s":----:")
        .mkString("| ", " | ", " |\n") +
      configs
        .sortBy(_.projectName)
        .map { c =>
          val (name, version, versionPrevious) =
            c match
              case _ if c.isNew     =>
                (s"[${c.projectName}]*", s"**${c.projectVersion}**", s"${c.versionPrevious}")
              case _ if c.isPatched =>
                (s"[${c.projectName}]**", s"_${c.projectVersion}_", s"${c.versionPrevious}")
              case _                =>
                (s"${c.projectName}", s"${c.projectVersion}", s"${c.versionPrevious}")

          s"|| **$name** | $version | $versionPrevious " +
            filteredConfigs
              .map(DocCreator.dependencyCell(c, _))
              .mkString("| ", " | ", " |")
        }
        .mkString("\n")
  end dependencyTable

  private def setupReleaseNotes(using configs: Seq[DocProjectConfig]): String =
    val mergeConfigs = configs
      .foldLeft(Seq.empty[DocProjectConfig]):
        case (result, c) =>
          result
            .find(_.projectName == c.projectName)
            .map: mc =>
              val previousVersion = // get the highest previous version
                if mc.versionPreviousConf.isHigherThan(c.versionPreviousConf)
                then
                  mc.versionPreviousConf.toString
                else
                  c.versionPreviousConf.toString

              val config = // get the highest version
                if mc.projectVersion.isHigherThan(c.projectVersion)
                then
                  mc
                else c
              result.filterNot(_.projectName == c.projectName) :+
                config.copy(versionPrevious = previousVersion)
            .getOrElse(result :+ c)
      .filter(c => c.isNew || c.isPatched) // take only the new or patched ones

    val projectChangelogs = mergeConfigs
      .sortBy(_.projectName)
      .map(c =>
        s"""
           |## [${c.projectName}](${
            if c.companyName == apiConfig.companyName then s".." else s"../../${c.companyName}"
          }/${c.projectName}/OpenApi.html")
           |${extractChangelog(c)}
           |""".stripMargin
      )
      .mkString("\n")
    s"""
       |# Release Notes
       |# DRAFT!!!
       |
       |_Automatically gathered from the project's Change Logs and manually adjusted.
       |Please check the project _CHANGELOG_ for more details._
       |
       |${releaseConfig.releaseNotes}
       |
       |${projectChangelogs}
       |
       |""".stripMargin
  end setupReleaseNotes

  private def extractChangelog(conf: DocProjectConfig) =
    val versionRegex = "## \\d+\\.\\d+\\.\\d+.+"
    val groups       = ChangeLogGroup.values

    val changeLogEntries = conf.changelog
      // start with the release version
      .dropWhile(!_.trim.startsWith(s"## ${conf.projectVersion}"))
      // take only to the ones that belong to this version
      .takeWhile(!_.trim.startsWith(s"## ${conf.versionPrevious}"))
      // remove all version titles
      .filterNot(_.matches(versionRegex))
      // remove empty lines
      .filter(_.trim.nonEmpty)
      // group
      .foldLeft((Seq.empty[ChangeLogEntry], ChangeLogGroup.Changed)) {
        case ((entries, activeGroup), line) =>
          line match
            case l if l.startsWith("### ") => // group
              val group = groups.map(_.toString).toSeq.findLast(_ == l.drop(4).trim)
                .map(ChangeLogGroup.valueOf).getOrElse(ChangeLogGroup.Other)
              (entries, group)
            case l                         =>
              val newEntry = JiraLinks.changelogTicket(l, apiConfig.jiraUrls) match
                case Some(jiraTicket -> text) =>
                  ChangeLogEntry(activeGroup, s"- $text", Some(jiraTicket))
                case None                     => ChangeLogEntry(activeGroup, l)
              (entries :+ newEntry, activeGroup)
      }
      ._1

    val preparedGroups = groups
      // take only the groups that have entries
      .filter(g => changeLogEntries.exists(_.group == g))
      .foldLeft(Map.empty[ChangeLogGroup, Map[String, Seq[String]]]) {
        case (result, group) =>
          // get the new entries for a group - group it by ticket
          val newEntries =
            changeLogEntries.filter(_.group == group).groupBy(_.ticket).map {
              case k -> v => k.getOrElse("Other") -> v.map(_.text)
            }
          if groups.take(3).contains(group) then // for Added, Changed, Fixed -> merge tickets
            val existingResult = newEntries.foldLeft(result) {
              case (result, (ticket, texts)) =>
                (result.view.mapValues { rTickets =>
                  rTickets.map {
                    case rT -> rTexts if rT == ticket =>
                      rT -> (rTexts ++ texts)
                    case rT -> rTexts                 =>
                      rT -> rTexts
                  }
                }.toMap)

            }
            // only take new entries that were not merged
            val filteredNew    = newEntries.filter { case t -> _ =>
              !existingResult.values.flatten.exists(_._1 == t)
            }

            existingResult + (group -> filteredNew)
          else
            result + (group -> newEntries)
          end if
      }
      .filter(g => g._2.nonEmpty) // remove if there are no new entries

    preparedGroups
      .map { case k -> v =>
        s"""### $k
           |${v.toSeq
            .sortBy(_._1)
            .map { case ticket -> entries =>
              s"""
                 |**${JiraLinks.link(ticket, apiConfig.jiraUrls)}**
                 |
                 |${entries.mkString("\n")}
                 |""".stripMargin
            }
            .mkString("\n")}
           |""".stripMargin
      }
      .mkString("\n")
  end extractChangelog

  /** Discovers sibling company-orchescala repos and clones/pulls them into gitBasePath - the
    * site is one for all companies, so their `00-docs` are assembled alongside this one's.
    */
  private def otherCompanyRepos(): Seq[(String, os.Path)] =
    val otherGroups: Seq[(String, String)] =
      apiConfig.projectsConfig
        .perGitRepoConfigs
        .flatMap: pc =>
          pc.projects.map(_.name)
            .map(_.split("-").head)
            .distinct
            .filterNot(_ == apiConfig.companyName)
            .map(_ -> pc.cloneBaseUrl)
    otherGroups.map:
      case (group, baseUrl) =>
        val repoDir = gitBasePath / s"$group-orchescala"
        if !os.exists(repoDir) then
          os.proc("git", "clone", s"$baseUrl/$group-orchescala.git", repoDir)
            .callOnConsole(gitBasePath)
        else
          os.proc("git", "checkout", "develop").callOnConsole(repoDir)
          os.proc("git", "pull", "origin", "develop").callOnConsole(repoDir)
        end if
        group -> repoDir
  end otherCompanyRepos

  /** This company's `00-docs` plus every sibling company's - what the orch-doc preview needs to
    * assemble a complete, multi-company site (matching a plain local `npm run site`).
    */
  private def allCompanyDocsDirs(): Seq[os.Path] =
    apiConfig.basePath +: otherCompanyRepos().map { case (_, repoDir) => repoDir / "00-docs" }

  /** The generated `catalog.md` (createCatalog) - its links name every process, worker, … of
    * this company; orch-spec reads the call activities from it. Missing is fine
    * (generateSpecCatalog skips it).
    */
  private def specCatalogMdPath: os.Path =
    apiConfig.basePath / "src" / "docs" / catalogFileName

  /** Every project this company's config lists, checked out - governance: only what
    * projectsConfig lists goes into the orch-spec catalog, not everything ever cloned into
    * gitBasePath (which also holds orphaned/unreleased checkouts and, via pullOtherProjects,
    * entire sibling companies' doc sites). No name-prefix filter: projectsConfig can and does
    * deliberately list projects from another company's namespace as real dependencies (e.g.
    * globex's config lists initech-core-banking directly, same repo, same list, not through the
    * separate sibling-company mechanism) - excluding those would silently drop catalog entries
    * (services, classes) that this company's own processes actually depend on.
    * prepareDocs()'s fetchConf already checks each one out at its released tag (VERSIONS.conf),
    * so this always reflects what's actually released, never an unreleased working tree.
    */
  private def ownProjectDirs(): Seq[os.Path] =
    projectConfigs
      .map(_.absGitPath(gitBasePath))
      .filter(os.exists)

  private enum ChangeLogGroup:
    case Added, Changed, Fixed, Deprecated, Removed, Security, Other

  private case class ChangeLogEntry(
      group: ChangeLogGroup = ChangeLogGroup.Changed,
      text: String,
      ticket: Option[String] = None
  )

end DocCreator

object DocCreator:

  /** The project of a VERSIONS.conf key: `acmeShopWorkerVersion` → `acme-shop-worker`. A project
    * whose name is not dashed lower case (`z9nai-finnovaNeoIs`, the name of its repo) is the
    * configured one with the same letters - else it would be left out of the docs without a word.
    */
  def projectOfVersionKey(key: String, projectNames: Seq[String]): String =
    val dashed   = key
      .split("(?<!(^|[A-Z]))(?=[A-Z])|(?<!^)(?=[A-Z][a-z])")
      .map(_.toLowerCase)
      .takeWhile(!_.startsWith("version"))
      .mkString("-")
    val isWorker = dashed.endsWith("-worker")
    val project  = dashed.stripSuffix("-worker")
    def letters(name: String) = name.replace("-", "").toLowerCase
    val name     = projectNames.find(_ == project)
      .orElse(projectNames.find(n => letters(n) == letters(project)))
      .getOrElse(project)
    if isWorker then s"$name-worker" else name
  end projectOfVersionKey

  /** A version of VERSIONS.conf: `democompany-customer-worker` → the worker of `democompany-customer`. */
  case class ProjectVersion(name: String, version: String):
    def isWorker: Boolean = name.endsWith("-worker")
    def project: String   = name.stripSuffix("-worker")

  /** The error of a run whose versions failed - None if none did. Only releases missing: a
    * ReleaseNotFound, else an Exception; the first (other) error is the cause, all others suppressed.
    */
  def failureOf(failures: Seq[(String, Throwable)]): Option[Throwable] =
    Option.when(failures.nonEmpty):
      val msg    = s"The docs of ${failures.size} version(s) could not be prepared:\n  " +
        failures.map((name, e) => s"$name: ${e.getMessage}").mkString("\n  ")
      val errors = failures.map(_._2)
      val cause  = errors.find(!_.isInstanceOf[ReleaseNotFound]).getOrElse(errors.head)
      val e      =
        if cause.isInstanceOf[ReleaseNotFound] then ReleaseNotFound(msg, cause) else new Exception(msg, cause)
      errors.filterNot(_ eq cause).foreach(e.addSuppressed) // the others kept, with their traces
      e

  /** The cell of a release table: what `pkg` uses of `dep` - empty if it does not depend on it. The
    * dependency's version in this release (VERSIONS.conf) if `pkg` declares its minor, else the minor
    * it declares (`2.30.*`), which the page marks as not in the release. A worker takes the newest
    * version of its dependencies - always the release's.
    */
  def dependencyCell(pkg: DocProjectConfig, dep: DocProjectConfig): String =
    pkg.dependencies
      .find(_.projectName == dep.projectName)
      .map: d =>
        if pkg.isWorker || d.minorVersion == dep.minorVersion then dep.version
        else s"${d.minorVersion}.*"
      .getOrElse("")

  /** The versions per project - its BPMN and its worker version share the project's folder: one after
    * the other (setupConfigs runs the projects in parallel, the versions of one in this order).
    */
  def byProject(versions: Map[String, String]): Seq[(String, Seq[ProjectVersion])] =
    versions.toSeq.map(ProjectVersion(_, _)).groupBy(_.project).toSeq.sortBy(_._1)
      .map((project, vs) => project -> vs.sortBy(_.isWorker))
end DocCreator
