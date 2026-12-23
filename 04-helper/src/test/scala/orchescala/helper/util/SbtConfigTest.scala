package orchescala.helper.util

import munit.FunSuite

class SbtConfigTest extends FunSuite:

  test("the docker images are built for amd64 (OpenShift) by default - also on Apple Silicon"):
    val settings = SbtConfig.dockerBuildSettings(SbtConfig().dockerBuildOptions)
    assert(
      settings.contains("""dockerBuildOptions ++= Seq("--platform", "linux/amd64")"""),
      settings
    )
    assert(settings.contains("lazy val dockerBuildSettings"), settings)

  test("no options: an empty setting, so `build.sbt` still compiles"):
    val settings = SbtConfig.dockerBuildSettings(Seq.empty)
    assert(settings.contains("lazy val dockerBuildSettings: Seq[Setting[?]] = Seq()"), settings)
    assert(!settings.contains("dockerBuildOptions ++="), settings)

  test("an option with quotes or backslashes is a valid Scala string"):
    val settings = SbtConfig.dockerBuildSettings(Seq("--label", """a="b\\c""""))
    assert(settings.contains("""Seq("--label", "a=\"b\\\\c\"")"""), settings)

  test("whole docker settings as strings do not compile - they would end up as registry and base image"):
    val errors = compileErrors(
      """SbtConfig(orchescala.engine.config.ReposConfig.dummyRepos, "Seq(a := 1)", "Seq(b := 2)")"""
    )
    assert(errors.contains("Seq[String]"), errors)

  test("the registry and the base image are one value - settings in them are an error"):
    def failure(config: => SbtConfig) = intercept[IllegalArgumentException](config).getMessage
    assertEquals(
      failure(SbtConfig(dockerRepository = "Seq(\n  dockerRepository := None\n)")),
      "SbtConfig.dockerRepository must be a single value without spaces or line breaks: 'Seq(\\n  dockerRepository := None\\n)'"
    )
    assertEquals(
      failure(SbtConfig(dockerBaseImage = "my image")),
      "SbtConfig.dockerBaseImage must be a single value without spaces or line breaks: 'my image'"
    )
    // empty is no error: the base image of orchescala
    assertEquals(SbtConfig(dockerBaseImage = "").baseImage, SbtConfig.defaultBaseImage)
    // a line break at the start: the message still shows the value
    assertEquals(
      failure(SbtConfig(dockerBaseImage = "\nimage:1")),
      "SbtConfig.dockerBaseImage must be a single value without spaces or line breaks: '\\nimage:1'"
    )

end SbtConfigTest
