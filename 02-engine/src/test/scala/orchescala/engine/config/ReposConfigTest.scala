package orchescala.engine.config

import munit.FunSuite

class ReposConfigTest extends FunSuite:

  private val artifactory = RepoConfig.Artifactory(
    "release",
    "https://repo.example.com/artifactory",
    "libs-release",
    usernameEnv = "REPO_USER",
    passwordEnv = "REPO_PWD"
  )

  test("the dummy repo is no release repo - nothing to check"):
    assertEquals(ReposConfig.dummyRepos.releaseRepo, None)
    assertEquals(ReposConfig.dummyRepos.releaseRepoCurlConfig(_ => None), Right(Seq.empty))

  test("an Artifactory repo authenticates with its user and password"):
    val repos = ReposConfig(repos = Seq(artifactory))
    val env   = Map("REPO_USER" -> "me", "REPO_PWD" -> "secret")
    assertEquals(repos.releaseRepoCurlConfig(env.get), Right(Seq("""user = "me:secret"""")))
    assertEquals(
      repos.releaseRepoCurlConfig(_ => None),
      Left("System Environment Variables REPO_USER and/ or REPO_PWD are not set.")
    )

  test("a quote or backslash in the secret stays a valid config line"):
    val repos = ReposConfig(repos = Seq(artifactory))
    val env   = Map("REPO_USER" -> "me", "REPO_PWD" -> """p"w\d""")
    assertEquals(repos.releaseRepoCurlConfig(env.get), Right(Seq("""user = "me:p\"w\\d"""")))

  test("a line break in a secret is refused - it would start another curl option"):
    val repos = ReposConfig(repos = Seq(artifactory))
    val env   = Map("REPO_USER" -> "me", "REPO_PWD" -> "secret\n")
    assertEquals(
      repos.releaseRepoCurlConfig(env.get),
      Left("System Environment Variable REPO_USER/REPO_PWD contains a line break.")
    )

  test("the credentials of the repo's host - as sbt picks them"):
    val repos = ReposConfig(
      credentials = Seq(
        RepoCredentials.PrivateToken("other", "gitlab.other.com", "OTHER_TOKEN"),
        RepoCredentials.UserPassword("mine", "gitlab.example.com", "MY_USER", "MY_PWD")
      ),
      repos = Seq(RepoConfig.Gitlab("release", "https://gitlab.example.com/api/v4/projects/1/packages/maven"))
    )
    val env   = Map("OTHER_TOKEN" -> "t", "MY_USER" -> "me", "MY_PWD" -> "secret")
    assertEquals(repos.releaseRepoCurlConfig(env.get), Right(Seq("""user = "me:secret"""")))
    // credentials, but none for the host: the upload would fail the same way
    val elsewhere = repos.copy(repos = Seq(RepoConfig.Gitlab("release", "https://gitlab.third.com/api/v4/projects/1/packages/maven")))
    assertEquals(
      elsewhere.releaseRepoCurlConfig(env.get),
      Left("No credentials for gitlab.third.com - configured for: gitlab.other.com, gitlab.example.com")
    )

  test("a GitLab repo authenticates with the token - the job token on a pipeline"):
    val repos = ReposConfig(
      credentials = Seq(RepoCredentials.PrivateToken("gitlab", "gitlab.example.com", "GITLAB_TOKEN")),
      repos = Seq(RepoConfig.Gitlab("release", "https://gitlab.example.com/api/v4/projects/1/packages/maven"))
    )
    assertEquals(
      repos.releaseRepoCurlConfig(Map("GITLAB_TOKEN" -> "t").get),
      Right(Seq("""header = "Private-Token: t""""))
    )
    assertEquals(
      repos.releaseRepoCurlConfig(Map("GITLAB_TOKEN" -> "t", "CI_JOB_TOKEN" -> "j", "CI_SERVER_HOST" -> "gitlab.example.com").get),
      Right(Seq("""header = "Job-Token: j""""))
    )
    // a pipeline of another GitLab: its job token is not for this host - the private token
    assertEquals(
      repos.releaseRepoCurlConfig(Map("GITLAB_TOKEN" -> "t", "CI_JOB_TOKEN" -> "j", "CI_SERVER_HOST" -> "gitlab.other.com").get),
      Right(Seq("""header = "Private-Token: t""""))
    )
    assertEquals(
      repos.releaseRepoCurlConfig(Map("GITLAB_TOKEN" -> "t", "CI_JOB_TOKEN" -> "j").get),
      Right(Seq("""header = "Private-Token: t""""))
    )
    assert(repos.releaseRepoCurlConfig(_ => None).isLeft)

  // the constants of a company's project/ProjectDef.scala
  private def company(
      url: String = "https://bin.example.com/artifactory/",
      release: String = "my-releases",
      dependency: String = "my-virtual",
      companyName: String = "myCompany"
  ) = ReposConfig.artifactory(companyName, url, release, dependency)

  private val userEnv     = "MYCOMPANY_MVN_REPOSITORY_USERNAME"
  private val passwordEnv = "MYCOMPANY_MVN_REPOSITORY_PASSWORD"

  test("artifactory: the repos and credentials from the constants of the company"):
    val repos = company()
    assertEquals(
      repos.repos,
      Seq(
        RepoConfig.Artifactory("release", "https://bin.example.com/artifactory", "my-releases", userEnv, passwordEnv),
        RepoConfig.Artifactory(
          "maven",
          "https://bin.example.com/artifactory",
          "my-virtual",
          userEnv,
          passwordEnv,
          realm = "Artifactory Realm 2"
        )
      )
    )
    // one host - one credentials, only they are env variables
    assertEquals(
      repos.credentials,
      Seq(RepoCredentials.UserPassword("mycompany", "bin.example.com", userEnv, passwordEnv))
    )
    assertEquals(repos.sbtCredentials, "mycompanyCredentials")
    assertEquals(repos.releaseRepo.map(_.repoUrl), Some("https://bin.example.com/artifactory/my-releases"))

  test("artifactory: the dependency repo is optional, without release repo it is the dummy"):
    assertEquals(company(dependency = "").repos.map(_.name), Seq("release"))
    assertEquals(company(dependency = "  ").repos.map(_.name), Seq("release"))
    assertEquals(company(url = "", release = "", dependency = ""), ReposConfig.dummyRepos)
    assertEquals(company(url = " ", release = " ", dependency = ""), ReposConfig.dummyRepos)
    // a url without repo is a forgotten name - not silently the dummy repo
    assertEquals(
      intercept[IllegalArgumentException](company(release = "", dependency = "")).getMessage,
      "ProjectDef.artifactoryUrl is set (https://bin.example.com/artifactory), but ProjectDef.releaseRepoName is not - set it (or the url empty for the dummy repo)."
    )
    // the defaults of the generated ProjectDef
    assertEquals(company("", "", ""), ReposConfig.dummyRepos)

  test("artifactory: the credentials are for the host of the url - one value, they cannot disagree"):
    assertEquals(
      company(url = "https://other.example.com:8443/artifactory").credentials.map(_.repoHost),
      Seq("other.example.com")
    )

  test("artifactory: a host java.net.URI does not read (with a `_`) - from the authority, without port"):
    // the generated company build uses the same rule (.github/company-build-check.sh)
    assertEquals(
      company(url = "https://repo_host.example.com:8443/artifactory").credentials.map(_.repoHost),
      Seq("repo_host.example.com")
    )

  test("artifactory: a repo name is one segment of the url - letters, digits and . _ -"):
    def failure(release: String, dependency: String) =
      intercept[IllegalArgumentException](company(release = release, dependency = dependency)).getMessage
    assertEquals(
      failure("libs/releases", ""),
      "ProjectDef.releaseRepoName must be one repo name - letters, digits and . _ -, starting with a letter or digit: 'libs/releases'"
    )
    assertEquals(
      failure("releases", "my deps"),
      "ProjectDef.dependencyRepoName must be one repo name - letters, digits and . _ -, starting with a letter or digit: 'my deps'"
    )
    // another url than the one meant: a query, a step up, an encoded slash
    // a slash at the end is no part of a name - trimmed are only the spaces around
    Seq("releases/", "releases?x=1", "..", ".", "libs%2Freleases", "-releases", "re\u0000leases").foreach: name =>
      assert(failure(name, "").contains(s"'$name'"), name)
    // what Artifactory repo keys look like
    Seq("libs-release-local", "maven_2", "releases.v1", "3rd-party").foreach: name =>
      assertEquals(company(release = name, dependency = "").repos.head.repoUrl, s"https://bin.example.com/artifactory/$name")

  test("artifactory: a release repo without url or host is an error"):
    def failure(url: String) =
      intercept[IllegalArgumentException](company(url = url, dependency = "")).getMessage
    // the default of the generated ProjectDef
    assertEquals(failure(""), "ProjectDef.artifactoryUrl is not set, but ProjectDef.releaseRepoName is (my-releases) - set it to https://<host>/artifactory.")
    assertEquals(failure("  "), "ProjectDef.artifactoryUrl is not set, but ProjectDef.releaseRepoName is (my-releases) - set it to https://<host>/artifactory.")
    assertEquals(
      failure("https:///artifactory"),
      "ProjectDef.artifactoryUrl has no host: https:///artifactory/my-releases"
    )

  test("the generated build has the values - nothing read from env variables but the credentials"):
    val repos = company()
    assert(
      repos.repos.head.sbtContent.contains(
        """lazy val releaseRepoStr = "https://bin.example.com/artifactory/my-releases""""
      ),
      repos.repos.head.sbtContent
    )
    assert(
      repos.repos(1).sbtContent.contains(
        """lazy val mavenRepo: MavenRepository = "Artifactory Realm 2" at mavenRepoStr"""
      ),
      repos.repos(1).sbtContent
    )
    (repos.repos.map(_.sbtContent) ++ repos.credentials.map(_.sbtContent)).foreach: code =>
      assert(!code.contains("MVN_RELEASE_REPOSITORY") && !code.contains("MVN_DEPENDENCY_REPOSITORY"), code)
    assert(
      repos.credentials.head.sbtContent.contains(
        """Credentials("Artifactory Realm", "bin.example.com", user, pwd)"""
      ),
      repos.credentials.head.sbtContent
    )
    assert(repos.credentials.head.sbtContent.contains(s"""sys.env.get("$userEnv")"""))

  test("artifactory: an invalid url fails early - naming the constant"):
    def failure(url: String, release: String = "releases") =
      intercept[IllegalArgumentException](
        company(url = url, release = release, dependency = "")
      ).getMessage
    assertEquals(failure("bin.example.com/artifactory"), "ProjectDef.artifactoryUrl is no http(s) url: bin.example.com/artifactory/releases")
    assertEquals(failure("https:///artifactory"), "ProjectDef.artifactoryUrl has no host: https:///artifactory/releases")
    assertEquals(failure(""), "ProjectDef.artifactoryUrl is not set, but ProjectDef.releaseRepoName is (releases) - set it to https://<host>/artifactory.")
    assertEquals(failure("not a url"), "ProjectDef.artifactoryUrl is no valid url: not a url/releases")
    // a `?` in the repo name: the message names the repo name, not the url it would make
    assert(failure("https://bin.example.com/artifactory", "a?b").startsWith("ProjectDef.releaseRepoName must be one repo name"))
    assertEquals(failure("https://bin.example.com/artifactory?x=1"), "ProjectDef.artifactoryUrl must have no query or fragment: https://bin.example.com/artifactory?x=1/releases")

  test("a repo directly below the host"):
    val release = company(url = "https://bin.example.com", dependency = "").repos.head
      .asInstanceOf[RepoConfig.Artifactory]
    assertEquals(release.artifactoryApiUrl -> release.repo, "https://bin.example.com" -> "my-releases")

  test("the generated code escapes quotes and backslashes of the values"):
    val repo = artifactory.copy(repo = """libs"release""")
    assert(
      repo.sbtContent.contains(
        """lazy val releaseRepoStr = "https://repo.example.com/artifactory/libs\"release""""
      ),
      repo.sbtContent
    )
    val credentials = RepoCredentials.UserPassword("mine", """repo"host""", "MY_USER", "MY_PWD")
    assert(credentials.sbtContent.contains("""Credentials("Artifactory Realm", "repo\"host", user, pwd)"""), credentials.sbtContent)

  test("a GitLab repo has its url"):
    assert(
      RepoConfig.Gitlab("release", "https://x").sbtContent.contains("""lazy val releaseRepoStr = "https://x""""),
      RepoConfig.Gitlab("release", "https://x").sbtContent
    )

  test("artifactory: spaces around and slashes at the end of the url are removed"):
    val repos   = company(url = "  https://bin.example.com/artifactory//  ", release = " releases ", dependency = "")
    val release = repos.repos.head.asInstanceOf[RepoConfig.Artifactory]
    assertEquals(release.artifactoryApiUrl -> release.repo, "https://bin.example.com/artifactory" -> "releases")
    assertEquals(
      SbtCode.trimUrl("  https://bin.example.com/artifactory/releases/  "),
      "https://bin.example.com/artifactory/releases"
    )

  test("artifactory: a company name that is no identifier"):
    val repos = company(companyName = "3m-bank", dependency = "")
    assertEquals(repos.sbtCredentials, "repo3mbankCredentials")
    assertEquals(
      repos.credentials.collect { case u: RepoCredentials.UserPassword => u.usernameEnv },
      Seq("3M_BANK_MVN_REPOSITORY_USERNAME")
    )

  test("repoUri: a url with a query or fragment is refused - also with a slash before it"):
    def failure(url: String) =
      intercept[IllegalArgumentException](RepoConfig.repoUri("REPO_URL", url)).getMessage
    assertEquals(
      failure("https://bin.example.com/artifactory/releases/?x=1"),
      "REPO_URL must have no query or fragment: https://bin.example.com/artifactory/releases/?x=1"
    )
    assertEquals(
      failure("https://bin.example.com/artifactory/releases#top"),
      "REPO_URL must have no query or fragment: https://bin.example.com/artifactory/releases#top"
    )

  test("repoUri: a url with user info is refused - the password is not in the message"):
    val message = intercept[IllegalArgumentException](
      company(url = "https://me:secret@bin.example.com/artifactory", dependency = "")
    ).getMessage
    assert(message.startsWith("ProjectDef.artifactoryUrl must not contain an `@`"), message)
    assert(message.endsWith("https://***@bin.example.com/artifactory/my-releases"), message)
    assert(!message.contains("secret"), message)
    // also an invalid url with user info
    val invalid = intercept[IllegalArgumentException](
      RepoConfig.repoUri("REPO_URL", "https://me:secret@bin.example.com/a b")
    ).getMessage
    assertEquals(invalid, "REPO_URL is no valid url: https://***@bin.example.com/a b")

  test("curlLine: escaped - none with a line break"):
    assertEquals(RepoConfig.curlLine("user", """me:p"w\d"""), Some("""user = "me:p\"w\\d""""))
    assertEquals(RepoConfig.curlLine("user", "me:secret\n"), None)

  test("hostOf: also a host java.net.URI does not take as host (with _)"):
    val uri = RepoConfig.repoUri("REPO_URL", "https://my_bin.example.com:8443/artifactory/releases")
    assertEquals(uri.getHost, null)
    assertEquals(RepoConfig.hostOf(uri), Some("my_bin.example.com"))
    assertEquals(RepoConfig.hostOf(java.net.URI.create("https://bin.example.com/x")), Some("bin.example.com"))

  test("repoUri: a password with a `/` is refused too - and not in the message"):
    // java.net.URI takes `/ss@host/...` as the path, the host would be `u:pa`
    val message = intercept[IllegalArgumentException](
      RepoConfig.repoUri("REPO_URL", "https://u:pa/ss@bin.example.com/artifactory/releases")
    ).getMessage
    assertEquals(
      message,
      "REPO_URL must not contain an `@` - no user info: the credentials are in the ..._MVN_REPOSITORY_USERNAME / _PASSWORD variables: https://***@bin.example.com/artifactory/releases"
    )
    assert(!message.contains("pa/ss"), message)

  test("repoUri: user info without `//` - masked in the message"):
    val message = intercept[IllegalArgumentException](
      RepoConfig.repoUri("REPO_URL", "user:secret@bin.example.com/artifactory/releases")
    ).getMessage
    assert(message.endsWith(": ***@bin.example.com/artifactory/releases"), message)
    assert(!message.contains("secret"), message)
    val withScheme = intercept[IllegalArgumentException](
      RepoConfig.repoUri("REPO_URL", "https://u:s@cr@t@bin.example.com/artifactory/releases")
    ).getMessage
    assert(withScheme.endsWith(": https://***@bin.example.com/artifactory/releases"), withScheme)

  test("artifactory: the release repo as dependency repo is an error - two resolvers with the same url"):
    val message = intercept[IllegalArgumentException](company(release = "releases", dependency = " releases ")).getMessage
    assertEquals(
      message,
      "ProjectDef.dependencyRepoName is the release repo (releases) - leave it empty: the release repo is a resolver already."
    )

  test("artifactory: a dependency repo without release repo is an error - no silent dummy"):
    val message = intercept[IllegalArgumentException](company(release = "")).getMessage
    assertEquals(
      message,
      "ProjectDef.dependencyRepoName is set, but ProjectDef.releaseRepoName is not - set both (or none for the dummy repo)."
    )

  test("hostOf: IPv6 and a host with _ and port"):
    assertEquals(RepoConfig.hostOf(java.net.URI.create("https://[::1]:8080/artifactory/releases")), Some("[::1]"))
    assertEquals(RepoConfig.hostOf(java.net.URI.create("https://my_bin.example.com:8443/a/r")), Some("my_bin.example.com"))
    assertEquals(RepoConfig.hostOf(java.net.URI.create("https://me@my_bin.example.com:8443/a/r")), Some("my_bin.example.com"))

  test("maskUserInfo: the part up to the last `@`"):
    assertEquals(SbtCode.maskUserInfo("https://u:pa/ss@host/r"), "https://***@host/r")
    assertEquals(SbtCode.maskUserInfo("u:s@host/r"), "***@host/r")
    assertEquals(SbtCode.maskUserInfo("https://host/r"), "https://host/r")

end ReposConfigTest
