package orchescala.engine.config

import java.net.URI

case class ReposConfig(
    credentials: Seq[RepoCredentials] = Seq.empty,
    // first repo is the release Repo!
    repos: Seq[RepoConfig] = Seq.empty,
):

  def sbtCredentials: String =
    credentials.map(c => s"${c.name}Credentials").mkString(", ")

  def sbtRepos: String =
    repos.map(r => s"${r.name}Repo").mkString(", ")

  /** Repositories that can be used to resolve deployment artifacts. */
  def deploymentRepositories: Seq[URI] =
    repos.map(_.repoUrl).filterNot(_ == "???").map(URI.create)

  /** Maven-style pattern to locate the deployment artifact inside a repository. */
  def deploymentArtifactPattern: String =
    "<repo>/<company>/<project>/<version>/<project>-<version>.jar"

  /** The release repo (the first one) - None for the dummy (`???`). */
  def releaseRepo: Option[RepoConfig] =
    repos.headOption.filterNot(_.repoUrl == "???")

  /** The lines of a curl config (`curl -K -`, fed through stdin - so the secret is not in
    * `ps`) that authenticate at the release repo, as the sbt build does: an Artifactory repo
    * with its user/password, another repo with the credentials of its host (the job token on
    * a pipeline of that GitLab - `CI_SERVER_HOST`). Left with the missing environment
    * variables, or without credentials for the host.
    */
  def releaseRepoCurlConfig(env: String => Option[String] = sys.env.get): Either[String, Seq[String]] =
    // a line break in a secret (read from a file) would start another config line - an option
    def line(option: String, value: String, envName: String): Either[String, Seq[String]] =
      RepoConfig.curlLine(option, value)
        .map(Seq(_))
        .toRight(s"System Environment Variable $envName contains a line break.")
    def userPassword(usernameEnv: String, passwordEnv: String) =
      (for
        user <- env(usernameEnv)
        pwd  <- env(passwordEnv)
      yield line("user", s"$user:$pwd", s"$usernameEnv/$passwordEnv"))
        .getOrElse(Left(s"System Environment Variables $usernameEnv and/ or $passwordEnv are not set."))
    releaseRepo match
      case Some(a: RepoConfig.Artifactory) => userPassword(a.usernameEnv, a.passwordEnv)
      case Some(repo)                      =>
        // as sbt: the credentials of the repo's host
        val host = scala.util.Try(java.net.URI(repo.repoUrl).getHost).toOption.getOrElse("")
        credentials.find(_.repoHost == host) match
          case Some(t: RepoCredentials.PrivateToken) =>
            // the job token is the pipeline's GitLab's (CI_SERVER_HOST) - not for another host
            val jobToken = env("CI_JOB_TOKEN").filter(_ => env("CI_SERVER_HOST").contains(host))
            jobToken.map(token => line("header", s"Job-Token: $token", "CI_JOB_TOKEN"))
              .orElse(env(t.tokenEnv).map(token => line("header", s"Private-Token: $token", t.tokenEnv)))
              .getOrElse(Left(s"System Environment Variable ${t.tokenEnv} is not set."))
          case Some(u: RepoCredentials.UserPassword) => userPassword(u.usernameEnv, u.passwordEnv)
          case None if credentials.isEmpty           => Right(Seq.empty)
          case None                                  =>
            Left(s"No credentials for $host - configured for: ${credentials.map(_.repoHost).mkString(", ")}")
      case None                            => Right(Seq.empty)
  end releaseRepoCurlConfig

