package orchescala.helper.dev.update

import orchescala.engine.config.{RepoConfig, RepoCredentials, ReposConfig, SbtCode}
import orchescala.helper.util.{PatchReleaseConfig, PipelineConfig, VersionsIssueConfig}

case class GenericFileGenerator()(using config: DevConfig):

  lazy val generate: Unit =
    createScalaFmt
    createGitIgnore
    createOrUpdate(config.projectDir / "helper.scala", ScriptCreator().projectHelper)
    os.proc("chmod", "+x", config.projectDir / "helper.scala").call()
    createIfNotExists(config.projectDir / "CHANGELOG.md", changeLog)
    os.makeDir.all(config.projectDir / ".run")
    os.makeDir.all(config.projectDir / ".vscode")
    createOrUpdate(config.projectDir / ".run" / "WorkerTestApp.run.xml", workerTestAppIntellij)
    createOrUpdate(config.projectDir / ".vscode" / "launch.json", workerTestAppVsCode)
    createPipeline(isCompany = false)
  end generate

  /** The GitLab pipeline - only if configured. */
  def createPipeline(isCompany: Boolean): Unit =
    config.pipelineConfig.foreach: pConfig =>
      createOrUpdate(config.projectDir / ".gitlab-ci.yml", gitLabPipeline(pConfig, isCompany))
      pConfig.patchRelease.foreach: patch =>
        val scripts = GenericFileGenerator.pipelineScripts(isCompany, withIssue = patch.versionsIssue.nonEmpty)
        scripts.foreach: (name, content) =>
          val file = config.projectDir / GenericFileGenerator.scriptFolder / name
          createOrUpdate(file, content)
          os.perms.set(file, "rwxr-xr-x")
        // they were in the project folder before
        Seq("ci-tools.sh", "ci-git.sh", "patch-release.sh", "versions-issue.sh").map(config.projectDir / _)
          .filter(before => os.exists(before) && os.read(before).contains(doNotAdjust))
          .foreach(os.remove(_))
  end createPipeline

  lazy val createScalaFmt  =
    createOrUpdate(config.projectDir / ".scalafmt.conf", scalafmt)
  lazy val createGitIgnore =
    createOrUpdate(config.projectDir / ".gitignore", gitignore)

  private lazy val scalafmt =
    s"""# $helperDoNotAdjustText
       |
       |version = "3.9.4"
       |project.git = true
       |runner.dialect = scala3
       |align.preset = none
       |align.stripMargin = true
       |assumeStandardLibraryStripMargin = true
       |binPack.literalsExclude = ["Term.Name"]
       |
       |maxColumn = 100 // For my wide 30" display.
       |# Recommended, to not penalize `match` statements
       |indent.matchSite = 0
       |
       |# align arrows in for comprehensions
       |align.preset = most
       |
       |newlines.source = keep
       |rewrite.scala3.convertToNewSyntax = true
       |rewrite.scala3.removeOptionalBraces = yes
       |rewrite.scala3.insertEndMarkerMinLines = 5
       |
       |fileOverride {
       |  "glob:**/project/**" {
       |    runner.dialect = scala213
       |  }
       |  "glob:**/build.sbt" {
       |    runner.dialect = scala213
       |  }
       |}
       |""".stripMargin

  private lazy val gitignore =
    s"""# $helperDoNotAdjustText
       |*.class
       |*.log
       |
       |target
       |/project/project
       |/project/target
       |/project/.*
       |.cache
       |.classpath
       |.project
       |.settings
       |bin
       |/.idea/
       |/.sbt/
       |/.ivy2/
       |/.g8/
       |/project/metals.sbt
       |/.bloop/
       |/.ammonite/
       |/.run/
       |/.vscode/
       |/.metals/
       |/.scala-build/
       |/.templUpdate/
       |/.camunda/element-templates/**/dependencies/
       |
       |/.bsp/
       |/**/.generated/
       |/**/.gradle/
       |/**/build/
       |/**/gradle*
       |test.*
       |/apps.yml
       |/apps.txt
       |/security.md
       |""".stripMargin

  lazy val changeLog =
    s"""# Changelog
       |
       |All notable changes to this project will be documented in this file.
       |
       |* Types of Changes (L3):
       |  * Added: new features
       |  * Changed: changes in existing functionality
       |  * Deprecated: soon-to-be-removed features
       |  * Removed: now removed features
       |  * Fixed: any bug fixes
       |  * Security: in case of vulnerabilities
       |
       |
       |The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
       |and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
       |
       |""".stripMargin

  private lazy val ssoBaseUrl =
    sys.env.getOrElse("SSO_BASE_URL", s"http://host.lima.internal:8090")

  private lazy val workerTestAppIntellij =
    s"""|<!-- DO NOT ADJUST. This file is replaced by `./helper.scala update` -->
        |<component name="ProjectRunConfigurationManager">
        |  <configuration default="false" name="WorkerTestApp" type="Application" factoryName="Application" nameIsGenerated="true">
        |    <envs>
        |      <env name="SSO_BASE_URL" value="$ssoBaseUrl/auth" />
        |      <env name="WORKER_TEST_MODE" value="true" />
        |    </envs>
        |    <option name="MAIN_CLASS_NAME" value="${config.projectPackage}.worker.WorkerTestApp" />
        |    <module name="${config.projectName}.${config.projectName}-worker" />
        |    <extension name="coverage">
        |      <pattern>
        |        <option name="PATTERN" value="${config.projectPackage}.worker.*" />
        |        <option name="ENABLED" value="true" />
        |      </pattern>
        |    </extension>
        |    <method v="2">
        |      <option name="Make" enabled="true" />
        |    </method>
        |  </configuration>
        |</component>
        |""".stripMargin

  /** @param isCompany the pipeline of the company project - its `patch-release` starts the worker apps */
  def gitLabPipeline(pipelineConfig: PipelineConfig, isCompany: Boolean = false): String =
    val mvnUserEnv     = pipelineConfig.companyMVNUserEnv
      .getOrElse(SbtCode.companyEnvName(config.companyName, "MVN_REPOSITORY_USERNAME"))
    val mvnPasswordEnv = pipelineConfig.companyMVNPasswordEnv
      .getOrElse(SbtCode.companyEnvName(config.companyName, "MVN_REPOSITORY_PASSWORD"))

    // route coursier (cs) through the company repos - Maven Central only as fallback -
    // to avoid its HTTP 429 rate limiting on shared CI egress IPs
    val artifactoryRepos    = config.sbtConfig.reposConfig.repos.collect:
      case a: RepoConfig.Artifactory => a.repoUrl
    val coursierRepos       = ("ivy2Local" +: artifactoryRepos :+ "central").mkString("|")
    // the credentials of coursier
    val coursierCredentials =
      GenericFileGenerator.coursierCredentialsScript(config.sbtConfig.reposConfig, mvnUserEnv, mvnPasswordEnv)
        .map: script =>
          s"""    # the credentials of coursier (cs) - for the host of each repo url
             |    - |
             |${script.linesIterator.map("      " + _).mkString("\n")}
             |""".stripMargin
        .getOrElse("")
    // the JVM ignores the HTTP(S)_PROXY environment variables - sbt needs explicit flags
    val proxyFlags          = proxyHostAndPort(pipelineConfig.baseProxy)
      .map: (host, port) =>
        s" -Dhttp.proxyHost=$host -Dhttp.proxyPort=$port -Dhttps.proxyHost=$host -Dhttps.proxyPort=$port"
      .getOrElse("")

    val stages              = "test" +: pipelineConfig.patchRelease.toSeq
      .filter(_ => isCompany)
      .flatMap(patch => "apps" +: patch.versionsIssue.toSeq.map(_ => "issue"))

    s"""
       |# $helperDoNotAdjustText
       |stages:
       |${stages.map("  - " + _).mkString("\n")}
       |
       |include:
       |  - template: Jobs/SAST.gitlab-ci.yml
       |  - template: Jobs/SAST-IaC.gitlab-ci.yml
       |  - template: Jobs/Secret-Detection.gitlab-ci.yml
       |
       |${pipelineConfig.patchRelease.map(_ => releaseWorkflow).getOrElse("")}variables:
       |${pipelineConfig.patchRelease.map(_ => releaseType + (if isCompany then startApps else "")).getOrElse("")}  # only for Groovy files, and it cannot build an sbt project
       |  SAST_EXCLUDED_ANALYZERS: spotbugs
       |  ALL_PROXY: ${pipelineConfig.baseProxy}
       |  TP_PROXY: $$ALL_PROXY
       |  HTTP_PROXY: $$ALL_PROXY
       |  HTTPS_PROXY: $$ALL_PROXY
       |  SCALA_IMAGE: ${pipelineConfig.baseImage}
       |  $mvnUserEnv: $$CI_REGISTRY_USER
       |  $mvnPasswordEnv: $$CI_REGISTRY_PASSWORD
       |  COURSIER_CACHE: $$CI_PROJECT_DIR/.coursier-cache
       |  COURSIER_REPOSITORIES: $coursierRepos
       |
       |worker-test:
       |  stage: test
       |  image:
       |    name: $$SCALA_IMAGE
       |  retry: 2
       |${pipelineConfig.patchRelease.map(_ => workerTestRules).getOrElse("")}  cache:
       |    key: "$$CI_PROJECT_NAME-sbt"
       |    paths:
       |      - .coursier-cache/
       |      - .sbt-boot/
       |      - .cs-bin/
       |  variables:
       |    CI_DEBUG_SERVICES: false
       |    SBT_OPTS: "-Dsbt.boot.directory=$$CI_PROJECT_DIR/.sbt-boot$proxyFlags"
       |  script:
       |    # the tests call `cs complete-dep` (VersionHelper.repoSearch) - install the native coursier binary
       |    - |
       |      if [ ! -x .cs-bin/cs ]; then
       |        mkdir -p .cs-bin
       |        curl -fL --retry 3 "https://github.com/coursier/launchers/raw/master/cs-x86_64-pc-linux.gz" | gzip -d > .cs-bin/cs
       |        chmod +x .cs-bin/cs
       |      fi
       |    - export PATH="$$PWD/.cs-bin:$$PATH"
       |$coursierCredentials       |    # sbt launcher: resolve sbt itself from Maven Central only
       |    # (the Artifactory answers unauthenticated requests with an SSO HTML page the launcher cannot parse)
       |    - mkdir -p ~/.sbt
       |    - |
       |      cat > ~/.sbt/repositories <<EOF
       |      [repositories]
       |        local
       |        maven-central
       |      EOF
       |    # limit concurrent sub-project compilation: the pod's CPU count is often uncapped even
       |    # though its memory is - sbt then schedules too many parallel Scala compilers and gets OOMKilled.
       |    # One argument with `;`: the sbt 2 client joins its arguments with a space, so a separate
       |    # "domain/test" would end up in the `set` expression. --server: sbt in this JVM, no
       |    # background server left in the job.
       |    - sbt --server "set Global / concurrentRestrictions := Seq(sbt.Tags.limitAll(2)); domain/test; worker/test"
       |
       |""".stripMargin + pipelineConfig.patchRelease
      .map(patchReleaseJob(_, mvnUserEnv, mvnPasswordEnv, artifactoryRepos, isCompany))
      .getOrElse("")
  end gitLabPipeline

  /** The variable of a release by hand - its rules are in [[releaseJobs]]. */
  private lazy val releaseType =
    """  # a release by hand: shown in the form "New pipeline"
      |  RELEASE_TYPE:
      |    value: none
      |    options: [none, patch, minor, major, publish]
      |    description: >-
      |      A release from develop. patch, minor, major: creates a merge request with the next version and the CHANGELOG, its
      |      merge releases it. publish: only if that release failed, releases the newest version of the CHANGELOG again.
      |""".stripMargin

  /** The variable of the company project to start the apps by hand - used in `patch-release.sh`. */
  private lazy val startApps =
    """  # shown in the form too - at night it is not set
      |  START_APPS:
      |    value: "false"
      |    options: ["false", "true"]
      |    description: >-
      |      true: the job patch-release starts the worker apps also if there is nothing new here, e.g. after a release by hand
      |      or if some of them failed. Start the job in the pipeline. Only with the RELEASE_TYPE none.
      |""".stripMargin

  /** For the jobs that a pipeline started by hand has otherwise. */
  private lazy val notForRelease =
    """    # a release by hand, see release-prepare
      |    - if: $CI_PIPELINE_SOURCE == "web" && $RELEASE_TYPE && $RELEASE_TYPE != "none"
      |      when: never
      |""".stripMargin

  // the message of the merge commit, or - squashed without one - the title of the merge request
  private lazy val releaseMerged =
    """$CI_COMMIT_BRANCH == "develop" && $CI_PIPELINE_SOURCE == "push" && $CI_COMMIT_MESSAGE =~ /^(Merge branch 'release\/|Release \d+\.\d+\.\d+(:| \(last release))/"""

  // the branch of release-prepare: only the CHANGELOG is new
  private lazy val releaseBranch = """$CI_COMMIT_BRANCH =~ /^release\/\d+\.\d+\.\d+$/"""

  // what a release pushes: its job has tested it before - the name is the one of ci-git.sh
  private lazy val pushedByRelease = """$CI_PIPELINE_SOURCE == "push" && $CI_COMMIT_AUTHOR =~ /^Patch pipeline </"""

  /** A release has the same code in several pipelines: the scans run once on `develop` and on `master`. */
  private lazy val releaseWorkflow =
    s"""# A release pushes the same code several times, it is not scanned and tested each time - see also the rules of worker-test.
       |workflow:
       |  rules:
       |    # the tag, and the commit with only the next version
       |    - if: $$CI_PIPELINE_SOURCE == "push" && $$CI_COMMIT_TAG
       |      when: never
       |    - if: $pushedByRelease && $$CI_COMMIT_BRANCH == "develop" && $$CI_COMMIT_MESSAGE =~ /^Init new Version /
       |      when: never
       |    # the form of a release: the code of develop, scanned with its push
       |    - if: $$CI_PIPELINE_SOURCE == "web" && $$RELEASE_TYPE && $$RELEASE_TYPE != "none"
       |      variables:
       |        SAST_DISABLED: "true"
       |        SECRET_DETECTION_DISABLED: "true"
       |    # only the CHANGELOG is new. One job stays: without a pipeline GitLab can refuse the merge
       |    - if: $releaseBranch
       |      variables:
       |        SAST_DISABLED: "true"
       |    - when: always
       |
       |""".stripMargin

  private lazy val workerTestRules =
    s"""  rules:
       |$notForRelease    - if: $releaseBranch
       |      when: never
       |    # tested by release-prepare, newer commits by their own push
       |    - if: $releaseMerged
       |      when: never
       |    # a release on master
       |    - if: $pushedByRelease && $$CI_COMMIT_BRANCH == "master"
       |      when: never
       |    - if: $$CI_COMMIT_BRANCH
       |""".stripMargin

  private def patchReleaseJob(
      patch: PatchReleaseConfig,
      mvnUserEnv: String,
      mvnPasswordEnv: String,
      companyRepos: Seq[String],
      isCompany: Boolean
  ): String =
    // checked before the release - the company project uploads no docs with it
    val docs        = config.publishConfig.toSeq
      .filterNot(_ => isCompany)
      .flatMap(c => Seq(c.documentationEnvUsername, c.documentationEnvPassword))
    val issue       = patch.versionsIssue.toSeq.filter(_ => isCompany).map(_ => "ISSUE_TOKEN")
    val needs       = Seq("PATCH_TOKEN") ++ docs ++ issue
    val credentials =
      GenericFileGenerator.coursierCredentialsScript(config.sbtConfig.reposConfig, mvnUserEnv, mvnPasswordEnv)
        .map: script =>
          s"""    - |
             |${script.linesIterator.map("      " + _).mkString("\n")}
             |""".stripMargin
        .getOrElse("")
    val description =
      if isCompany then
        """# Every night (pipeline schedule on develop): is there a new patch of orchescala or of the base image, it releases the
          |# next patch version and starts the worker apps, see patch-release.sh. By hand: "New pipeline" on develop, then start
          |# the job; with the variable START_APPS = true the apps start also if there is nothing new here.""".stripMargin
      else
        """# Raises the app to the newest company project and releases a patch version, see patch-release.sh.
          |# On develop: started by the pipeline of the company project, or by hand ("New pipeline", then start the job).""".stripMargin
    // `pipeline`: started by another project
    val source      = if isCompany then "schedule" else "pipeline"
    val job         =
      s"""$description
         |# By hand on another branch it is a rehearsal and releases nothing.
         |patch-release:
         |  stage: test
         |  # its own Docker daemon and direct access to the internet: only the runners with this tag, and not the proxy and the
         |  # cache of the variables above
         |  tags:
         |    - ${patch.runnerTag}
         |  inherit:
         |    variables: false
         |  image: ${patch.image}
         |  services:
         |    - name: ${patch.dockerImage}
         |      alias: docker
         |      command: [${patch.dockerDaemonFlags.map(io.circe.Json.fromString(_).noSpaces).mkString(", ")}]
         |  timeout: ${patch.timeout}
         |  resource_group: release
         |  rules:
         |$notForRelease    - if: $$CI_COMMIT_BRANCH == "develop" && $$CI_PIPELINE_SOURCE == "$source"
         |    - if: $$CI_COMMIT_BRANCH == "develop" && $$CI_PIPELINE_SOURCE == "web"
         |      when: manual
         |      allow_failure: ${!isCompany}
         |    - if: $$CI_PIPELINE_SOURCE == "web"
         |      variables:
         |        PATCH_MODE: --dry-run
         |  variables:
         |    PATCH_MODE: --release
         |    PATCH_NEEDS: ${needs.mkString(" ")}
         |    PATCH_RUNNER: ${patch.runnerTag}
         |    GIT_DEPTH: 0
         |    DOCKER_HOST: tcp://docker:2375
         |    DOCKER_TLS_CERTDIR: ""
         |    DOCKER_CONFIG: /tmp/.docker
         |    $mvnUserEnv: $$CI_REGISTRY_USER
         |    $mvnPasswordEnv: $$CI_REGISTRY_PASSWORD
         |    # The cache is empty, a job downloads about 1000 files. Maven Central refuses that after some jobs (rate limit): it is
         |    # only the last fallback. The mirror of Google has the bulk, an Artifactory resets the connections after too many
         |    # requests. New versions get to the mirror in the night, until then they come from the repos of the company.
         |    COURSIER_REPOSITORIES: ${(Seq("ivy2Local", GenericFileGenerator.mavenCentralMirror) ++ companyRepos :+ "central").mkString("|")}
         |    SBT_OPTS: -Dsbt.override.build.repos=true
         |  script:
         |    - .gitlab/ci-tools.sh
         |$credentials    - .gitlab/ci-git.sh $$PATCH_MODE
         |    - .gitlab/patch-release.sh $$PATCH_MODE
         |""".stripMargin
    val release     = releaseJobs(credentials, isCompany)
    if !isCompany then job + release
    else
      job +
        s"""  artifacts:
          |    expire_in: 30 days
          |    paths:
          |      - apps.yml
          |      - apps.txt
          |      - security.md
          |
          |# starts patch-release in the worker apps, a few at the same time - apps.yml is written by the job above
          |apps:
          |  stage: apps
          |  inherit:
          |    variables: false
          |  needs:
          |    - job: patch-release
          |      artifacts: true
          |  rules:
          |$notForRelease    - if: $$CI_COMMIT_BRANCH == "develop" && $$CI_PIPELINE_SOURCE == "schedule"
          |    - if: $$CI_PIPELINE_SOURCE == "web"
          |  trigger:
          |    include:
          |      - artifact: apps.yml
          |        job: patch-release
          |    strategy: depend
          |""".stripMargin +
        patch.versionsIssue.map(versionsIssueJob(patch, _)).getOrElse("") +
        release
    end if
  end patchReleaseJob

  /** A release by hand: the first job creates a merge request, its merge starts the second one. */
  private def releaseJobs(credentials: String, isCompany: Boolean): String =
    // the files for the apps - only patch-release writes them
    val noArtifacts                           = if isCompany then "  artifacts: null\n" else ""
    def job(name: String, rules: Seq[String], command: String) =
      s"""
         |$name:
         |  extends: patch-release
         |  rules:
         |${rules.map("    - if: " + _).mkString("\n")}
         |$noArtifacts  script:
         |    - .gitlab/ci-tools.sh
         |$credentials    - .gitlab/ci-git.sh --release
         |    - .gitlab/release.sh $command
         |""".stripMargin
    """
      |# A release by hand: "New pipeline" on develop with a RELEASE_TYPE. The first job creates a merge request with the next
      |# version and the CHANGELOG, which can be adjusted there. The merge starts the second job, see release.sh.
      |# Same runner, tools, variables and lock (resource_group) as patch-release.""".stripMargin +
      job(
        "release-prepare",
        Seq("""$CI_COMMIT_BRANCH == "develop" && $CI_PIPELINE_SOURCE == "web" && $RELEASE_TYPE =~ /^(patch|minor|major)$/"""),
        "--prepare \"$RELEASE_TYPE\""
      ) +
      job(
        "release-publish",
        Seq(
          releaseMerged,
          """$CI_COMMIT_BRANCH == "develop" && $CI_PIPELINE_SOURCE == "web" && $RELEASE_TYPE == "publish""""
        ),
        "--publish"
      )
  end releaseJobs

  private def versionsIssueJob(patch: PatchReleaseConfig, issue: VersionsIssueConfig): String =
    val tickets = Option.when(issue.ticketPrefixes.nonEmpty):
      s"    ISSUE_TICKETS: ${io.circe.Json.fromString(issue.ticketPrefixes.mkString("|")).noSpaces}\n"
    s"""
       |# an issue with the new versions of the apps, also if some of them failed - see versions-issue.sh
       |versions-issue:
       |  stage: issue
       |  tags:
       |    - ${patch.runnerTag}
       |  inherit:
       |    variables: false
       |  image: ${patch.image}
       |  dependencies:
       |    - patch-release
       |  rules:
       |$notForRelease    - if: $$CI_COMMIT_BRANCH == "develop" && $$CI_PIPELINE_SOURCE == "schedule"
       |      when: always
       |    - if: $$CI_COMMIT_BRANCH == "develop" && $$CI_PIPELINE_SOURCE == "web"
       |      when: always
       |  variables:
       |    ISSUE_MENTIONS: ${io.circe.Json.fromString(issue.mentions.mkString(" ")).noSpaces}
       |${tickets.getOrElse("")}  script:
       |    - .gitlab/ci-git.sh
       |    - .gitlab/versions-issue.sh
       |""".stripMargin

  private def proxyHostAndPort(baseProxy: String): Option[(String, String)] =
    Option(baseProxy)
      .map(_.trim)
      .filter(_.nonEmpty)
      .map: proxy =>
        proxy.replaceFirst("^https?://", "").stripSuffix("/").split(":") match
          case Array(host, port) => host -> port
          case other             => other.head -> "8080"

  private lazy val workerTestAppVsCode   =
    s"""|// DO NOT ADJUST. This file is replaced by `./helper.scala update`.
        |{
        |    "version": "2.0.0",
        |    "configurations": [
        |
        |        {
        |            "type": "scala",
        |            "request": "launch",
        |            "name": "WorkerTestApp",
        |            "mainClass": "${config.projectPackage}.worker.WorkerTestApp",
        |            "args": [],
        |            "jvmOptions": [],
        |            "env": { "SSO_BASE_URL": "$ssoBaseUrl/auth", "WORKER_TEST_MODE": "true"},
        |        }
        |    ]
        |}
        |""".stripMargin
