package orchescala.helper.dev.company

import orchescala.engine.domain.EngineType
import orchescala.helper.util.{DevConfig, SbtConfig}

/** Generates a company project (`democompany`) with the company generator - `sbt companyCheck`
  * then compiles it like a company build (see build.sbt). The generated code only exists as
  * strings in the generator, so this is the only place the compiler sees it.
  *
  * Args: output directory, supported engines (e.g. `target/company-check C7 C8`).
  *
  * With `--sbt` first, it writes the company's own sbt build as well (`build.sbt`, `project/`) -
  * CI loads it with sbt (.github/company-build-check.sh). Into another directory than the one of
  * `companyCheck`: the build of orchescala must never see these files.
  */
object CompanyCheckGenerator:

  def main(args: Array[String]): Unit =
    val withSbt = args.headOption.contains("--sbt")
    val rest    = if withSbt then args.drop(1) else args
    val dir     = os.Path(rest(0), os.pwd)
    val engines = rest.drop(1).map(EngineType.valueOf).toSeq
    // the generator never overwrites existing files - start from scratch
    os.remove.all(dir)
    os.makeDir.all(dir)
    os.dynamicPwd.withValue(dir):
      // with --sbt: a gateway image as well - its docker settings are generated code, too
      given DevConfig = DevConfig.configForCompany("democompany-orchescala")
        .copy(sbtConfig = if withSbt then SbtConfig(dockerGatewaySettings = Some(Seq.empty)) else SbtConfig())
      CompanyWrapperGenerator().generate(engines)
      if withSbt then CompanySbtGenerator(engines).generate
    println(s"Company project generated for ${engines.mkString(", ")}${if withSbt then " with its sbt build" else ""}: $dir")
  end main

end CompanyCheckGenerator
