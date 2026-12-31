package orchescala.helper.dev.update

import munit.FunSuite

/** What `patch-release.sh` decides - its functions run with bash, on a repository of the test. */
class PatchReleaseScriptTest extends FunSuite:

  private def script(isCompany: Boolean) =
    GenericFileGenerator.pipelineScripts(isCompany).toMap.apply("patch-release.sh")

  /** The functions of the script - without its steps. */
  private def functions(isCompany: Boolean): String = functions(script(isCompany))

  private def functions(script: String): String =
    val lines = script.linesIterator.toSeq
    lines.zipWithIndex
      .collect:
        case (line, _) if line.matches("""\w+\(\) \{.*\}""")  => Seq(line)
        case (line, i) if line.matches("""\w+\(\) \{( #.*)?""") => lines.drop(i).takeWhile(_ != "}") :+ "}"
      .flatten.mkString("\n")

  private def bash(
      commands: String,
      dir: os.Path = os.temp.dir(),
      stdin: String = "",
      isCompany: Boolean = false,
      release: Boolean = true
  ): (Int, String) =
    val result = os.proc("bash", "-c", s"set -euo pipefail\nRELEASE=$release\nWORK=$$(mktemp -d)\n${functions(isCompany)}\n$commands")
      .call(cwd = dir, stdin = stdin, check = false, mergeErrIntoOut = true)
    result.exitCode -> result.out.text().trim

  /** a clone on `develop`, released as 1.2.3 */
  private def repository(): os.Path =
    val dir    = os.temp.dir()
    val origin = dir / "origin.git"
    val repo   = dir / "acme-app"
    os.proc("git", "init", "-q", "--bare", origin).call()
    os.proc("git", "init", "-q", repo).call()
    git(repo, "config", "user.name", "Developer")
    git(repo, "config", "user.email", "developer@example.com")
    git(repo, "config", "commit.gpgsign", "false")
    git(repo, "checkout", "-q", "-b", "develop")
    os.write(repo / "CHANGELOG.md", "# Changelog\n\n## 1.2.3 - 2026-01-01\n- x\n\n## 1.2.2 - 2025-01-01\n- y\n")
    commit(repo, "code.txt", "Released Version 1.2.3")
    git(repo, "tag", "-a", "--no-sign", "v1.2.3", "-m", "v")
    git(repo, "remote", "add", "origin", origin.toString)
    git(repo, "push", "-q", "origin", "develop", "v1.2.3")
    repo
  end repository

  private def git(repo: os.Path, args: String*): String = os.proc("git", args).call(cwd = repo).out.trim()

  private def commit(repo: os.Path, file: String, message: String, author: String = "Developer"): Unit =
    os.write.append(repo / os.RelPath(file), s"$message\n", createFolders = true)
    git(repo, "add", "--all")
    git(repo, "commit", "-q", "-m", message, "--author", s"$author <x@example.com>")

  test("the newest patch: only of the same minor version, by number, no snapshot"):
    val versions = "1.2.0\n1.2.9\n1.2.10\n1.2.11-SNAPSHOT\n1.3.0\n2.2.12\n1x2.99\n11.2.20\n"
    assertEquals(bash("newest_patch 1.2.3", stdin = versions, isCompany = true), 0 -> "1.2.10")
    // no version - never a placeholder
    assertEquals(bash("newest_patch 1.4.0", stdin = versions, isCompany = true), 0 -> "")

  test("the released versions are the tags of the repository - a refused lookup is no version"):
    val repo = repository()
    git(repo, "tag", "-a", "--no-sign", "v1.2.4", "-m", "v")
    git(repo, "tag", "-a", "--no-sign", "other-1.2.9", "-m", "v")
    git(repo, "tag", "-a", "--no-sign", "v1.3.0-RC1", "-m", "v")
    assertEquals(bash("released_versions . | newest_patch 1.2.0", repo, isCompany = true), 0 -> "1.2.4")
    val (exitCode, out) = bash("released_versions ./gone | newest_patch 1.2.0", repo, isCompany = true)
    assert(exitCode != 0 && out.contains("fatal"), out)

  /** the changelog of orchescala, released as its newest version */
  private def updates(newest: String, changelog: String): os.Path =
    val repo = repository()
    os.write.over(repo / "CHANGELOG.md", changelog)
    commit(repo, "code.txt", "x")
    git(repo, "tag", "-f", "-a", "--no-sign", s"v$newest", "-m", "v")
    repo

  private val changelog =
    """# Changelog
      |  * Security: in case of vulnerabilities
      |## 1.3.0 - 2026-01-05
      |### Security
      |- `d`: CVE-4
      |## 1.2.10 - 2026-01-04
      |### Changed
      |- Security: only the title of a commit
      |## 1.2.9 (2026-01-03)
      |### Security
      |Only raised libraries.
      |- `c`: CVE-3
      |### Changed
      |- c
      |## 1.2.3 - 2026-01-01
      |### Security
      |- `a`: CVE-1
      |""".stripMargin

  test("a security update: the section Security of a version that is new - also if a normal one is the newest"):
    def notes(from: String, to: String) = bash(s"security_notes $from $to", stdin = changelog, isCompany = true)
    assertEquals(notes("1.2.3", "1.2.10"), 0 -> "**1.2.9**\n\nOnly raised libraries.\n- `c`: CVE-3")
    assertEquals(notes("1.2.9", "1.2.10"), 0 -> "")
    assertEquals(notes("1.2.2", "1.2.3"), 0 -> "**1.2.3**\n\n- `a`: CVE-1")
    assertEquals(notes("1.2.10", "1.3.0"), 0 -> "**1.3.0**\n\n- `d`: CVE-4")

  test("the reason of a security update is noted - a changelog that cannot be read is an error, not a normal update"):
    val repo = updates("1.2.10", changelog)
    def note(from: String, to: String, repo: Any = repo) =
      bash(s"""note_security orchescala "$repo" $from $to; cat "$$WORK/security.md" || true""", isCompany = true)
    val (code, out)     = note("1.2.3", "1.2.10")
    assert(code == 0 && out.contains("#### orchescala\n**1.2.9**") && out.contains("CVE-3") && !out.contains("CVE-1"), out)
    assert(!note("1.2.9", "1.2.10")._2.contains("####"))
    assert(!note("1.2.10", "1.2.10", "./gone")._2.contains("cannot be read"))
    val (failed, error) = note("1.2.3", "1.2.10", "./gone")
    assert(failed != 0 && error.contains("The changelog of orchescala 1.2.10 cannot be read"), error)

  test("a security update that is only in a newer minor version: the job is red"):
    def check(newest: String, from: String) =
      bash(s"""check_newer_minor orchescala "${updates(newest, changelog)}" $from; echo go""", isCompany = true)
    val (code, out) = check("1.3.0", "1.2.10")
    assert(code != 0 && out.contains("orchescala 1.3.0 has a security update, but only patches of 1.2 are raised"), out)
    assertEquals(check("1.2.10", "1.2.3"), 0 -> "go")
    assertEquals(check("1.4.0", "1.3.0"), 0 -> "go")

  /** the steps of the script up to the versions, with its functions - what would be raised or started is only printed */
  private def night(source: String, changelog: String, newest: String, current: String = "1.2.3", env: String = "", release: Boolean = true): (Int, String, String) =
    val repo        = repository()
    os.write(repo / "build.sbt", "")
    os.write(repo / "project" / "Settings.scala", "val orchescalaV = \"1.2.3\"\n", createFolders = true)
    os.write(repo / "project" / "ProjectDef.scala", "val name = \"acme-orchescala\"\nval org = \"acme\"\n")
    git(repo, "add", "--all")
    git(repo, "commit", "-q", "-m", "Released Version 1.2.3")
    git(repo, "tag", "-f", "-a", "--no-sign", "v1.2.3", "-m", "v")
    os.write.over(repo / "project" / "Settings.scala", s"val orchescalaV = \"$current\"\n")
    os.write.over(repo / "CHANGELOG.md", "# Changelog\n\n## 1.2.4 - 2026-01-02\n- x\n\n## 1.2.3 - 2026-01-01\n- x\n")
    git(repo, "commit", "-q", "-a", "-m", "Released Version 1.2.4")
    git(repo, "tag", "-a", "--no-sign", "v1.2.4", "-m", "v")
    git(repo, "push", "-q", "origin", "develop", "v1.2.4")
    val steps       = script(isCompany = true).linesIterator.toSeq
      .dropWhile(!_.startsWith("NAME=")).takeWhile(_ != "check_unreleased").mkString("\n")
    val (code, out) = bash(
      s"""BASE_IMAGE=ghcr.io/acme/base; BASE_IMAGE_REPO=./none; ORCHESCALA_REPO="${updates(newest, changelog)}"
         |check_published() { :; }; find_apps() { APPS=("acme-shop acme/acme-shop"); }; UNREADABLE=()
         |CI_PIPELINE_SOURCE=$source; $env
         |$steps
         |echo RAISE""".stripMargin,
      repo,
      isCompany = true,
      release = release
    )
    def read(file: String) = if os.exists(repo / file) then os.read(repo / file) else ""
    (code, out, read("apps.yml") + read("security.md"))
  end night

  test("at night only a security update is released - by hand every new patch"):
    val normal            = changelog.replace("### Security\nOnly", "### Changed\nOnly")
    val (_, security, _)  = night("schedule", changelog, "1.2.10")
    assert(security.contains("A security update:") && security.endsWith("RAISE"), security)
    val (code, out, apps) = night("schedule", normal, "1.2.10")
    assert(code == 0 && out.contains("No security update") && !out.contains("RAISE"), out)
    assert(apps.contains("no-apps") && !apps.contains("acme-shop"), apps)
    assert(night("web", normal, "1.2.10")._2.endsWith("RAISE"))
    // 1.2 has nothing new, but there is a security update in 1.3
    val (red, minor, _)   = night("schedule", changelog, "1.3.0", current = "1.2.3")
    assert(red != 0 && minor.contains("orchescala 1.3.0 has a security update"), minor)

  test("the apps are started again without a new version - with the reason of the last release"):
    val (code, out, apps) = night("web", changelog, "1.2.10", current = "1.2.10", env = "START_APPS=true")
    assert(code == 0 && out.contains("Nothing new") && !out.contains("RAISE"), out)
    assert(apps.contains("project: acme/acme-shop") && apps.contains("**1.2.9**") && apps.contains("CVE-3"), apps)

  test("nothing new and no START_APPS: the job says why no app is started"):
    val (code, _, apps) = night("web", changelog, "1.2.10", current = "1.2.10")
    assert(code == 0 && apps.contains("no-apps") && apps.contains("START_APPS is not true"), apps)

  test("START_APPS in a rehearsal (another branch than develop) is an error"):
    val (red, out, none) = night("web", changelog, "1.2.10", current = "1.2.10", env = "START_APPS=true; CI_COMMIT_BRANCH=master", release = false)
    assert(red != 0 && out.contains("needs a pipeline on develop, this is master") && none.isEmpty, out)

  /** the update of the generated files - `sbt` is a stub that runs `$update` */
  private def updateFiles(update: String, hasSite: Boolean = true): (Int, String, os.Path) =
    // what the main class of the script calls
    val _           = (helper: orchescala.helper.dev.DevCompanyOrchescalaHelper) => helper.runForCompany("update")
    val repo        = repository()
    val site        = repo / "04-gateway" / "src" / "main" / "resources" / "site"
    os.makeDir.all(site / os.up)
    if hasSite then os.symlink(site, os.root / "home" / "developer" / "site")
    else os.write(site / os.up / "logback.xml", "")
    os.write(repo / "04-helper" / "src" / "main" / "scala" / "Helper.scala", "", createFolders = true)
    os.write(repo / ".gitlab-ci.yml", "patch-release:\n  old: true\n")
    git(repo, "add", "--all")
    git(repo, "commit", "-q", "-m", "x")
    val (code, out) = bash(
      s"""ORG=acme
         |sbt() {
         |  echo "sbt $$*"; cat 04-helper/src/main/scala/PatchUpdate.scala
         |  ln -sfn "$$PWD/00-docs/site" 04-gateway/src/main/resources/site
         |  $update
         |}
         |update_files""".stripMargin,
      repo,
      isCompany = true
    )
    (code, out, repo)
  end updateFiles

  test("the generated files: updated with the helper of the project - nothing else stays of it"):
    val (code, out, repo) = updateFiles("printf 'patch-release:\\n  new: true\\n' > .gitlab-ci.yml; echo x > new.sh")
    assertEquals(code, 0, out)
    assertEquals(
      out.linesIterator.toSeq,
      Seq(
        "sbt --server helper/runMain patchUpdate",
        "@main def patchUpdate(): Unit = acme.orchescala.helper.CompanyOrchescalaDevHelper.runForCompany(\"update\")"
      )
    )
    // not the main class, and not the link with the path of this machine
    assertEquals(git(repo, "status", "--porcelain").linesIterator.map(_.trim).toSeq, Seq("M .gitlab-ci.yml", "?? new.sh"))
    // a link that is not in the repository is not added to it
    val (ok, log, noSite) = updateFiles("true", hasSite = false)
    assertEquals(ok -> git(noSite, "status", "--porcelain"), 0 -> "", log)

  test("the generated files: an update that fails or removes the job stops the release"):
    val (failed, error, repo) = updateFiles("return 1")
    assert(failed != 0 && error.contains("could not be updated"), error)
    assertEquals(git(repo, "status", "--porcelain", "04-helper"), "")
    val (_, _, cancelled)     = updateFiles("kill -TERM $$")
    assertEquals(git(cancelled, "status", "--porcelain", "04-helper"), "")
    val (removed, out, _)     = updateFiles("echo 'test:' > .gitlab-ci.yml")
    assert(removed != 0 && out.contains("removed the job patch-release"), out)

  test("the generated files: updated with the new versions, before the tests"):
    val lines = script(isCompany = true).linesIterator.toSeq
    val steps = Seq("replace orchescalaV \"$ORCHESCALA\" project/Settings.scala", "update_files", "step \"Tests\"").map(lines.indexOf(_))
    assert(steps.forall(_ > 0) && steps == steps.sorted, steps.toString)

  test("a version that is only a tag yet: it stops, another answer of Maven Central does not"):
    def published(status: String) = bash(s"curl() { echo -n $status; }; check_published 1.2.4; echo go", isCompany = true)
    assertEquals(published("200"), 0 -> "go")
    assertEquals(published("429"), 0 -> "go")
    val (exitCode, out) = published("404")
    assert(exitCode != 0 && out.contains("1.2.4 is not on Maven Central yet"), out)

  test("the repositories for sbt: the ones of coursier in the same order - an unknown one stops the job"):
    val tools = functions(GenericFileGenerator.pipelineScripts(isCompany = false).toMap.apply("ci-tools.sh"))
    def repositories(value: Option[String]) =
      val result = os.proc("bash", "-c", s"set -euo pipefail\n$tools\nsbt_repositories").call(
        env = Map("COURSIER_REPOSITORIES" -> value.getOrElse("")),
        check = false,
        mergeErrIntoOut = true
      )
      result.exitCode -> result.out.lines().map(_.trim)
    assertEquals(repositories(None), 0 -> Seq("[repositories]", "local", "maven-central"))
    assertEquals(
      repositories(Some("ivy2Local|https://mirror.example.com/maven2|https://bin.example.com/releases|central")),
      0 -> Seq("[repositories]", "local", "repo-1: https://mirror.example.com/maven2", "repo-2: https://bin.example.com/releases", "maven-central")
    )
    val (exitCode, out) = repositories(Some("ivy2Local|http://bin.example.com/releases|central"))
    assert(exitCode != 0 && out.mkString.contains("http://bin.example.com/releases is not supported"), out)

  test("the minor version of the guard"):
    assertEquals(bash("minor 1.12.3"), 0 -> "1.12")

  test("the next version: the patch after the newest entry of the changelog"):
    val repo = repository()
    assertEquals(bash("versions; echo $CURRENT $NEXT", repo), 0 -> "1.2.3 1.2.4")
    os.write.over(repo / "CHANGELOG.md", "# Changelog\n")
    val (exitCode, out) = bash("versions; echo $CURRENT $NEXT", repo)
    assert(exitCode != 0 && out.contains("No version found"), out)

  test("commits that are not released: they stop a release, a rehearsal only warns"):
    val repo                = repository()
    commit(repo, "code.txt", "Init new Version 1.3.0-SNAPSHOT")
    commit(repo, "code.txt", "Updated Orchescala", author = "Patch pipeline") // of a run before that failed
    commit(repo, ".gitlab/patch-release.sh", "Update of the job")
    commit(repo, ".gitlab-ci.yml", "Update of the job")
    commit(repo, "00-docs/a.md", "Docs")
    assertEquals(bash("versions; check_unreleased", repo), 0 -> "")
    commit(repo, "code.txt", "Half a feature")
    val (exitCode, out)     = bash("versions; check_unreleased", repo)
    assert(exitCode != 0 && out.contains("Developer: Half a feature") && !out.contains("Init new"), out)
    val (rehearsal, warned) = bash("versions; check_unreleased", repo, release = false)
    assert(rehearsal == 0 && warned.startsWith("WARNING") && warned.contains("Half a feature"), warned)

  test("changes that are not committed: they stop a release - it would commit and release them"):
    val repo            = repository()
    assertEquals(bash("check_clean", repo), 0 -> "")
    os.write(repo / "new.txt", "x")
    val (exitCode, out) = bash("check_clean", repo)
    assert(exitCode != 0 && out.contains("new.txt"), out)
    assertEquals(bash("check_clean", repo, release = false)._1, 0)
    // the scripts check it before they change anything
    Seq(true, false).foreach: isCompany =>
      val lines = script(isCompany).linesIterator.toSeq
      assert(lines.indexOf("check_clean") > 0 && lines.indexOf("check_clean") < lines.indexOf("step \"Update\""))

  test("the variables of the release: checked in the pipeline only"):
    val needs           = "PATCH_NEEDS='PATCH_TOKEN DOCS_USER'; PATCH_TOKEN=x;"
    val (exitCode, out) = bash(s"$needs CI_JOB_TOKEN=x; check_variables")
    assert(exitCode != 0 && out.contains("DOCS_USER is missing"), out)
    assertEquals(bash(s"$needs CI_JOB_TOKEN=x; DOCS_USER=x; check_variables"), 0 -> "")
    assertEquals(bash(s"$needs CI_JOB_TOKEN=; check_variables"), 0 -> "")
    assertEquals(bash(s"$needs CI_JOB_TOKEN=x; check_variables", release = false), 0 -> "")

  /** as the helper: writes a draft and stops, then publishes */
  private val helper =
    """helper() {
      |  [ "$1 $2" = "publish 1.2.4" ]
      |  if ! grep -q '^## 1.2.4' CHANGELOG.md; then
      |    printf '//---DRAFT start\n## 1.2.4 - today\n//---DRAFT end\n' | cat - CHANGELOG.md > ../new && cat ../new > CHANGELOG.md
      |    return 1
      |  fi
      |  ! grep -q DRAFT CHANGELOG.md
      |  git commit -qam Released && git tag -a --no-sign v1.2.4 -m v && git push -q origin develop v1.2.4
      |}
      |NAME=acme-app; versions; echo changed >> code.txt
      |""".stripMargin

  test("a release: the update, the changelog without the draft, the tag"):
    val repo            = repository()
    val (exitCode, out) = bash(s"$helper release 'Updated Orchescala' helper", repo)
    assertEquals(exitCode, 0, out)
    assert(out.endsWith("=== Released acme-app 1.2.4"), out)
    assertEquals(git(repo, "log", "-3", "--format=%s", "origin/develop").linesIterator.toSeq, Seq("Released", "Updated Orchescala", "Released Version 1.2.3"))
    val changelog       = git(repo, "show", "v1.2.4:CHANGELOG.md")
    assert(changelog.contains("## 1.2.4") && !changelog.contains("DRAFT"), changelog)

  test("a release that failed after the push: the next run goes on from its commit"):
    val repo          = repository()
    git(repo, "config", "user.name", "Patch pipeline")
    val failing       = s"$helper failing() { if grep -q '^## 1.2.4' CHANGELOG.md; then echo 'upload failed'; return 1; fi; helper \"$$@\"; }"
    val (failed, out) = bash(s"$failing\nrelease 'Updated Orchescala' failing", repo)
    assert(failed != 0 && out.contains("upload failed"), out)
    assertEquals(git(repo, "log", "-1", "--format=%s", "origin/develop"), "Updated Orchescala")
    // a new clone, as in the next pipeline: the same versions, nothing to commit
    val next          = os.temp.dir() / "acme-app"
    os.proc("git", "clone", "-q", "-b", "develop", git(repo, "remote", "get-url", "origin"), next).call()
    git(next, "config", "user.name", "Patch pipeline")
    git(next, "config", "user.email", "x@example.com")
    git(next, "config", "commit.gpgsign", "false")
    val again         = helper.replace("echo changed >> code.txt", "check_unreleased")
    val (ok, log)     = bash(s"$again release 'Updated Orchescala' helper", next)
    assertEquals(ok, 0, log)
    assertEquals(
      git(next, "log", "-3", "--format=%s", "origin/develop").linesIterator.toSeq,
      Seq("Released", "Updated Orchescala", "Released Version 1.2.3")
    )

  test("the tokens are for the GitLab server only - another server that asks for a login gets none"):
    val repo                                    = repository()
    os.makeDir(repo / "project")
    os.write(repo / "project" / "ProjectDef.scala", "")
    os.write(repo / ".gitlab" / "ci-git.sh", GenericFileGenerator.pipelineScripts(isCompany = true).toMap.apply("ci-git.sh"), createFolders = true)
    // nothing listens there: the script says so and goes on, what counts is the configuration of git
    val server                                  = "https://127.0.0.1:9"
    val env                                     = Map(
      "GIT_CONFIG_GLOBAL"    -> (os.temp.dir() / "gitconfig").toString,
      "GIT_CONFIG_NOSYSTEM"  -> "1",
      "GIT_TERMINAL_PROMPT"  -> "0",
      "GIT_ASKPASS"          -> "",
      "SSH_ASKPASS"          -> "",
      "CI_JOB_TOKEN"         -> "job",
      "CI_SERVER_URL"        -> server,
      "CI_SERVER_HOST"       -> "127.0.0.1",
      "CI_PROJECT_NAMESPACE" -> "acme",
      "CI_PROJECT_NAME"      -> "acme-app",
      "CI_PROJECT_URL"       -> s"$server/acme/acme-app"
    )
    def login(url: String, patchToken: String): String =
      os.proc("git", "credential", "fill")
        .call(cwd = repo, stdin = s"url=$url\n\n", env = env + ("PATCH_TOKEN" -> patchToken), check = false, stderr = os.Pipe)
        .out.text().linesIterator.filter(l => l.startsWith("username") || l.startsWith("password")).mkString(" ")
    def run(args: String*)                      =
      os.proc("bash", ".gitlab/ci-git.sh", args).call(cwd = repo, env = env + ("PATCH_TOKEN" -> "patch"), check = false, mergeErrIntoOut = true)

    run()
    assertEquals(login(server, ""), "username=gitlab-ci-token password=job")
    assertEquals(login(server, "patch"), "username=oauth2 password=patch")
    assertEquals(login("https://git.example.com", "patch"), "")
    // the repository itself, for the push - the script stops later, it cannot reach the server
    run("--release")
    assertEquals(login(server, "patch"), "username=oauth2 password=patch")
    assertEquals(login("https://git.example.com", "patch"), "")

  test("a job that is retried: goes on from the commits of the pipeline itself - not if somebody else has pushed"):
    val server = "https://127.0.0.1:9"
    def retry(authors: String*): (String, Boolean) =
      val repo   = repository()
      val origin = git(repo, "remote", "get-url", "origin")
      os.write(repo / "project" / "ProjectDef.scala", "", createFolders = true)
      os.write(repo / ".gitlab" / "ci-git.sh", GenericFileGenerator.pipelineScripts(isCompany = false).toMap.apply("ci-git.sh"), createFolders = true)
      commit(repo, "code.txt", "Work")
      git(repo, "push", "-q", "origin", "develop", "develop:master")
      val started = git(repo, "rev-parse", "HEAD")
      // the script itself is replaced too
      authors.foreach(a => commit(repo, ".gitlab/ci-git.sh", "# new", a))
      git(repo, "push", "-q", "origin", "develop")
      git(repo, "checkout", "-q", "--detach", started)
      val out     = os.proc("bash", ".gitlab/ci-git.sh", "--release").call(
        cwd = repo,
        env = Map(
          "GIT_CONFIG_GLOBAL"    -> (os.temp.dir() / "gitconfig").toString,
          "GIT_CONFIG_NOSYSTEM"  -> "1",
          "GIT_CONFIG_COUNT"     -> "1",
          "GIT_CONFIG_KEY_0"     -> s"url.$origin.insteadOf",
          "GIT_CONFIG_VALUE_0"   -> s"$server/acme/acme-app.git",
          "PATCH_TOKEN"          -> "patch",
          "CI_JOB_TOKEN"         -> "job",
          "CI_SERVER_URL"        -> server,
          "CI_SERVER_HOST"       -> "127.0.0.1",
          "CI_PROJECT_NAMESPACE" -> "acme",
          "CI_PROJECT_NAME"      -> "acme-app",
          "CI_PROJECT_URL"       -> s"$server/acme/acme-app"
        ),
        check = false,
        mergeErrIntoOut = true
      ).out.text()
      out -> (git(repo, "branch", "--show-current") == "develop" && git(repo, "rev-parse", "HEAD") == git(repo, "rev-parse", "origin/develop"))
    end retry
    val (same, onDevelop) = retry()
    assert(onDevelop && !same.contains("goes on from"), same)
    val (own, onNewest)   = retry("Patch pipeline", "Patch pipeline")
    assert(onNewest && own.contains("goes on from") && !own.contains("develop moved"), own)
    val (other, moved)    = retry("Patch pipeline", "Developer")
    assert(!moved && other.contains("develop moved"), other)

  test("a release: nothing is pushed if the helper fails before the draft - its error stays visible"):
    val repo            = repository()
    val before          = git(repo, "rev-parse", "origin/develop")
    val broken          = s"$helper broken() { echo 'does not compile'; return 1; }"
    val (exitCode, out) = bash(s"$broken\nrelease 'Updated Orchescala' broken", repo)
    assert(exitCode != 0 && out.contains("does not compile") && out.contains("no draft"), out)
    assertEquals(git(repo, "ls-remote", "origin", "refs/heads/develop").takeWhile(!_.isWhitespace), before)

  test("the project of a clone url - what GitLab needs to start its pipeline"):
    Seq(
      "ssh://git@gitlab.example.com:2222/acme/apps/acme-app.git",
      "ssh://git@gitlab.example.com/acme/apps/acme-app.git",
      "https://gitlab.example.com/acme/apps/acme-app.git",
      "git@gitlab.example.com:acme/apps/acme-app.git"
    ).foreach: url =>
      assertEquals(bash(s"project_path $url", isCompany = true), 0 -> "acme/apps/acme-app", url)

  test("the apps to start: those with the job on develop - one that cannot be read is a red job, the others start"):
    val dir         = os.temp.dir()
    def app(name: String, file: String): Unit =
      val repo = dir / "acme" / s"$name.git"
      os.proc("git", "init", "-q", repo).call()
      git(repo, "config", "user.name", "Developer")
      git(repo, "config", "user.email", "developer@example.com")
      git(repo, "config", "commit.gpgsign", "false")
      git(repo, "checkout", "-q", "-b", "develop")
      commit(repo, file, "patch-release:")
    app("acme-ready", ".gitlab-ci.yml")
    app("acme-later", "code.txt")
    val commands    =
      s"""scala() { for n in ready later gone; do echo "PROJECT acme-$$n https://gitlab.example.com/acme/acme-$$n.git"; done; }
         |export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0="url.file://$dir/.insteadOf" GIT_CONFIG_VALUE_0=https://gitlab.example.com/
         |APPS=(); UNREADABLE=(); ORG=acme; CURRENT=1.2.3; mkdir project; echo 'val scalaV = "3"' > project/Settings.scala
         |find_apps; start_apps > apps.yml""".stripMargin
    val work        = os.temp.dir()
    val (code, out) = bash(commands, work, isCompany = true)
    assertEquals(code, 0, out)
    assert(out.contains("with a patch job: acme-ready") && out.contains("by hand: acme-later") && out.contains("acme-gone cannot be read"), out)
    val yml         = org.yaml.snakeyaml.Yaml().load[java.util.Map[String, Any]](os.read(work / "apps.yml"))
    assertEquals(yml.keySet().toArray.toSeq.map(_.toString), Seq("stages", "acme-ready", "not-started"))
    assertEquals(
      yml.get("acme-ready").toString,
      "{stage=apps, resource_group=apps-1, trigger={project=acme/acme-ready, branch=develop, strategy=depend}}"
    )
    assert(yml.get("not-started").toString.contains("exit 1"), yml.toString)
    // for the issue: the apps that are started, with their versions before
    assertEquals(os.read(work / "apps.txt").trim, "acme-ready https://gitlab.example.com/acme/acme-ready.git")

  test("the apps run a few at a time - each resource group one after the other"):
    def groups(env: String): Seq[Any] =
      val (code, out) =
        bash(s"APPS=('a1 x/a1' 'a2 x/a2' 'a3 x/a3' 'a4 x/a4'); UNREADABLE=(); $env start_apps", isCompany = true)
      assertEquals(code, 0, out)
      val yml         = org.yaml.snakeyaml.Yaml().load[java.util.Map[String, java.util.Map[String, Any]]](
        out.linesIterator.dropWhile(_ != "stages: [apps]").drop(1).mkString("\n")
      )
      Seq("a1", "a2", "a3", "a4").map(yml.get(_).get("resource_group"))
    assertEquals(groups(""), Seq("apps-1", "apps-2", "apps-3", "apps-1"))
    assertEquals(groups("APPS_PARALLEL=2;"), Seq("apps-1", "apps-2", "apps-1", "apps-2"))
    Seq("0", "many", "-1").foreach: wrong =>
      assertEquals(groups(s"APPS_PARALLEL=$wrong;"), Seq("apps-1", "apps-2", "apps-3", "apps-1"), wrong)

  /** a registry: the login of the libraries gets a token, an upload is answered with `$UPLOAD` */
  private val registry =
    """docker() { if [ "$2" = --username ]; then cat > /dev/null; else grep -q valid "$DOCKER_CONFIG/config.json"; fi; }
      |curl() {
      |  local all="$*" out=""
      |  while [ $# -gt 0 ]; do if [ "$1" = -D ]; then out="$2"; fi; shift; done
      |  case "$all" in
      |    *"-X POST"*) grep -q 'Bearer tok'; printf 'HTTP/1.1 %s\r\nLocation: /v2/up/1\r\n\r\n' "$UPLOAD" > "$out" ;;
      |    *"-X DELETE"*) echo "cancelled ${all##* }" ;;
      |    */v2/) printf 'HTTP/1.1 401\r\nWWW-Authenticate: Bearer realm="https://auth.example.com/token",service="reg"\r\n\r\n' ;;
      |    *"https://auth.example.com/token?service=reg&scope=repository:acme-app-worker:pull,push"*) grep -q 'me:secret'; echo '{"token":"tok"}' ;;
      |  esac
      |}
      |CI_JOB_TOKEN=x CI_REGISTRY_USER=me CI_REGISTRY_PASSWORD=secret DOCKER_CONFIG=$WORK/docker
      |""".stripMargin

  test("the login for the images: DOCKER_AUTH_CONFIG, else the one of the libraries - if it may push"):
    def login(auth: String, upload: String) =
      bash(s"$registry UPLOAD='$upload' DOCKER_AUTH_CONFIG='$auth'; login reg.example.com acme-app-worker")
    assert(login("valid", "")._2.contains("with DOCKER_AUTH_CONFIG"))
    val (allowed, out)   = login("broken", "202 Accepted")
    assert(allowed == 0 && out.contains("with CI_REGISTRY_USER") && out.contains("cancelled https://reg.example.com/v2/up/1"), out)
    val (refused, error) = login("broken", "403 Forbidden")
    assert(refused != 0 && error.contains("no login may push"), error)

end PatchReleaseScriptTest