end GenericFileGenerator

object GenericFileGenerator:

  /** The shell line of the pipeline that sets `COURSIER_CREDENTIALS` - one line per credentials:
    * `<host> $USER:$PASSWORD`. None without user/password credentials.
    */
  def coursierCredentialsScript(
      reposConfig: ReposConfig,
      userEnv: String,
      passwordEnv: String
  ): Option[String] =
    val hosts = reposConfig.credentials.collect:
      case c: RepoCredentials.UserPassword => c.repoHost
    Option.when(hosts.nonEmpty):
      val credentials = hosts.distinct.map(h => s"$h $$$userEnv:$$$passwordEnv").mkString("\n")
      s"""export COURSIER_CREDENTIALS="$credentials""""
  end coursierCredentialsScript

  /** A mirror of Maven Central, hosted by Google for builds. Like Maven Central, it is read without a login and the
    * checksums come from the same server: the build trusts Google as it trusts Maven Central. The versions are fixed, a
    * mirror that lags behind can only miss one - then the next repo is asked.
    */
  val mavenCentralMirror = "https://maven-central.storage-download.googleapis.com/maven2"

  /** The folder of [[pipelineScripts]] in a project. */
  val scriptFolder = ".gitlab"

  /** The scripts of the jobs `patch-release`, `release-prepare` and `release-publish` - name and content, from the
    * resources (`pipeline`).
    */
  def pipelineScripts(isCompany: Boolean, withIssue: Boolean = false): Seq[(String, String)] =
    def script(name: String)   = os.read(os.resource / "pipeline" / name)
    def complete(name: String) = script(name)
      .replace("@@COMMON@@\n", script("common.sh"))
      .replace("@@PROJECT@@\n", script(if isCompany then "project-company.sh" else "project-app.sh"))
      .replace("@@PATCH@@\n", script("patch-common.sh"))
    Seq(
      "ci-tools.sh"      -> script("ci-tools.sh"),
      "ci-git.sh"        -> script("ci-git.sh"),
      "patch-release.sh" -> complete(if isCompany then "patch-company.sh" else "patch-app.sh"),
      "release.sh"       -> complete("release.sh")
    ) ++ Option.when(isCompany && withIssue)("versions-issue.sh" -> script("versions-issue.sh"))
  end pipelineScripts

end GenericFileGenerator
