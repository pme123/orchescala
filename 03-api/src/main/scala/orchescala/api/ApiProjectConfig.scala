package orchescala.api

import com.typesafe.config.ConfigFactory
import orchescala.domain.BpmnProcessType

import scala.jdk.CollectionConverters.*

final case class ApiProjectConfig(
    projectName: String,
    projectVersion: VersionConfig,
    subProjects: Seq[String],
    dependencies: Seq[DependencyConfig],
    // additional dependencies for the worker module only
    workerDependencies: Seq[DependencyConfig],
    modules: Seq[ModuleType],
    // the engine of this project (`engineType: C7 | C8 | Op`) - None: the company's default
    engineType: Option[BpmnProcessType]
):
  lazy val companyName: String = projectName.split("-").head
  lazy val allDependencies: Seq[DependencyConfig] = (dependencies ++ workerDependencies).distinct
end ApiProjectConfig

object ApiProjectConfig:

  def init(projectName: String, newPackageFile: os.Path = os.pwd / defaultProjectConfigPath) =
    if !os.exists(newPackageFile)
    then
      println(s"Created initial $newPackageFile")
      os.makeDir.all(newPackageFile / os.up)
      os.write(
        newPackageFile,
        s"""
           |projectName: $projectName
           |projectVersion: ${DocProjectConfig.defaultVersion}
           |subProjects: [
           |  // subProject1
           |  // subProject2
           |]
           |dependencies: [
           |  // example-helper
           |  // example-accounts
           |]
           |// dependecies only for the worker module
           |workerDependencies: [
           |  // example-worker
           |]
           |
           |modules: [${ModuleType.projectModules.mkString(", ")}]
           |
           |// the engine of this project: C7 | C8 | Op - without it the company's default
           |// engineType: C8
           |""".stripMargin
      )
    end if
    apply(newPackageFile)
  end init

  def apply(projectConfigPath: os.Path = os.pwd / defaultProjectConfigPath): ApiProjectConfig =
    val projectConfig      = ConfigFactory.parseFile(projectConfigPath.toIO)
    val projectName        = projectConfig.getString("projectName")
    val projectVersion     = projectConfig.getString("projectVersion")
    val subProjects        = projectConfig.getStringList("subProjects").asScala.toSeq
    val modules            =
      if projectConfig.hasPath("modules") then
        projectConfig.getStringList("modules")
          .asScala.toSeq.map(ModuleType.valueOf)
      else ModuleType.projectModules
    val dependencies       =
      projectConfig.getStringList("dependencies").asScala.map(DependencyConfig.apply).toSeq
    val workerDependencies =
      if projectConfig.hasPath("workerDependencies") then
        projectConfig.getStringList("workerDependencies").asScala.map(DependencyConfig.apply).toSeq
      else Seq.empty
    val engineType         =
      Option.when(projectConfig.hasPath("engineType")):
        try BpmnProcessType.fromEngineType(projectConfig.getString("engineType"))
        catch
          case e: IllegalArgumentException =>
            throw IllegalArgumentException(s"$projectConfigPath: ${e.getMessage}", e)

    ApiProjectConfig(
      projectName,
      VersionConfig(projectVersion),
      subProjects,
      dependencies,
      workerDependencies,
      modules,
      engineType
    )
  end apply

  /** without `engineType` (the company's default) - as before it existed */
  def apply(
      projectName: String,
      projectVersion: VersionConfig,
      subProjects: Seq[String],
      dependencies: Seq[DependencyConfig],
      workerDependencies: Seq[DependencyConfig],
      modules: Seq[ModuleType]
  ): ApiProjectConfig =
    new ApiProjectConfig(
      projectName,
      projectVersion,
      subProjects,
      dependencies,
      workerDependencies,
      modules,
      engineType = None
    )

  /** the config of a company project - it has no PROJECT.conf and wraps every module */
  def apply(projectName: String, projectVersion: String): ApiProjectConfig =
    ApiProjectConfig(
      projectName = projectName,
      projectVersion = VersionConfig(projectVersion),
      subProjects = Seq.empty,
      dependencies = Seq.empty,
      workerDependencies = Seq.empty,
      modules = ModuleType.companyModules
    )
end ApiProjectConfig

/** A version of a project:
  *   - `1.2.3`: a release
  *   - `1.2.3-SNAPSHOT`
  *   - `1.2.3-1`: the first security patch of the release `1.2.3` - higher than `1.2.3`, lower than
  *     `1.2.4` (Coursier and Maven order them the same way)
  */
case class VersionConfig(
    major: Int,
    minor: Int,
    patch: Int,
    isSnapshot: Boolean = false,
    securityPatch: Option[Int] = None
):
  def isMajor(version: VersionConfig): Boolean =
    major != version.major

  def isMinor(version: VersionConfig): Boolean =
    major == version.major && minor != version.minor

  def isPatch(version: VersionConfig): Boolean =
    major == version.major && minor == version.minor &&
      (patch != version.patch || securityPatch != version.securityPatch)

  lazy val minorVersion: String = s"$major.$minor"
  lazy val versionAsInt: Int    =
    major * 100000 + minor * 1000 + patch

  /** The release this is a security patch of (`1.2.3-1` -> `1.2.3`) - a release is its own. */
  lazy val release: VersionConfig = copy(securityPatch = None)

  override def toString: String                    =
    s"$minorVersion.$patch${securityPatch.map(n => s"-$n").mkString}${if isSnapshot then "-SNAPSHOT" else ""}"
  def isHigherThan(config: VersionConfig): Boolean =
    VersionConfig.ordering.gt(this, config)
end VersionConfig

object VersionConfig:
  private val Version = """(\d+)\.(\d+)\.(\d+)(?:-(?:(SNAPSHOT)|([1-9]\d*)))?""".r

  /** By the numbers - a SNAPSHOT is as high as its release. */
  given ordering: Ordering[VersionConfig] =
    Ordering.by(v => (v.major, v.minor, v.patch, v.securityPatch.getOrElse(0)))

  def apply(version: String): VersionConfig =
    parse(version).getOrElse:
      throw IllegalArgumentException(
        s"'$version' is no version - expected e.g. 1.2.3, 1.2.3-SNAPSHOT or 1.2.3-1 (a security patch)."
      )

  /** None if it has another format. */
  def parse(version: String): Option[VersionConfig] =
    version match
      case Version(major, minor, patch, snapshot, security) =>
        for
          ma <- major.toIntOption
          mi <- minor.toIntOption
          pa <- patch.toIntOption
          se <- Option(security).fold(Some(None))(_.toIntOption.map(Some(_)))
        yield VersionConfig(ma, mi, pa, isSnapshot = snapshot != null, securityPatch = se)
      case _                                                => None
end VersionConfig

final case class DependencyConfig(
    projectName: String,
    projectVersion: VersionConfig
):
  lazy val minorVersion: String = projectVersion.minorVersion
  lazy val companyName: String  = projectName.split("-").head
  lazy val fullName             = s"$companyName:$projectName:$projectVersion"
  lazy val projectPackage       = s"${projectName.split("-").mkString(".")}"

  def equalTo(packageConf: DocProjectConfig): Boolean =
    packageConf.companyName == companyName && packageConf.projectName == projectName && packageConf.minorVersion == projectVersion.minorVersion
end DependencyConfig

object DependencyConfig:
  def apply(projectName: String): DependencyConfig =
    val lastVersion = VersionHelper.repoSearch(projectName)
    DependencyConfig(projectName, VersionConfig(lastVersion))

end DependencyConfig