end ReposConfig
object ReposConfig:
  lazy val dummyRepos = ReposConfig(
    repos = Seq(RepoConfig.Gitlab(
      "release",
      "???"
    ))
  )

  /** The Artifactory repos of a company - from the constants of its `project/ProjectDef.scala`
    * (the generated company config reads them from its `BuildInfo`), the same as the build of the
    * `company-orchescala` project uses:
    *   - `artifactoryUrl`: `https://<host>/artifactory` - the credentials are for its host
    *   - `releaseRepoName`: the release repo - `<artifactoryUrl>/<releaseRepoName>`
    *   - `dependencyRepoName`: optional (empty: none), the repo for the dependencies
    *
    * Only the credentials are env variables: `{COMPANY}_MVN_REPOSITORY_USERNAME` / `_PASSWORD`.
    *
    * Without release repo and url (empty) it is the dummy repo - with a url or a dependency repo,
    * an error (no silent dummy repo). With one, an invalid url (no `http(s)://<host>/...`, with an `@`) fails
    * with an `IllegalArgumentException` - it is read when the company config is
    * built, so every command of the helper stops, instead of publishing to or resolving from the
    * dummy repo.
    */
  def artifactory(
      companyName: String,
      artifactoryUrl: String,
      releaseRepoName: String,
      dependencyRepoName: String = ""
  ): ReposConfig =
    val url        = SbtCode.trimUrl(artifactoryUrl)
    val release    = releaseRepoName.trim
    val dependency = Option(dependencyRepoName.trim).filter(_.nonEmpty)
    // one segment of the url each - `a/b` would be another repo than the one in the messages
    (SbtCode.repoNameError("ProjectDef.releaseRepoName", release) ++
      dependency.flatMap(SbtCode.repoNameError("ProjectDef.dependencyRepoName", _))).headOption
      .foreach(error => throw IllegalArgumentException(error))
    (release, dependency) match
      case ("", None) if url.nonEmpty =>
        // an Artifactory without a repo - a forgotten name, not the dummy repo
        throw IllegalArgumentException(
          s"ProjectDef.artifactoryUrl is set ($url), but ProjectDef.releaseRepoName is not - set it (or the url empty for the dummy repo)."
        )
      case ("", None)    => dummyRepos
      case ("", Some(_)) =>
        // not silently the dummy repo - as for an invalid url
        throw IllegalArgumentException(
          "ProjectDef.dependencyRepoName is set, but ProjectDef.releaseRepoName is not - set both (or none for the dummy repo)."
        )
      case _ if url.isEmpty =>
        throw IllegalArgumentException(
          s"ProjectDef.artifactoryUrl is not set, but ProjectDef.releaseRepoName is ($release) - set it to https://<host>/artifactory."
        )
      case (_, Some(repo)) if repo == release =>
        // two resolvers with the same url
        throw IllegalArgumentException(
          s"ProjectDef.dependencyRepoName is the release repo ($repo) - leave it empty: the release repo is a resolver already."
        )
      case _             =>
        val releaseUrl  = s"$url/$release"
        // the credentials are for the host of the url - one value, so the two cannot disagree
        val host        = RepoConfig.hostOf(RepoConfig.repoUri(ArtifactoryUrlName, releaseUrl)).get
        val credentials = RepoCredentials.UserPassword(
          SbtCode.identifier(companyName),
          host,
          SbtCode.companyEnvName(companyName, "MVN_REPOSITORY_USERNAME"),
          SbtCode.companyEnvName(companyName, "MVN_REPOSITORY_PASSWORD")
        )
        // "Artifactory Realm 2" is the name of the resolver (not the auth realm): sbt needs another
        // name for a second repo of the same host - with the same name the artifacts are not
        // loaded (unauthorized / forbidden).
        val repos = RepoConfig.Artifactory.fromUrl("release", releaseUrl, credentials, ArtifactoryUrlName) +:
          dependency.toSeq.map: repo =>
            RepoConfig.Artifactory.fromUrl(
              "maven",
              s"$url/$repo",
              credentials,
              ArtifactoryUrlName,
              "Artifactory Realm 2"
            )
        ReposConfig(Seq(credentials), repos)
    end match
  end artifactory

  /** The name of the url in the messages of an invalid url. */
  private val ArtifactoryUrlName = "ProjectDef.artifactoryUrl"
end ReposConfig

sealed trait RepoConfig:
  def name: String
  def repoUrl: String
  def sbtContent: String
  def ammoniteRepo: String
end RepoConfig

