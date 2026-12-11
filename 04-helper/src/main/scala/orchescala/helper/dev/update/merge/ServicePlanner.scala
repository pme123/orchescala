package orchescala.helper.dev.update.merge

import orchescala.helper.dev.update.*

/** Decides which files a service collection or a service orchestration of the export gives in the
  * project - the logic of «processFromSpec» for services, without writing or printing anything.
  *
  * Per API of the export (`client.v1`, `crm.v2`): in the domain the super trait, one ServiceTask
  * (or CustomTask of an orchestration) per service and the types of the API (`schema/`) - merged
  * like the domain classes of a process; in the worker module `serviceBasePath` and one worker
  * per service - a skeleton for the developer: created once, then 3-way. The workers of an API
  * go into the `WorkerApp` (`clientV1Workers`), its services as a group into the API
  * documentation (`clientV1Api`).
  *
  * A nested API (`clientMaster.naturalPersons`) gets its levels as directories; the classes the
  * APIs of a level share come in `clientMaster/schema/` - merged like the domain classes.
  */
case class ServicePlanner(project: os.Path)(using config: DevConfig):

  /** @throws IllegalArgumentException if the export has no domain classes or is of another project */
  def plan(e: ServicesExport): ProcessFiles =
    val notes                      = Seq.newBuilder[String]
    val files                      = OrchSpecExport.parse(e.scala)
    val (workerFiles, domainAll)   = files.partition(_.path.segments.headOption.exists(_.endsWith("worker")))
    // the tests of the domain (`01-domain/src/test/…/GetClientMarshallingTest.scala`) - next to the classes, in the test sources
    val (domainTestFiles, domainFiles) = domainAll.partition(ServicePlanner.sourceSet(_) == "test")
    val domainTestsByApi           = domainTestFiles.groupBy(f => apiAndVersion(packageOf(f.path / os.up), "domain"))
    if domainFiles.isEmpty then
      throw IllegalArgumentException("No service classes in the export - nothing to create.")
    // the base paths of the project and of the levels of nested APIs (`worker/clientMaster/exports.scala`)
    // - not in an API: next to the workers, created once
    val (baseFiles, apiWorkerFiles) = workerFiles.partition(f => !ServicePlanner.Version.matches((f.path / os.up).last))
    val workersByApi               = apiWorkerFiles.groupBy(f => apiAndVersion(packageOf(f.path / os.up), "worker"))
    // the classes the APIs of a level share (`clientMaster/schema/`) - no API of their own
    val (sharedFiles, apiOrRoot)   = domainFiles.partition(f => ServicePlanner.isSharedSchema(f.path / os.up))
    // what the domain of the project shares (`domain/exports.scala` with `etagHeaderMock`) - no API:
    // created once
    val (rootFiles, apiFiles)      = apiOrRoot.partition(f => packageOf(f.path / os.up) == s"${config.projectPackage}.domain")

    val perApi = apiFiles.groupBy(ServicePlanner.apiDir).toSeq.sortBy(_._1.toString).map:
      (exportDomainDir, apiFiles) =>
        val (apiName, versionNr) = apiAndVersion(packageOf(exportDomainDir), "domain")
        val version              = Some(versionNr)
        val domainDir            =
          if apiName.contains('.') then domainRoot / ServicePlanner.levels(apiName) / version.versionPath
          else BpmnGenerator().domainRel(apiName, version)
        val domain               = apiFiles.map: file =>
          GeneratedFile(domainDir / file.path.relativeTo(exportDomainDir), FileKind.Export, file.content)
        val domainTests          = domainTestsByApi.getOrElse(apiName -> versionNr, Seq.empty).map: file =>
          GeneratedFile(ServicePlanner.inTests(domainDir) / file.path.last, FileKind.Export, file.content)
        val ofApi                = workersByApi.getOrElse(apiName -> versionNr, Seq.empty)
        // the worker in the main sources, its test (`03-worker/src/test/…`) in the test sources
        def workerDir(file: OrchSpecFile) =
          ModuleConfig.workerModule.packagePath(config.projectPath, mainOrTest = ServicePlanner.sourceSet(file)) /
            ServicePlanner.levels(apiName) / version.versionPath
        val workers              = ofApi.map: file =>
          GeneratedFile(workerDir(file) / file.path.last, FileKind.Scaffold, file.content)
        val workerNames          = ofApi.map(_.path.last.stripSuffix(".scala")).filter(_.endsWith("Worker"))
        (domain ++ domainTests ++ workers, ServicePlanner.registrations(apiName, versionNr, workerNames))

    // the project's own `schema` (`domain/schema/TypeMappers.scala`) has no level
    val shared = sharedFiles.map: file =>
      val level = levelOf(packageOf(file.path / os.up / os.up))
      val dir   = if level.isEmpty then domainRoot else domainRoot / ServicePlanner.levels(level)
      GeneratedFile(dir / "schema" / file.path.last, FileKind.Export, file.content)

    // workers of an API without domain classes in the export - nothing to put them next to
    val apis = apiFiles.map(f => apiAndVersion(packageOf(ServicePlanner.apiDir(f)), "domain")).toSet
    for (api, version) <- workersByApi.keySet.toSeq.sorted if !apis.contains(api -> version) do
      notes += s"WARNING: workers of $api.v$version without its domain in the export - not created."

    val bases = baseFiles.map: file =>
      val levels = workerLevelOf(packageOf(file.path / os.up))
      GeneratedFile(ModuleConfig.workerModule.packagePath(config.projectPath) / levels / file.path.last, FileKind.Scaffold, file.content)

    // what the project defines already - in a sub module of its domain (`01-domain/_base/…/exports.scala`):
    // a second definition would not compile
    // - the file comes without them, or not at all when nothing is left
    val domainBases = rootFiles.flatMap: file =>
      val target  = domainRoot / file.path.last
      val defined = ServicePlanner.topLevelNames(file.content).filter(definedInDomain(target))
      val rest    = ServicePlanner.without(file.content, defined.toSet)
      if defined.nonEmpty then
        notes += s"${file.path.last} of the domain: ${defined.mkString(", ")} left out - the project defines ${if defined.size == 1 then "it" else "them"} already."
      Option.when(ServicePlanner.topLevelNames(rest).nonEmpty)(GeneratedFile(target, FileKind.Scaffold, rest))

    ProcessFiles(perApi.flatMap(_._1) ++ shared ++ domainBases ++ bases, perApi.flatMap(_._2), notes.result())
  end plan

  private def domainRoot: os.RelPath = ModuleConfig.domainModule.packagePath(config.projectPath)

  // the top-level definitions of the project's domain package - in all source files of the
  // domain module but the one the export writes
  private lazy val domainDefinitions: Seq[(os.RelPath, Set[String])] =
    val module = project / domainRoot.segments.head
    val pkg    = s"package ${config.projectPackage}.domain"
    if !os.isDir(module) then Seq.empty
    else
      os.walk(module, skip = p => p.last == "target" || p.last.startsWith("."))
        .filter(p => p.ext == "scala" && os.isFile(p))
        .flatMap: p =>
          val content = os.read(p)
          Option.when(content.linesIterator.exists(_.trim == pkg))(p.relativeTo(project) -> ServicePlanner.topLevelNames(content).toSet)

  private def definedInDomain(target: os.RelPath)(name: String): Boolean =
    domainDefinitions.exists((file, names) => file != target && names.contains(name))

  private def packageOf(dir: os.RelPath): String =
    dir.segments.dropWhile(_ != "scala").drop(1).mkString(".")

  private def notOfProject(pkg: String, expected: String) =
    IllegalArgumentException(
      s"""The package of the export '$pkg' does not belong to this project.
         |Expected: ${config.projectPackage}.$expected
         |Check company and project of the services in Orch Spec.""".stripMargin
    )

  // `<projectPackage>.<module>.<api>.v<version>` - the package Orch Spec derives from the API;
  // a nested API has its levels: `<projectPackage>.domain.clientMaster.naturalPersons.v1`
  private def apiAndVersion(pkg: String, module: String): (String, Int) =
    val Expected = s"""${java.util.regex.Pattern.quote(config.projectPackage)}\\.$module\\.(\\w+(?:\\.\\w+)*)\\.v(\\d+)""".r
    pkg match
      case Expected(api, version) => api -> version.toInt
      case other                  => throw notOfProject(other, s"$module.<api>.v<version>")
  end apiAndVersion

  // `<projectPackage>.worker` or `<projectPackage>.worker.clientMaster` - the project or a level: its directories
  private def workerLevelOf(pkg: String): os.RelPath =
    val root = s"${config.projectPackage}.worker"
    if pkg == root then os.rel
    else if pkg.startsWith(s"$root.") then ServicePlanner.levels(pkg.stripPrefix(s"$root."))
    else throw notOfProject(pkg, "worker.<level>")
  end workerLevelOf

  // `<projectPackage>.domain.clientMaster` - a level of nested APIs; `<projectPackage>.domain` the project (empty)
  private def levelOf(pkg: String): String =
    val Expected = s"""${java.util.regex.Pattern.quote(config.projectPackage)}\\.domain\\.(\\w+(?:\\.\\w+)*)""".r
    pkg match
      case p if p == s"${config.projectPackage}.domain" => ""
      case Expected(level)                              => level
      case other                                        => throw notOfProject(other, "domain.<level>.schema")
  end levelOf

