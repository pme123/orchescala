package orchescala.helper.dev.update

import munit.FunSuite

/** `release.sh` - a release by hand: with a remote of the test, and stubs for the helper and sbt. */
class ReleaseScriptTest extends FunSuite:

  private case class Project(dir: os.Path):
    val repo: os.Path = dir / "acme-app"
    val origin        = dir / "origin.git"

    def git(args: String*): String = os.proc("git", args).call(cwd = repo).out.trim()

    def work(file: String): Unit =
      os.write.append(repo / file, "x\n")
      git("add", "--all")
      git("commit", "-q", "-m", s"Work on $file")
      git("push", "-q", "origin", "develop")

    /** what GitLab does with the merge request */
    def merge(version: String, squash: Boolean = false): Unit =
      git("checkout", "-q", "develop")
      if squash then
        git("merge", "-q", "--squash", s"release/$version")
        git("commit", "-q", "-m", s"Release $version")
      else git("merge", "-q", "--no-ff", "-m", s"Merge branch 'release/$version' into 'develop'", s"release/$version")
      git("push", "-q", "origin", "develop")
    end merge

    def run(args: String*)(using env: Map[String, String] = Map.empty): (Int, String) =
      val result = os.proc("bash", ".gitlab/release.sh", args).call(
        cwd = repo,
        // not the variables of the pipeline that runs this test
        env = Map(
          "PATH"               -> s"${dir / "bin"}:${sys.env("PATH")}",
          "CI_JOB_TOKEN"       -> "",
          "CI_PIPELINE_SOURCE" -> "push",
          "CI_PROJECT_URL"     -> "https://gitlab.example.com/acme/acme-app",
          "GITLAB_USER_LOGIN"  -> "me"
        ) ++ env,
        check = false,
        mergeErrIntoOut = true
      )
      result.exitCode -> result.out.text()
    end run

    def prepare(releaseType: String = "patch"): Unit =
      val (code, out) = run("--prepare", releaseType)
      assertEquals(code, 0, out)

    def branches: Seq[String] = git("ls-remote", "origin", "refs/heads/release/*").linesIterator.map(_.split("refs/heads/").last).toSeq
    def isReleased(version: String): Boolean = git("ls-remote", "origin", s"refs/tags/v$version").nonEmpty
    def testedSinceLastCheck(): Boolean =
      val file   = dir / "tested"
      val result = os.exists(file)
      os.remove(file)
      result
    end testedSinceLastCheck
  end Project

  private def executable(file: os.Path, content: String): Unit =
    os.write(file, content, createFolders = true)
    os.perms.set(file, "rwxr-xr-x")

  /** released as 1.9.10 - by number the newest, not by text */
  private def project(isCompany: Boolean = false): Project =
    val p = Project(os.temp.dir())
    os.proc("git", "init", "-q", "--bare", p.origin).call()
    os.proc("git", "config", "receive.advertisePushOptions", "true").call(cwd = p.origin)
    executable(
      p.origin / "hooks" / "gitlab",
      s"""#!/usr/bin/env bash
         |[ "$${GIT_PUSH_OPTION_COUNT:-0}" != 0 ] || exit 0
         |for ((i = 0; i < GIT_PUSH_OPTION_COUNT; i++)); do name=GIT_PUSH_OPTION_$$i; echo "$${!name}" >> "${p.dir}/options"; done
         |echo "https://gitlab.example.com/acme/acme-app/-/merge_requests/7"
         |""".stripMargin
    )
    os.move(p.origin / "hooks" / "gitlab", p.origin / "hooks" / "post-receive")
    executable(p.dir / "bin" / "sbt", s"""#!/usr/bin/env bash\n[ -z "$${SBT_FAILS:-}" ] || exit 1\ntouch "${p.dir}/tested"\n""")
    os.proc("git", "init", "-q", p.repo).call()
    p.git("config", "user.name", "Developer")
    p.git("config", "user.email", "developer@example.com")
    p.git("config", "commit.gpgsign", "false")
    p.git("checkout", "-q", "-b", "develop")
    os.write(p.repo / "CHANGELOG.md", "# Changelog\n\n## 1.9.10 - 2026-01-02\n- x\n\n## 1.9.9 - 2026-01-01\n- y\n")
    os.write(p.repo / "build.sbt", "")
    os.write(p.repo / "project" / "ProjectDef.scala", "  val name = \"acme-app\"\n", createFolders = true)
    os.write(p.repo / "project" / "Settings.scala", "")
    executable(p.repo / ".gitlab" / "release.sh", GenericFileGenerator.pipelineScripts(isCompany).toMap.apply("release.sh"))
    // like `publish`: a draft and an error, or the release
    val helper =
      s"""//> using dep acme::acme-orchescala-helper:1.10.0-SNAPSHOT
         |[ -z "$$(git status --porcelain)" ] || { echo "not committed"; exit 1; }
         |[ -z "$${HELPER_FAILS:-}" ] || { echo "does not compile"; exit 1; }
         |if ! grep -q "^## $$2 " CHANGELOG.md; then
         |  { printf '# Changelog\\n\\n//---DRAFT start\\n## %s - 2026-01-03\\n- new\\n//---DRAFT end\\n' "$$2"; tail -n +2 CHANGELOG.md; } > "${p.dir}/new"
         |  mv "${p.dir}/new" CHANGELOG.md
         |  exit 1
         |fi
         |git tag -a --no-sign "v$$2" -m v
         |git push -q origin "v$$2"
         |""".stripMargin
    executable(p.repo / "helper.scala", if isCompany then helper else s"#!/usr/bin/env bash\n${helper.linesIterator.drop(1).mkString("\n")}\n")
    // the company project starts its own helper with the last release of itself
    if isCompany then
      executable(
        p.dir / "bin" / "scala",
        s"""#!/usr/bin/env bash
           |[ "$$1" = shebang ] || exit 1
           |head -n 1 "$$2" >> "${p.dir}/helpers"
           |tail -n +2 "$$2" > "${p.dir}/helper"; shift 2
           |exec bash "${p.dir}/helper" "$$@"
           |""".stripMargin
      )
    p.git("add", "--all")
    p.git("commit", "-q", "-m", "Released Version 1.9.10")
    Seq("1.9.9", "1.9.10", "1.9.10-1").foreach(v => p.git("tag", "-a", "--no-sign", s"v$v", "-m", "v"))
    p.git("commit", "-q", "--allow-empty", "-m", "Init new Version 1.10.0-SNAPSHOT")
    p.git("remote", "add", "origin", p.origin.toString)
    p.git("push", "-q", "origin", "develop", "--tags")
    p
  end project

  test("prepare: a merge request with the version and the changelog - develop stays"):
    val p      = project()
    p.work("a.txt")
    val before = p.git("ls-remote", "origin", "refs/heads/develop")
    p.prepare()
    assert(p.testedSinceLastCheck())
    assertEquals(p.branches, Seq("release/1.9.11"))
    assertEquals(p.git("ls-remote", "origin", "refs/heads/develop"), before)
    assertEquals(p.git("show", "--name-only", "--format=", "release/1.9.11"), "CHANGELOG.md")
    val log    = p.git("show", "release/1.9.11:CHANGELOG.md")
    assert(log.contains("## 1.9.11 - ") && !log.contains("DRAFT"), log)
    val options = os.read.lines(p.dir / "options")
    Seq(
      "merge_request.create",
      "merge_request.target=develop",
      "merge_request.title=Release 1.9.11 (last release: 1.9.10)",
      "merge_request.assign=me"
    ).foreach(o => assert(options.contains(o), s"$o: $options"))
    // the changes of somebody in it are not overwritten
    p.git("checkout", "-q", "develop")
    val (code, out) = p.run("--prepare", "patch")
    assert(code != 0 && out.contains("already there"), out)
    // closed and deleted: again, in the same clone - a runner keeps it
    p.git("push", "-q", "origin", "--delete", "release/1.9.11")
    p.prepare()
    assertEquals(p.branches, Seq("release/1.9.11"))

  test("the next version: by the type - an unknown one is an error"):
    Seq("minor" -> "1.10.0", "major" -> "2.0.0").foreach: (releaseType, version) =>
      val p = project()
      p.work("a.txt")
      p.prepare(releaseType)
      assertEquals(p.branches, Seq(s"release/$version"))
    val p           = project()
    p.work("a.txt")
    val (code, out) = p.run("--prepare", "1.2.3")
    assert(code != 0 && out.contains("Usage") && p.branches.isEmpty, out)

  test("red tests: no merge request, develop stays - then it is started again"):
    val p           = project()
    p.work("a.txt")
    val before      = p.git("ls-remote", "origin", "refs/heads/develop")
    val (code, out) = p.run("--prepare", "patch")(using Map("SBT_FAILS" -> "1"))
    assert(code != 0 && out.contains("=== Tests") && !out.contains("=== CHANGELOG"), out)
    assertEquals(p.branches, Seq.empty)
    assertEquals(p.git("ls-remote", "origin", "refs/heads/develop"), before)
    assertEquals(p.git("status", "--porcelain"), "")
    p.prepare()
    assertEquals(p.branches, Seq("release/1.9.11"))

  test("prepare stops: nothing new, not on develop, an error of the helper"):
    val p                    = project()
    val (nothing, outEmpty)  = p.run("--prepare", "patch")
    assert(nothing != 0 && outEmpty.contains("nothing new"), outEmpty)
    p.work("a.txt")
    val (failed, outFailed)  = p.run("--prepare", "patch")(using Map("HELPER_FAILS" -> "1"))
    assert(failed != 0 && outFailed.contains("does not compile") && outFailed.contains("no draft"), outFailed)
    p.git("checkout", "-q", "-b", "other")
    val (branch, outBranch)  = p.run("--prepare", "patch")
    assert(branch != 0 && outBranch.contains("from develop"), outBranch)
    assertEquals(p.branches, Seq.empty)

  test("the merge releases it, with the adjusted changelog - only once"):
    Seq(false, true).foreach: isCompany =>
      val p           = project(isCompany)
      p.work("a.txt")
      p.prepare()
      assert(p.testedSinceLastCheck())
      os.write.over(p.repo / "CHANGELOG.md", os.read(p.repo / "CHANGELOG.md").replace("- new", "- better"))
      p.git("commit", "-q", "-a", "-m", "Update CHANGELOG.md")
      p.merge("1.9.11")
      val (code, out) = p.run("--publish")
      assertEquals(code, 0, out)
      // the code of the draft was tested before the merge request
      assert(p.isReleased("1.9.11") && !p.testedSinceLastCheck() && out.contains("Done before the merge request"), out)
      assert(os.read(p.repo / "CHANGELOG.md").contains("- better"))
      val (again, outAgain) = p.run("--publish")
      assert(again != 0 && outAgain.contains("already released"), outAgain)
      if isCompany then
        assertEquals(os.read.lines(p.dir / "helpers").distinct, Seq("//> using dep acme::acme-orchescala-helper:1.9.10"))

  test("newer commits are tested before the release - red tests release nothing, then it is started again"):
    val p             = project()
    p.work("a.txt")
    p.prepare()
    p.merge("1.9.11")
    p.work("later.txt")
    val web           = Map("CI_PIPELINE_SOURCE" -> "web")
    assert(p.testedSinceLastCheck()) // by prepare
    val (code, out)   = p.run("--publish")(using web + ("SBT_FAILS" -> "1"))
    assert(code != 0 && out.contains("=== Tests") && !out.contains("=== Release"), out)
    assert(!p.isReleased("1.9.11"))
    assertEquals(p.run("--publish")(using web)._1, 0)
    assert(p.isReleased("1.9.11") && p.testedSinceLastCheck())

  test("the tests run again, if the merge changed the code - not if it is started by hand with the same code"):
    Seq(true, false).foreach: isChanged =>
      val p           = project()
      p.work("a.txt")
      p.prepare()
      assert(p.testedSinceLastCheck())
      p.git("checkout", "-q", "develop")
      p.git("merge", "-q", "--no-ff", "--no-commit", "release/1.9.11")
      if isChanged then
        os.write.append(p.repo / "a.txt", "changed in the merge\n")
        p.git("add", "--all")
      p.git("commit", "-q", "-m", "Merge branch 'release/1.9.11' into 'develop'")
      p.git("push", "-q", "origin", "develop")
      val (code, out) = p.run("--publish")(using if isChanged then Map.empty else Map("CI_PIPELINE_SOURCE" -> "web"))
      assertEquals(code, 0, out)
      assertEquals(p.testedSinceLastCheck(), isChanged)
      assert(p.isReleased("1.9.11"), out)

  test("commits after the draft: they are not released without an entry - by hand with a warning"):
    val p                 = project()
    p.work("a.txt")
    p.prepare()
    p.git("checkout", "-q", "develop")
    p.work("later.txt")
    p.work(".gitlab-ci.yml")
    p.merge("1.9.11")
    assert(p.testedSinceLastCheck())
    val (code, out)       = p.run("--publish")
    assert(code != 0 && out.contains("Developer: Work on later.txt") && !out.contains("Work on a.txt") && !out.contains(".gitlab-ci.yml"), out)
    assert(!p.isReleased("1.9.11") && !p.testedSinceLastCheck())
    // the next one cannot be prepared before
    val (next, outNext)   = p.run("--prepare", "patch")
    assert(next != 0 && outNext.contains("RELEASE_TYPE publish"), outNext)
    val (hand, outHand)   = p.run("--publish")(using Map("CI_PIPELINE_SOURCE" -> "web"))
    assert(hand == 0 && outHand.contains("WARNING: these commits") && p.isReleased("1.9.11") && p.testedSinceLastCheck(), outHand)

  test("a squashed merge request: nobody knows if commits are missing in the changelog - released only by hand"):
    val p           = project()
    p.work("a.txt")
    p.prepare()
    p.merge("1.9.11", squash = true)
    val (code, out) = p.run("--publish")
    assert(code != 0 && out.contains("squashed?") && !p.isReleased("1.9.11"), out)
    assert(p.testedSinceLastCheck()) // by prepare
    val (hand, log) = p.run("--publish")(using Map("CI_PIPELINE_SOURCE" -> "web"))
    assert(hand == 0 && log.contains("WARNING") && p.isReleased("1.9.11") && p.testedSinceLastCheck(), log)

end ReleaseScriptTest