object RepoConfig:
  case class Gitlab(
      name: String,
      repo: String,
      descr: String = "",
      realm: String = "gitlab"
  ) extends RepoConfig:
    lazy val repoUrl: String = repo
    lazy val sbtContent =
      s"""  // $descr
         |  lazy val ${name}RepoStr = ${SbtCode.literal(repo)}
         |  lazy val ${name}Repo: MavenRepository = "$realm" at ${name}RepoStr
         |""".stripMargin
    lazy val ammoniteRepo = "/*NOT SUPPORTED*/"
  end Gitlab

  case class Artifactory(
      name: String,
      artifactoryApiUrl: String,
      repo: String,
      usernameEnv: String,
      passwordEnv: String,
      descr: String = "",
      // the name of the sbt resolver - a second repo of the same host needs another one
      realm: String = "Artifactory Realm"
  ) extends RepoConfig:
    lazy val repoUrl: String = s"$artifactoryApiUrl/$repo"

    lazy val sbtContent =
      s""" // $descr
         |  lazy val ${name}RepoStr = ${SbtCode.literal(repoUrl)}
         |  lazy val ${name}Repo: MavenRepository = "$realm" at ${name}RepoStr
         |""".stripMargin

    lazy val ammoniteRepo: String =
      s"""  MavenRepository
         |    .of(${SbtCode.literal(repoUrl)})
         |    .withCredentials(Credentials.of(sys.env("$usernameEnv"),
         |      sys.env("$passwordEnv")))""".stripMargin

    // after a failure (no network, timeout, wrong credentials - not a 404) the further lookups of
    // this instance are skipped (a `copy` starts again): each would block up to 15 s
    private val lookupFailed = java.util.concurrent.atomic.AtomicBoolean(false)

    /** looks up a package's latest version via Artifactory's search API - None if not found there
      * (e.g. a third-party dependency that only exists on Maven Central), so callers can fall
      * back. None (rather than throwing) if the credentials env vars are not set, or the lookup
      * fails - then with a warning (no network, timeout, an HTTP error other than 404). The
      * credentials go through stdin (`curl -K -`) - not visible in `ps`. Blocking (up to 15 s) -
      * for the helper; in a ZIO fiber wrap it in `ZIO.attemptBlocking`.
      */
    lazy val versionLookup: (String, String) => Option[String] = versionLookupWith()

    /** `versionLookup` with the env variables and the warning as parameters (e.g. for tests). */
    private[config] def versionLookupWith(
        env: String => Option[String] = sys.env.get,
        warn: String => Unit = println
    ): (String, String) => Option[String] =
      (project: String, org: String) =>
        def enc(value: String)          = java.net.URLEncoder.encode(value, java.nio.charset.StandardCharsets.UTF_8)
        val url                         =
          s"$artifactoryApiUrl/api/search/latestVersion?g=${enc(org)}&a=${enc(project)}&repos=${enc(repo)}"
        def failed(reason: String)      =
          if lookupFailed.compareAndSet(false, true) then
            warn(
              s"[warn] The version of $org:$project could not be looked up in $repoUrl - $reason" +
                " (the further lookups in this repo are skipped)"
            )
          None
        def lookup(config: String)      =
          scala.util.Try(
            os.proc("curl", "--silent", "--show-error", "--max-time", "10", "--write-out", "\n%{http_code}", "-K", "-", url)
              .call(stdin = config + "\n", check = false, stderr = os.Pipe, timeout = 15000)
          ) match
            case scala.util.Failure(e)                      => failed(s"curl: ${e.getMessage}")
            case scala.util.Success(r) if r.exitCode != 0   => failed(s"curl ${r.exitCode}: ${r.err.text().trim}")
            case scala.util.Success(r)                      =>
              val lines = r.out.text().trim.linesIterator.toSeq
              lines.lastOption match
                case Some("200") =>
                  Some(lines.init.mkString.trim).filter(_.matches("""\d+\.\d+\.\d+(-.+)?"""))
                case Some("404") => None // not in this repo - e.g. only on Maven Central
                case status      => failed(s"HTTP ${status.getOrElse("?")}")
        for
          _        <- Option.unless(lookupFailed.get)(()) // skipped after a failure
          username <- env(usernameEnv)
          password <- env(passwordEnv)
          config   <- RepoConfig.curlLine("user", s"$username:$password")
          version  <- lookup(config)
        yield version
    end versionLookupWith
  end Artifactory

  object Artifactory:
    /** An Artifactory repo from its url `https://<host>/artifactory/<repo>` - the last segment of
      * the path is the repo. An invalid url fails with an `IllegalArgumentException`.
      */
    def fromUrl(
        name: String,
        url: String,
        credentials: RepoCredentials.UserPassword,
        source: String,
        realm: String = "Artifactory Realm"
    ): Artifactory =
      // repoUri guarantees a segment in the path and no query or fragment - the last one is the repo
      val uri  = repoUri(source, url)
      val repo = uri.getRawPath.split('/').last
      Artifactory(
        name,
        SbtCode.trimUrl(url).stripSuffix(s"/$repo"),
        repo,
        credentials.usernameEnv,
        credentials.passwordEnv,
        realm = realm
      )
    end fromUrl
  end Artifactory

  /** The url of a repo (from `source`): `http(s)://<host>/<path>` with at least one segment in the
    * path (the repo) and no query or fragment - otherwise an `IllegalArgumentException` that
    * names the source. No user info (`user:password@` - no `@` at all): the url is written into the generated
    * `project/Settings.scala`. Spaces around and slashes at the end are removed (`SbtCode.trimUrl`).
    */
  def repoUri(source: String, url: String): URI =
    // the url in a message: the user info masked - it may have a password
    val shownUrl = SbtCode.maskUserInfo(url)
    def invalid(reason: String) =
      throw IllegalArgumentException(s"$source $reason: $shownUrl")
    val uri = scala.util.Try(URI.create(SbtCode.trimUrl(url)))
      .getOrElse(invalid("is no valid url"))
    // the url is written into the generated project/Settings.scala - which is committed; an `@`
    // anywhere (not only in the user info URI finds) as `https://user:pa/ss@host/...` is one too
    if uri.getRawUserInfo != null || url.contains('@') then
      invalid(
        "must not contain an `@` - no user info: the credentials are in the ..._MVN_REPOSITORY_USERNAME / _PASSWORD variables"
      )
    if !Option(uri.getScheme).exists(s => s == "http" || s == "https") then
      invalid("is no http(s) url")
    if hostOf(uri).isEmpty then invalid("has no host")
    if Option(uri.getPath).forall(_.stripPrefix("/").isEmpty) then
      invalid("has no repo in its path (https://<host>/artifactory/<repo>)")
    if uri.getRawQuery != null || uri.getRawFragment != null then
      invalid("must have no query or fragment")
    uri
  end repoUri

  /** The host of a url - also one that `java.net.URI` does not accept as host (e.g. with `_`,
    * then `getHost` is null): taken from the authority then.
    */
  def hostOf(uri: URI): Option[String] =
    Option(uri.getHost)
      .orElse(Option(uri.getRawAuthority).map(_.replaceAll(SbtCode.authorityToHost, "")))
      .filter(_.nonEmpty)

  /** A line of a curl config (`curl -K -`) - None for a value with a line break (it would start
    * another option).
    */
  private[config] def curlLine(option: String, value: String): Option[String] =
    Option.unless(value.exists(c => c == '\n' || c == '\r')):
      s"""$option = "${value.replace("\\", "\\\\").replace("\"", "\\\"")}""""