end ServicePlanner

object ServicePlanner:

  /** The directory of an API - its types are one level below, in `schema/`. */
  private[merge] def apiDir(file: OrchSpecFile): os.RelPath =
    val dir = file.path / os.up
    if dir.last == "schema" then dir / os.up else dir

  private[merge] val Version = "v\\d+".r

  private val TopLevel =
    """(?:(?:private|protected|final|lazy|inline|transparent|opaque|sealed|abstract|case)\s+)*(?:val|def|var|given|type|object|class|trait|enum)\s+(\w+).*""".r

  /** What a file defines without indent - what its package defines: `val`, `def`, a named `given`,
    * `type`, `object`, `class`, `trait` and `enum`.
    */
  private[merge] def topLevelNames(content: String): Seq[String] =
    content.linesIterator.collect { case TopLevel(name) => name }.toSeq

  /** The file without the top-level definitions `names` - each with its doc comment, the indented
    * lines of its body and what closes it (`)`, `}`, `end X`).
    */
  private[merge] def without(content: String, names: Set[String]): String =
    if names.isEmpty then content
    else
      val lines = content.split("\n", -1).toSeq
      def inBody(l: String)  = l.trim.nonEmpty && (l.startsWith(" ") || l.startsWith(")") || l.startsWith("}") || l.startsWith("end "))
      val drop  = lines.indices.filter(i => lines(i) match { case TopLevel(name) => names(name); case _ => false }).flatMap: at =>
        // the comment lines right above, the body below, one blank line after
        val from  = (at - 1 to 0 by -1).takeWhile(i => Seq("/**", "*", "//", "@").exists(lines(i).trim.startsWith)).lastOption.getOrElse(at)
        val body  = (at + 1 until lines.size).takeWhile(i => inBody(lines(i))).lastOption.getOrElse(at)
        val until = if lines.lift(body + 1).exists(_.isBlank) then body + 1 else body
        from to until
      lines.indices.filterNot(drop.toSet).map(lines).mkString("\n")

  /** `main` or `test` - `03-worker/src/test/scala/…/GetClientWorkerTest.scala` is a test: the segment after `src`. */
  private[merge] def sourceSet(file: OrchSpecFile): String =
    val segments = file.path.segments
    if segments.lift(segments.indexOf("src") + 1).contains("test") && segments.contains("src") then "test" else "main"

  /** `01-domain/src/main/scala/…` → `01-domain/src/test/scala/…` - the same package in the test sources. */
  private[merge] def inTests(dir: os.RelPath): os.RelPath =
    val segments = dir.segments
    val at       = segments.indexOf("src")
    if at >= 0 && segments.lift(at + 1).contains("main") then os.RelPath(segments.updated(at + 1, "test").mkString("/"))
    else dir

  /** `clientMaster/schema` - the shared classes of a level: a `schema/` not inside a version. */
  private[merge] def isSharedSchema(dir: os.RelPath): Boolean =
    dir.last == "schema" && !Version.matches((dir / os.up).last)

  /** `clientMaster.naturalPersons` → `clientMaster/naturalPersons` */
  private[merge] def levels(api: String): os.RelPath = os.RelPath(api.split('.').mkString("/"))

  /** The block of an API in the `WorkerApp` and its group in the API documentation - the super
    * trait names them (`clientV1`, `ClientV1`). A collection and an orchestration of the same API
    * give the same blocks; the merge joins their entries.
    */
  def registrations(apiName: String, versionNr: Int, workers: Seq[String])(using config: DevConfig): Seq[Registration] =
    val versionPackage = Some(versionNr).versionPackage
    val versionTag     = s"V$versionNr"
    // a nested API is named by its last part, as its super trait (`naturalPersonsV1`)
    val name           = apiName.split('.').last
    val block          = s"$name$versionTag"
    val group          = s"${name.head.toUpper}${name.tail}$versionTag"
    val services       = workers.map(_.stripSuffix("Worker"))
    Seq(
      Registration(
        ModuleConfig.workerModule.packagePath(config.projectPath) / "WorkerApp.scala",
        OrchSpecRegistration(
          "WorkerApp",
          "workers(",
          s"${block}Workers",
          workers.map(w => s"$w()"),
          entries =>
            s"""  private lazy val ${block}Workers =
               |    import ${config.projectPackage}.worker.$apiName$versionPackage.*
               |    Seq(
               |${entries.map(e => s"      $e,").mkString("\n")}
               |    )
               |  end ${block}Workers""".stripMargin,
          Some(s"${config.projectPackage}.worker.$apiName$versionPackage")
        )
      ),
      Registration(
        ModuleConfig.apiModule.packagePath(config.projectPath) / "ApiProjectCreator.scala",
        OrchSpecRegistration(
          "ApiProjectCreator",
          "document(",
          s"${block}Api",
          services.map(s => s"$s.example"),
          entries =>
            s"""  private lazy val ${block}Api =
               |    import ${config.projectPackage}.domain.$apiName$versionPackage.*
               |    group("$group")(
               |${entries.map(e => s"      $e,").mkString("\n")}
               |    )
               |  end ${block}Api""".stripMargin
        )
      )
    )
  end registrations

end ServicePlanner
