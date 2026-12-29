package orchescala.helper.dev.update

import munit.FunSuite

/** What `patch-release.sh` decides - its functions run with bash, on a repository of the test. */
class PatchReleaseScriptTest extends FunSuite:

  private def script(isCompany: Boolean) =
    GenericFileGenerator.patchReleaseScripts(isCompany).toMap.apply("patch-release.sh")

  /** The functions of the script - without its steps. */
  private def functions(isCompany: Boolean): String =
    val lines = script(isCompany).linesIterator.toSeq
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
    val result = os.proc("bash", "-c", s"set -euo pipefail\nRELEASE=$release\n${functions(isCompany)}\n$commands")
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
    commit(repo, "patch-release.sh", "Update of the job")
    commit(repo, "00-docs/a.md", "Docs")
    assertEquals(bash("versions; check_unreleased", repo), 0 -> "")
    commit(repo, "code.txt", "Half a feature")
    val (exitCode, out)     = bash("versions; check_unreleased", repo)
    assert(exitCode != 0 && out.contains("Developer: Half a feature") && !out.contains("Init new"), out)
    val (rehearsal, warned) = bash("versions; check_unreleased", repo, release = false)
    assert(rehearsal == 0 && warned.startsWith("WARNING") && warned.contains("Half a feature"), warned)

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

  test("a release: nothing is pushed if the helper fails before the draft - its error stays visible"):
    val repo            = repository()
    val before          = git(repo, "rev-parse", "origin/develop")
    val broken          = s"$helper broken() { echo 'does not compile'; return 1; }"
    val (exitCode, out) = bash(s"$broken\nrelease 'Updated Orchescala' broken", repo)
    assert(exitCode != 0 && out.contains("does not compile") && out.contains("no draft"), out)
    assertEquals(git(repo, "ls-remote", "origin", "refs/heads/develop").takeWhile(!_.isWhitespace), before)

end PatchReleaseScriptTest
