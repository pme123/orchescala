package orchescala.helper.util

import orchescala.BuildInfo
import orchescala.engine.config.{ReposConfig, SbtCode}

case class SbtConfig(
    // sbt settings for publishing
    reposConfig: ReposConfig = ReposConfig.dummyRepos,
    // further sbt settings of the docker images of the workers, after the repository and the base
    // image - e.g. `dockerEntrypoint := Seq(...)` of a base image with its own entrypoint script
    dockerSettings: Seq[String] = Seq.empty,
    // the gateway is a docker image only with these: further sbt settings of its image (as
    // `dockerSettings`) - Some(Seq.empty) for a gateway image with the repository and base image only
    dockerGatewaySettings: Option[Seq[String]] = None,
    // the registry the docker images are pushed to - empty: the one of sbt-native-packager.
    // The company layer takes it from its project/ProjectDef.scala (BuildInfo).
    dockerRepository: String = "",
    // the base image of the docker images - empty: the one of orchescala (see `baseImage`).
    // The company layer takes it from its project/ProjectDef.scala (BuildInfo).
    dockerBaseImage: String = "",
    // options of `docker build` (sbt-native-packager's `dockerBuildOptions`), generated as
    // `dockerBuildSettings` in `project/Settings.scala`. OpenShift runs amd64 images only,
    // while an Apple Silicon machine builds arm64 by default - so the platform is fixed.
    // Seq.empty builds for the platform of the machine.
    dockerBuildOptions: Seq[String] = SbtConfig.amd64,
    // the options of the sbt runs of `./helper.scala publish` (e.g. the heap) - a runner with
    // less memory sets its own, with a stack (`-J-Xss..`) too, see `defaultSbtOptions`
    publishSbtOptions: Seq[String] = SbtConfig.defaultSbtOptions
):
  // one value each - not e.g. a whole `Seq(...)` of settings, that would break every generated build
  SbtConfig.checkDockerValue("dockerRepository", dockerRepository)
  SbtConfig.checkDockerValue("dockerBaseImage", dockerBaseImage)

  /** The base image of the docker images: the one of the company or, if it sets none, of orchescala. */
  val baseImage: String = if dockerBaseImage.isEmpty then SbtConfig.defaultBaseImage else dockerBaseImage

  /** The docker settings of a project's build - the values of the company written into it
    * (without repository: the one of sbt-native-packager).
    */
  def projectDockerSettings(isGateway: Boolean): String =
    SbtConfig.dockerSettingsCode(
      Option.when(dockerRepository.nonEmpty)(s"Some(${SbtCode.literal(dockerRepository)})"),
      SbtCode.literal(baseImage),
      // before the settings of the company - so an own `dockerEntrypoint :=` replaces the default
      (if SbtConfig.isOrchescalaImage(baseImage) then SbtConfig.orchescalaImageSettings(isGateway)
       else Seq.empty) ++
        (if isGateway then dockerGatewaySettings.getOrElse(Seq.empty) else dockerSettings)
    )
end SbtConfig

object SbtConfig:
  /** `docker build --platform linux/amd64` - the image OpenShift runs, built on any machine. */
  val amd64: Seq[String] = Seq("--platform", "linux/amd64")

  /** The options of the sbt runs of a release - the heap the company project always had.
    * With a heap the sbt script leaves out its own stack size (4 MB), then it is the 1 MB of Java:
    * too small for the compiler in a project with deeply nested types («Stack overflow in the compiler»).
    */
  val defaultSbtOptions: Seq[String] = Seq("-J-Xmx3G", "-J-Xss16M")

  // the base image of orchescala, in any registry (a mirror of `ghcr.io` has another host and path),
  // with a version, a digest or none
  private val orchescalaImage = ".*/orchescala-base-image([:@].*)?"

  def isOrchescalaImage(image: String): Boolean = image.matches(orchescalaImage)

  /** The base image of the docker images, if the company sets none: the one of orchescala, in the
    * version of this release (`baseImageVersion` in `project/Dependencies.scala`).
    */
  val defaultBaseImage: String = s"ghcr.io/pme123/orchescala-base-image:${BuildInfo.baseImageVersion}"

  val entrypoint = "/opt/sbin/entrypoint.sh"

  // the health check of the base image asks this port - its default is the one of a worker app
  private val gatewayPort = """dockerEnvVars ++= Map("WORKER_APP_PORT" -> "8888")"""

  /** What an image on the base image of orchescala needs: its entrypoint before the start script
    * of the app (it adds the certificates of the company), and the port of the health check.
    */
  def orchescalaImageSettings(isGateway: Boolean): Seq[String] =
    s"""dockerEntrypoint := "$entrypoint" +: dockerEntrypoint.value""" +:
      Option.when(isGateway)(gatewayPort).toSeq

  /** As [[orchescalaImageSettings]] for the gateway of a company build - there only sbt knows the
    * base image (`ProjectDef.dockerBaseImage`).
    */
  val companyGatewayImageSettings: Seq[String] =
    val isOrchescala = s"dockerBaseImage.value.matches(${SbtCode.literal(orchescalaImage)})"
    Seq(
      s"""dockerEntrypoint := (if ($isOrchescala) Seq("$entrypoint") else Seq.empty) ++ dockerEntrypoint.value""",
      s"""dockerEnvVars := dockerEnvVars.value ++ (if ($isOrchescala) Map("WORKER_APP_PORT" -> "8888") else Map.empty)"""
    )

  private def checkDockerValue(name: String, value: String): Unit =
    if value.exists(_.isWhitespace) then
      throw IllegalArgumentException(
        // the whole value, its line breaks visible - one at the start must not leave an empty message
        s"SbtConfig.$name must be a single value without spaces or line breaks: '${value.replace("\r", "\\r").replace("\n", "\\n")}'"
      )

  /** The docker settings (`lazy val dockerSettings`) of a generated build: the repository and the
    * base image (Scala expressions), then the other settings as they are.
    */
  def dockerSettingsCode(
      repository: Option[String],
      baseImage: String,
      otherSettings: Seq[String] = Seq.empty
  ): String =
    (repository.map(r => s"dockerRepository := $r").toSeq ++
      Seq(s"dockerBaseImage := $baseImage") ++ otherSettings)
      .mkString("Seq(\n    ", ",\n    ", "\n  )")

  /** The sbt setting of the docker build options - its own `dockerBuildSettings` in
    * `Settings.scala`, next to the `dockerSettings` of the company (which stay as they are).
    * `build.sbt` adds both to the docker modules, so `./helper.scala update` keeps the options.
    */
  def dockerBuildSettings(options: Seq[String]): String =
    val setting =
      if options.isEmpty then ""
      else s"\n    dockerBuildOptions ++= Seq(${options.map(SbtCode.literal).mkString(", ")})\n  "
    // `Setting[?]`: sbt 2 compiles the build definition with Scala 3
    s"""  // the options of `docker build` (SbtConfig.dockerBuildOptions in CompanyDevConfig)
       |  lazy val dockerBuildSettings: Seq[Setting[?]] = Seq($setting)""".stripMargin
  end dockerBuildSettings

end SbtConfig
