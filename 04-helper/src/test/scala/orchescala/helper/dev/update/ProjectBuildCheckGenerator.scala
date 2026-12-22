package orchescala.helper.dev.update

import orchescala.api.{ApiProjectConfig, ModuleType, VersionConfig}
import orchescala.engine.config.ReposConfig
import orchescala.helper.util.{DevConfig, SbtConfig}

/** Generates the sbt build of a project of `democompany` (`build.sbt`, `project/`), as
  * `./helper.scala update` writes it - with the repos, registry and base image of the company.
  * CI loads it with sbt (.github/company-build-check.sh): the templates are only strings in the
  * generator, so this is the place their code runs.
  *
  * Args: the output directory (e.g. `target/project-build-check`).
  */
object ProjectBuildCheckGenerator:

  // the values the check expects - see .github/company-build-check.sh
  val sbtConfig: SbtConfig = SbtConfig(
    reposConfig = ReposConfig.artifactory(
      "democompany",
      " https://repo_host.example.com:8443/artifactory/ ",
      "releases",
      "dependencies"
    ),
    dockerRepository = "registry.example.com",
    dockerBaseImage = "registry.example.com/jre:21"
  )

  def main(args: Array[String]): Unit =
    val dir = os.Path(args(0), os.pwd)
    // the generator never overwrites some files - start from scratch
    os.remove.all(dir)
    os.makeDir.all(dir)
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
      SbtGenerator().generate
      SbtSettingsGenerator(isGateway = false).generate
    println(s"Project build generated: ${dir / "democompany-customer"}")
  end main

end ProjectBuildCheckGenerator
