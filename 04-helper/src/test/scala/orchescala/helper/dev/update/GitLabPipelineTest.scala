package orchescala.helper.dev.update

import munit.FunSuite
import orchescala.api.{ApiProjectConfig, ModuleType, VersionConfig}
import orchescala.engine.config.{RepoConfig, RepoCredentials, ReposConfig}
import orchescala.helper.util.{DevConfig, PipelineConfig, SbtConfig}

import scala.jdk.CollectionConverters.*

/** The generated `.gitlab-ci.yml` uses the same env names for the credentials as the generated
  * sbt build - and the repos of the company.
  */
class GitLabPipelineTest extends FunSuite:

  private val companyRepos = ReposConfig.artifactory(
    "acme.bank",
    Some("bin.example.com"),
    Some("https://bin.example.com/artifactory"),
    Some("releases"),
    Some("virtual")
  )

  private def pipeline(reposConfig: ReposConfig, projectName: String = "acme.bank-customer"): String =
    given DevConfig = DevConfig(
      ApiProjectConfig(projectName, VersionConfig("0.1.0-SNAPSHOT"), Seq.empty, Seq.empty, Seq.empty, ModuleType.projectModules)
    ).withSbtConfig(SbtConfig(reposConfig = reposConfig))
    GenericFileGenerator().gitLabPipeline(PipelineConfig(baseImage = "sbtscala/scala-sbt", baseProxy = ""))

  /** runs the shell lines with bash - as the job does - and gives COURSIER_CREDENTIALS */
  private def coursierCredentials(script: String, env: Map[String, String]): String =
    os.proc("bash", "-c", s"""$script
                             |printf '%s' "$$COURSIER_CREDENTIALS"""".stripMargin)
      .call(env = env, propagateEnv = false)
      .out.text()

  test("the env names of the credentials - as in the generated build (ACME_BANK_, not ACME.BANK_)"):
    val yml = pipeline(companyRepos)
    assert(yml.contains("ACME_BANK_MVN_REPOSITORY_USERNAME: $CI_REGISTRY_USER"), yml)
    assert(!yml.contains("ACME.BANK_"), yml)

  test("the repos of the company - their urls"):
    val yml = pipeline(companyRepos)
    assert(
      yml.contains(
        "COURSIER_REPOSITORIES: ivy2Local|https://bin.example.com/artifactory/releases|https://bin.example.com/artifactory/virtual|central"
      ),
      yml
    )
    assert(!yml.contains("_MVN_RELEASE_REPOSITORY") && !yml.contains("_MVN_DEPENDENCY_REPOSITORY"), yml)

  test("the pipeline is valid YAML - the credentials script is one block of the job"):
    val yml    = pipeline(companyRepos)
    val parsed = org.yaml.snakeyaml.Yaml().load[java.util.Map[String, Any]](yml)
    val script = parsed.get("worker-test").asInstanceOf[java.util.Map[String, Any]]
      .get("script").asInstanceOf[java.util.List[String]]
    val block  = script.stream().filter(_.contains("export COURSIER_CREDENTIALS=")).findFirst().get
    // the block as GitLab runs it - after the YAML indentation is removed
    val env    = Map(
      "ACME_BANK_MVN_REPOSITORY_USERNAME" -> "me",
      "ACME_BANK_MVN_REPOSITORY_PASSWORD" -> "secret"
    )
    assertEquals(coursierCredentials(block, env), "bin.example.com me:secret")

  test("the credentials script: the host of the credentials"):
    val script = GenericFileGenerator
      .coursierCredentialsScript(companyRepos, "ACME_BANK_MVN_REPOSITORY_USERNAME", "ACME_BANK_MVN_REPOSITORY_PASSWORD")
      .get
    assertEquals(
      script,
      """export COURSIER_CREDENTIALS="bin.example.com $ACME_BANK_MVN_REPOSITORY_USERNAME:$ACME_BANK_MVN_REPOSITORY_PASSWORD""""
    )
    val twoHosts = ReposConfig(
      Seq(
        RepoCredentials.UserPassword("a", "bin.example.com", "U", "P"),
        RepoCredentials.UserPassword("b", "deps.example.com", "U", "P")
      ),
      companyRepos.repos
    )
    assertEquals(
      coursierCredentials(GenericFileGenerator.coursierCredentialsScript(twoHosts, "U", "P").get, Map("U" -> "me", "P" -> "secret")),
      "bin.example.com me:secret\ndeps.example.com me:secret"
    )

  test("the sbt line: one argument with `;` - the sbt 2 client joins its arguments with a space"):
    val parsed   = org.yaml.snakeyaml.Yaml().load[java.util.Map[String, Any]](pipeline(companyRepos))
    val script   = parsed.get("worker-test").asInstanceOf[java.util.Map[String, Any]]
      .get("script").asInstanceOf[java.util.List[String]].asScala.toSeq
    val sbtLines = script.filter(_.startsWith("sbt "))
    assertEquals(sbtLines.size, 1, script.mkString("\n"))
    // the options, then the commands as one quoted argument - nothing after it that the client
    // would join into the same line
    val SbtLine  = """sbt --server "([^"]+)"""".r
    sbtLines.head match
      case SbtLine(commands) =>
        assertEquals(
          commands.split(";").map(_.trim).toSeq,
          Seq("set Global / concurrentRestrictions := Seq(sbt.Tags.limitAll(2))", "domain/test", "worker/test")
        )
      case other             => fail(s"not one quoted argument after `sbt --server`: $other")

  test("configured repos - their url and host"):
    val credentials = RepoCredentials.UserPassword("acme", "bin.example.com", "U", "P")
    val static      = ReposConfig(
      Seq(credentials),
      Seq(RepoConfig.Artifactory("release", "https://bin.example.com/artifactory", "releases", "U", "P"))
    )
    val yml         = pipeline(static)
    assert(yml.contains("COURSIER_REPOSITORIES: ivy2Local|https://bin.example.com/artifactory/releases|central"), yml)
    assert(
      yml.contains("""export COURSIER_CREDENTIALS="bin.example.com $ACME_BANK_MVN_REPOSITORY_USERNAME:$ACME_BANK_MVN_REPOSITORY_PASSWORD""""),
      yml
    )

end GitLabPipelineTest
