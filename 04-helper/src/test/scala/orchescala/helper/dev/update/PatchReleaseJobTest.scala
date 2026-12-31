package orchescala.helper.dev.update

import munit.FunSuite
import orchescala.api.{ApiProjectConfig, ModuleType, VersionConfig}
import orchescala.engine.config.ReposConfig
import orchescala.helper.util.{DevConfig, PatchReleaseConfig, PipelineConfig, PublishConfig, SbtConfig, VersionsIssueConfig}

import scala.jdk.CollectionConverters.*

/** The job `patch-release` in the generated `.gitlab-ci.yml` and its scripts. */
class PatchReleaseJobTest extends FunSuite:

  private val patchRelease = PatchReleaseConfig(
    runnerTag = "dind",
    dockerDaemonFlags = Seq("--tls=false", "--registry-mirror=http://mirror.example.com:5000")
  )

  private def generator(reposConfig: ReposConfig): GenericFileGenerator =
    given DevConfig = DevConfig(
      ApiProjectConfig("acme-customer", VersionConfig("0.1.0-SNAPSHOT"), Seq.empty, Seq.empty, Seq.empty, ModuleType.projectModules),
      sbtConfig = SbtConfig(reposConfig = reposConfig),
      publishConfig = Some(PublishConfig("https://docs.example.com", "ACME_DOCS_USER", "ACME_DOCS_PASSWORD"))
    )
    GenericFileGenerator()

  private val artifactory = ReposConfig.artifactory("acme", "https://bin.example.com/artifactory", "releases", "virtual")

  private def pipeline(
      isCompany: Boolean,
      patch: Option[PatchReleaseConfig] = Some(patchRelease),
      reposConfig: ReposConfig = artifactory
  ): String =
    generator(reposConfig).gitLabPipeline(PipelineConfig("sbtscala/scala-sbt", "http://proxy.example.com:8080", patchRelease = patch), isCompany)

  extension (map: java.util.Map[String, Any])
    private def sub(key: String): java.util.Map[String, Any] = map.get(key).asInstanceOf[java.util.Map[String, Any]]
    private def list(key: String): Seq[Any]                  = map.get(key).asInstanceOf[java.util.List[Any]].asScala.toSeq

  private def parsed(yml: String) = org.yaml.snakeyaml.Yaml().load[java.util.Map[String, Any]](yml)

  /** the rules as `if -> the rest` */
  private def allRules(job: java.util.Map[String, Any]): Seq[(String, Map[String, Any])] =
    job.list("rules").map: r =>
      val rule = r.asInstanceOf[java.util.Map[String, Any]].asScala.toMap
      rule("if").toString -> (rule - "if")

  /** the rules after the first one: not in the pipeline of a release by hand */
  private def rules(job: java.util.Map[String, Any]): Seq[(String, Map[String, Any])] =
    val all = allRules(job)
    assertEquals(
      all.head,
      """$CI_PIPELINE_SOURCE == "web" && $RELEASE_TYPE && $RELEASE_TYPE != "none"""" -> Map[String, Any]("when" -> "never")
    )
    all.tail

  test("without the config there is no job and no script"):
    Seq(true, false).foreach: isCompany =>
      val yml = pipeline(isCompany, patch = None)
      assert(!yml.contains("patch-release") && !yml.contains("apps") && !yml.contains("RELEASE_TYPE"), yml)
      assert(!parsed(yml).containsKey("workflow") && !parsed(yml).sub("worker-test").containsKey("rules"), yml)
      assertEquals(parsed(yml).list("stages"), Seq("test"))

  test("an app: released when another project starts it - by hand only after a click, on other branches a rehearsal"):
    val job = parsed(pipeline(isCompany = false)).sub("patch-release")
    val r   = rules(job)
    assertEquals(r.map(_._1), Seq(
      """$CI_COMMIT_BRANCH == "develop" && $CI_PIPELINE_SOURCE == "pipeline"""",
      """$CI_COMMIT_BRANCH == "develop" && $CI_PIPELINE_SOURCE == "web"""",
      """$CI_PIPELINE_SOURCE == "web""""
    ))
    assertEquals(r(1)._2, Map[String, Any]("when" -> "manual", "allow_failure" -> true))
    assertEquals(r(2)._2("variables").toString, "{PATCH_MODE=--dry-run}")
    assertEquals(job.sub("variables").get("PATCH_MODE"), "--release")
    assert(!parsed(pipeline(isCompany = false)).containsKey("apps"))

  test("the company project: every night - then it starts the apps with the pipeline the job wrote"):
    val yml  = parsed(pipeline(isCompany = true))
    val job  = yml.sub("patch-release")
    assertEquals(yml.list("stages"), Seq("test", "apps"))
    assertEquals(rules(job).head._1, """$CI_COMMIT_BRANCH == "develop" && $CI_PIPELINE_SOURCE == "schedule"""")
    // not optional: the apps wait for the click
    assertEquals(rules(job)(1)._2.get("allow_failure"), Some(false))
    assertEquals(job.sub("artifacts").list("paths"), Seq("apps.yml", "apps.txt", "security.md"))
    assert(!yml.containsKey("versions-issue"))
    val apps = yml.sub("apps")
    // in the same pipelines as patch-release: a rehearsal shows that apps.yml is a valid pipeline, it starts no app
    assertEquals(rules(apps).map(_._1), Seq(
      """$CI_COMMIT_BRANCH == "develop" && $CI_PIPELINE_SOURCE == "schedule"""",
      """$CI_PIPELINE_SOURCE == "web""""
    ))
    assertEquals(apps.list("needs").map(_.toString), Seq("{job=patch-release, artifacts=true}"))
    assertEquals(apps.sub("trigger").list("include").map(_.toString), Seq("{artifact=apps.yml, job=patch-release}"))

  test("the issue with the versions: only in the company project, after the apps - also if some of them failed"):
    val withIssue = Some(patchRelease.copy(versionsIssue = Some(VersionsIssueConfig(Seq("@acme/developers", "@me"), Seq("SHOP", "CARD")))))
    val yml       = parsed(pipeline(isCompany = true, withIssue))
    val job       = yml.sub("versions-issue")
    assertEquals(yml.list("stages"), Seq("test", "apps", "issue"))
    assertEquals(job.get("stage"), "issue")
    // no rehearsal on other branches: there no app was started
    assertEquals(rules(job), Seq(
      """$CI_COMMIT_BRANCH == "develop" && $CI_PIPELINE_SOURCE == "schedule"""" -> Map[String, Any]("when" -> "always"),
      """$CI_COMMIT_BRANCH == "develop" && $CI_PIPELINE_SOURCE == "web"""" -> Map[String, Any]("when" -> "always")
    ))
    assertEquals(job.sub("variables").get("ISSUE_MENTIONS"), "@acme/developers @me")
    assertEquals(job.sub("variables").get("ISSUE_TICKETS"), "SHOP|CARD")
    intercept[IllegalArgumentException](VersionsIssueConfig(ticketPrefixes = Seq("SHOP-")))
    val noTickets = Some(patchRelease.copy(versionsIssue = Some(VersionsIssueConfig(Seq("@me")))))
    assert(!parsed(pipeline(isCompany = true, noTickets)).sub("versions-issue").sub("variables").containsKey("ISSUE_TICKETS"))
    // checked before the release
    assertEquals(yml.sub("patch-release").sub("variables").get("PATCH_NEEDS"), "PATCH_TOKEN ISSUE_TOKEN")
    val app       = parsed(pipeline(isCompany = false, withIssue))
    assert(!app.containsKey("versions-issue"))
    assertEquals(app.sub("patch-release").sub("variables").get("PATCH_NEEDS"), "PATCH_TOKEN ACME_DOCS_USER ACME_DOCS_PASSWORD")
    assert(!GenericFileGenerator.pipelineScripts(isCompany = false, withIssue = true).exists(_._1 == "versions-issue.sh"))
    val scripts   = GenericFileGenerator.pipelineScripts(isCompany = true, withIssue = true).toMap
    assertEquals(job.list("script").map(_.toString), Seq(".gitlab/ci-git.sh", ".gitlab/versions-issue.sh"))
    assert(scripts("versions-issue.sh").startsWith("#!/usr/bin/env bash\n") && scripts("versions-issue.sh").contains(doNotAdjust))

  test("the runner, its Docker daemon and the variables - not the proxy of the other jobs"):
    val job = parsed(pipeline(isCompany = false)).sub("patch-release")
    assertEquals(job.list("tags"), Seq("dind"))
    assertEquals(job.sub("inherit").get("variables"), false)
    assertEquals(
      job.list("services").head.asInstanceOf[java.util.Map[String, Any]].list("command"),
      Seq("--tls=false", "--registry-mirror=http://mirror.example.com:5000")
    )
    val variables = job.sub("variables")
    assertEquals(variables.get("COURSIER_REPOSITORIES"), "ivy2Local|https://maven-central.storage-download.googleapis.com/maven2|https://bin.example.com/artifactory/releases|https://bin.example.com/artifactory/virtual|central")
    assertEquals(variables.get("SBT_OPTS"), "-Dsbt.override.build.repos=true")
    assertEquals(variables.get("ACME_MVN_REPOSITORY_USERNAME"), "$CI_REGISTRY_USER")
    assertEquals(variables.get("PATCH_NEEDS"), "PATCH_TOKEN ACME_DOCS_USER ACME_DOCS_PASSWORD")
    // the company project uploads no docs with its release
    assertEquals(parsed(pipeline(isCompany = true)).sub("patch-release").sub("variables").get("PATCH_NEEDS"), "PATCH_TOKEN")

  test("the repositories without or with only one company repo"):
    def repositories(repos: ReposConfig) =
      parsed(pipeline(isCompany = false, reposConfig = repos)).sub("patch-release").sub("variables").get("COURSIER_REPOSITORIES")
    val mirror                           = GenericFileGenerator.mavenCentralMirror
    assertEquals(repositories(artifactory.copy(repos = Seq.empty)), s"ivy2Local|$mirror|central")
    assertEquals(
      repositories(artifactory.copy(repos = artifactory.repos.take(1))),
      s"ivy2Local|$mirror|https://bin.example.com/artifactory/releases|central"
    )

  test("the scripts: valid, complete, replaced by the update - and what the job runs"):
    Seq(true, false).foreach: isCompany =>
      val scripts = GenericFileGenerator.pipelineScripts(isCompany)
      scripts.foreach: (name, content) =>
        assert(content.startsWith("#!/usr/bin/env bash\n"), name)
        assert(content.contains(doNotAdjust), name)
        assert(!content.contains("@@"), name)
        val checked = os.proc("bash", "-n").call(stdin = content, check = false, mergeErrIntoOut = true)
        assertEquals(checked.exitCode, 0, s"$name: ${checked.out.text()}")
      val run     = parsed(pipeline(isCompany)).sub("patch-release").list("script").map(_.toString)
        .collect { case s".gitlab/$name.sh$_" => s"$name.sh" }
      assertEquals(run, scripts.map(_._1).filterNot(_ == "release.sh"))

  test("patch-release.sh runs to its end when the update replaces it meanwhile"):
    val dir    = os.temp.dir()
    val script = dir / "patch-release.sh"
    Seq(true, false).foreach: isCompany =>
      val content = GenericFileGenerator.pipelineScripts(isCompany).toMap.apply("patch-release.sh")
      val lines   = content.linesIterator.toSeq
      val open    = lines.indexWhere(_.startsWith("{ #"))
      // only comments before the block, which ends the script itself
      assert(open > 0 && lines.take(open).forall(_.startsWith("#")), lines.take(open).mkString("\n"))
      assertEquals(lines.takeRight(2), Seq("exit", "}"))
      os.write.over(script, (lines.take(open + 1) ++ Seq("echo '#' > \"$0\"", "echo done", "exit", "}")).mkString("\n"))
      assertEquals(os.proc("bash", script).call(cwd = dir).out.trim(), "done")

  test("a release by hand: only on develop - prepared from the form, released by the merge"):
    Seq(true, false).foreach: isCompany =>
      val yml     = parsed(pipeline(isCompany, Some(patchRelease.copy(versionsIssue = Some(VersionsIssueConfig(Seq("@me")))))))
      val form    = yml.sub("variables").sub("RELEASE_TYPE")
      assertEquals(form.get("value"), "none")
      assertEquals(form.list("options"), Seq("none", "patch", "minor", "major", "publish"))
      val prepare = yml.sub("release-prepare")
      assertEquals(allRules(prepare), Seq(
        """$CI_COMMIT_BRANCH == "develop" && $CI_PIPELINE_SOURCE == "web" && $RELEASE_TYPE =~ /^(patch|minor|major)$/""" -> Map.empty[String, Any]
      ))
      assertEquals(prepare.list("script").map(_.toString).filter(_.startsWith(".gitlab/")), Seq(
        ".gitlab/ci-tools.sh", ".gitlab/ci-git.sh --release", """.gitlab/release.sh --prepare "$RELEASE_TYPE""""
      ))
      val publish = yml.sub("release-publish")
      assertEquals(allRules(publish), Seq(
        """$CI_COMMIT_BRANCH == "develop" && $CI_PIPELINE_SOURCE == "push" && $CI_COMMIT_MESSAGE =~ /^(Merge branch 'release\/|Release \d+\.\d+\.\d+(:| \(last release))/""" -> Map.empty[String, Any],
        """$CI_COMMIT_BRANCH == "develop" && $CI_PIPELINE_SOURCE == "web" && $RELEASE_TYPE == "publish"""" -> Map.empty[String, Any]
      ))
      assertEquals(publish.list("script").last, ".gitlab/release.sh --publish")
      Seq(prepare, publish).foreach: job =>
        // with it the full history (the tags and the commits since the last release)
        assertEquals(job.get("extends"), "patch-release")
        assertEquals(yml.sub("patch-release").sub("variables").get("GIT_DEPTH"), 0)
        assertEquals(job.list("script").count(_.toString.contains("COURSIER_CREDENTIALS")), 1)
        // the files for the apps: an inherited list warned about each missing one
        assertEquals(job.containsKey("artifacts"), isCompany)
        assertEquals(job.get("artifacts"), null)

  /** as GitLab does it: the first rule that matches - only with the operators that are used */
  private def matching(rules: Seq[Any], env: Map[String, String]): Option[Map[String, Any]] =
    val variable = """\$(\w+)""".r
    def term(text: String): Boolean = text.trim match
      case s"$$$name == \"$value\"" => env.get(name).contains(value)
      case s"$$$name != \"$value\"" => !env.get(name).contains(value)
      case s"$$$name =~ /$pattern/"  => env.get(name).exists(pattern.replace("\\/", "/").r.unanchored.matches(_))
      case variable(name)            => env.get(name).exists(_.nonEmpty)
      case other                     => fail(s"unknown: $other")
    rules.map(_.asInstanceOf[java.util.Map[String, Any]].asScala.toMap)
      .find(_.get("if").forall(_.toString.split("&&").forall(term)))
  end matching

  test("a release does not scan and test the same code in each of its pipelines - other pushes do"):
    Seq(true, false).foreach: isCompany =>
      val yml = parsed(pipeline(isCompany))
      def check(name: String, runs: Boolean, tests: Boolean = false, sast: Boolean = false, secrets: Boolean = false, publishes: Boolean = false)(
          env: (String, String)*
      ): Unit =
        def isRun(rule: Option[Map[String, Any]]) = rule.exists(!_.get("when").contains("never"))
        val workflow = matching(yml.sub("workflow").list("rules"), env.toMap)
        assertEquals(isRun(workflow), runs, name)
        if runs then
          val disabled = workflow.get.get("variables").fold(Set.empty[Any])(_.asInstanceOf[java.util.Map[Any, Any]].asScala.keySet.toSet)
          assertEquals(isRun(matching(yml.sub("worker-test").list("rules"), env.toMap)), tests, name)
          assertEquals(!disabled("SAST_DISABLED"), sast, name)
          assertEquals(!disabled("SECRET_DETECTION_DISABLED"), secrets, name)
          assertEquals(isRun(matching(yml.sub("release-publish").list("rules"), env.toMap)), publishes, name)
      end check
      val push     = "CI_PIPELINE_SOURCE" -> "push"
      val web      = "CI_PIPELINE_SOURCE" -> "web"
      val none     = "RELEASE_TYPE"       -> "none"
      val develop  = "CI_COMMIT_BRANCH"   -> "develop"
      val me       = "CI_COMMIT_AUTHOR"   -> "Me <me@example.com>"
      val release  = "CI_COMMIT_AUTHOR"   -> "Patch pipeline <noreply@gitlab.example.com>"
      def message(m: String) = "CI_COMMIT_MESSAGE" -> m

      check("the form", runs = true)(web, develop, me, message("Work"), "RELEASE_TYPE" -> "patch")
      check("the draft", runs = true, secrets = true)(push, "CI_COMMIT_BRANCH" -> "release/1.2.3", release, none, message("Release 1.2.3: CHANGELOG"))
      check("the merge", runs = true, sast = true, secrets = true, publishes = true)(push, develop, me, none, message("Merge branch 'release/1.2.3' into 'develop'"))
      check("the next version", runs = false)(push, develop, release, none, message("Init new Version 1.3.0-SNAPSHOT"))
      check("the tag", runs = false)(push, "CI_COMMIT_TAG" -> "v1.2.3", release, none, message("Released Version 1.2.3"))
      check("master", runs = true, sast = true, secrets = true)(push, "CI_COMMIT_BRANCH" -> "master", release, none, message("Released Version 1.2.3"))

      Seq(
        "a commit"                              -> Seq(push, develop, me, message("Work")),
        "a feature branch"                      -> Seq(push, "CI_COMMIT_BRANCH" -> "feature/x", me, message("Work")),
        "a branch with another name"            -> Seq(push, "CI_COMMIT_BRANCH" -> "release/notes", me, message("Work")),
        "a release on a Mac: with it all before" -> Seq(push, develop, me, message("Init new Version 1.3.0-SNAPSHOT")),
        "started by hand"                       -> Seq(web, develop, me, message("Work")),
        "by another project, after a release"   -> Seq("CI_PIPELINE_SOURCE" -> "pipeline", develop, release, message("Init new Version 1.3.0-SNAPSHOT")),
        "at night, after a release"             -> Seq("CI_PIPELINE_SOURCE" -> "schedule", develop, release, message("Init new Version 1.3.0-SNAPSHOT"))
      ).foreach((name, env) => check(name, runs = true, tests = true, sast = true, secrets = true)(env :+ none*))
      // a merge request has the pipeline of its branch, not a second one
      assertEquals(matching(yml.sub("worker-test").list("rules"), Map("CI_PIPELINE_SOURCE" -> "merge_request_event")), None)

  test("START_APPS: in the form of the company project only"):
    val form = parsed(pipeline(isCompany = true)).sub("variables").sub("START_APPS")
    // strings: GitLab refuses other values
    assertEquals(form.get("value"), "false")
    assertEquals(form.list("options"), Seq("false", "true"))
    assert(!pipeline(isCompany = false).contains("START_APPS"))
    assert(!pipeline(isCompany = true, patch = None).contains("START_APPS"))

  test("the commit that starts the release: the merge of the branch, also squashed - no other one"):
    val rule    = parsed(pipeline(isCompany = false)).sub("release-publish").list("rules").head.toString
    val pattern = rule.split("=~ /").last.stripSuffix("}").stripSuffix("/").replace("\\/", "/").r.unanchored
    Seq(
      "Merge branch 'release/1.9.11' into 'develop'\n\nRelease 1.9.11 (last release: 1.9.10)",
      "Release 1.9.11 (last release: 1.9.10)",
      "Release 1.9.11: CHANGELOG"
    ).foreach(m => assert(pattern.matches(m), m))
    // the release itself pushes to develop too
    Seq("Released Version 1.9.11", "Init new Version 1.10.0-SNAPSHOT", "Merge branch 'feature/release' into 'develop'", "Release 2 of the form")
      .foreach(m => assert(!pattern.matches(m), m))

  test("the scripts are in their folder - the ones of the project folder are removed, if they are generated"):
    val dir = os.temp.dir() / "acme-customer"
    os.write(dir / "ci-git.sh", s"# $doNotAdjust", createFolders = true)
    os.write(dir / "versions-issue.sh", s"# $doNotAdjust")
    os.write(dir / "release.sh", "# my own")
    given DevConfig = new DevConfig(
      ApiProjectConfig("acme-customer", VersionConfig("0.1.0-SNAPSHOT"), Seq.empty, Seq.empty, Seq.empty, ModuleType.projectModules),
      pipelineConfig = Some(PipelineConfig("sbtscala/scala-sbt", "http://proxy.example.com:8080", patchRelease = Some(patchRelease)))
    ):
      override lazy val baseDir: os.Path = dir
    GenericFileGenerator().createPipeline(isCompany = false)
    assertEquals(os.list(dir).map(_.last).sorted, Seq(".gitlab", ".gitlab-ci.yml", "release.sh"))
    assertEquals(os.list(dir / ".gitlab").map(_.last).sorted, Seq("ci-git.sh", "ci-tools.sh", "patch-release.sh", "release.sh"))
    assertEquals(os.perms(dir / ".gitlab" / "release.sh").toString, "rwxr-xr-x")

end PatchReleaseJobTest