end RepoConfig

sealed trait RepoCredentials:
  def name: String
  // the host these credentials are for - sbt (and the release check) pick them by it
  def repoHost: String
  def sbtContent: String

object RepoCredentials:
  case class PrivateToken(
      name: String,
      repoHost: String,
      tokenEnv: String,
      realm: String = "GitLab Packages Registry"
  ) extends RepoCredentials:
    lazy val sbtContent: String =
      s"""  lazy val tokenName = sys.env.get("CI_JOB_TOKEN").map(_ => "Job-Token").getOrElse("Private-Token")
         |  lazy val ${name}Credentials: Credentials = (for {
         |    value <- sys.env.get("CI_JOB_TOKEN").orElse(sys.env.get("$tokenEnv"))
         |  } yield Credentials("$realm", "$repoHost", tokenName, value))
         |    .getOrElse(
         |      throw new IllegalArgumentException(
         |        "System Environment Variable $tokenEnv is not set."
         |      )
         |    )
         |""".stripMargin
  end PrivateToken

  case class UserPassword(
      name: String,
      repoHost: String,
      usernameEnv: String,
      passwordEnv: String,
      realm: String = "Artifactory Realm"
  ) extends RepoCredentials:
    lazy val sbtContent: String =
      s"""  lazy val ${name}Credentials: Credentials = (for {
         |    user <- sys.env.get("$usernameEnv")
         |    pwd <- sys.env.get("$passwordEnv")
         |  } yield Credentials("$realm", ${SbtCode.literal(repoHost)}, user, pwd))
         |    .getOrElse(throw new IllegalArgumentException(
         |      "System Environment Variables $usernameEnv and/ or $passwordEnv are not set."
         |    ))
         |""".stripMargin
  end UserPassword
end RepoCredentials
