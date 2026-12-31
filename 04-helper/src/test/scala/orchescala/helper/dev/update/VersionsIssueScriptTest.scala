package orchescala.helper.dev.update

import munit.FunSuite

/** `versions-issue.sh` - with the repositories of a company project and its apps, and a GitLab that notes the requests. */
class VersionsIssueScriptTest extends FunSuite:

  private def git(repo: os.Path, args: String*): Unit = os.proc("git", args).call(cwd = repo)

  /** the changelog of the shop */
  private val entries = Map(
    "1.0.0" -> "- SHOP-1: x",
    "1.0.1" -> "- [SHOP-12](https://jira.example.com/SHOP-12): x with SHOP-3 and CARD-7",
    "1.0.2" -> "- SHOP-3: again, in UTF-8. Not XSHOP-5"
  )

  /** a repository on `develop`, a commit and a tag for each release */
  private def repository(dir: os.Path, name: String, releases: (String, Map[String, String])*): os.Path =
    val repo = dir / name
    os.proc("git", "init", "-q", repo).call()
    git(repo, "config", "user.name", "Developer")
    git(repo, "config", "user.email", "developer@example.com")
    git(repo, "config", "commit.gpgsign", "false")
    git(repo, "checkout", "-q", "-b", "develop")
    // more than a pipe holds
    val old  = "- an entry\n" * 20000
    releases.foreach: (version, files) =>
      files.foreach((path, text) => os.write.over(repo / os.RelPath(path), text, createFolders = true))
      val changelog = repo / "CHANGELOG.md"
      val before    = if os.exists(changelog) then os.read(changelog).stripPrefix("# Changelog\n") else old
      os.write.over(changelog, s"# Changelog\n\n## $version - 2026-01-01\n${entries.getOrElse(version, "- x")}\n$before")
      git(repo, "add", "--all")
      git(repo, "commit", "-q", "-m", s"Released Version $version")
      git(repo, "tag", "-a", "--no-sign", s"v$version", "-m", "v")
    repo
  end repository

  private def versions(shop: String, filIs: String) =
    s"""  acmeShopWorkerVersion = "$shop" // SHOP-1
       |  acmeFilIsWorkerVersion = "$filIs" //
       |  acmeOldWorkerVersion = "" // NO WORKERS
       |  acmeShopVersion = "$shop" //
       |  acmeFilIsVersion = "" // No Processes
       |""".stripMargin

  /** runs the script after a run of the apps: `shop` is new, `fil-is` is not, `gone` cannot be read */
  private def run(
      apps: os.Path => String,
      openIssues: String = "[]",
      env: Map[String, String] = Map("ISSUE_TOKEN" -> "secret"),
      released: Boolean = true,
      security: String = "",
      filIsUses: String = "0.5.0",
      args: Seq[String] = Seq.empty
  ): (Int, String, String) =
    val dir     = os.temp.dir()
    val engines = "src/main/resources"
    repository(
      dir,
      "acme-shop",
      "1.0.0" -> Map(s"$engines/camunda/a.bpmn" -> "1", s"$engines/camunda/same.dmn" -> "1", "03-dmn/a.dmn" -> "1"),
      "1.0.1" -> Map(s"$engines/camunda/a.bpmn" -> "2", s"$engines/camunda/sub/a.groovy" -> "1", s"$engines/camunda8/a.bpmn" -> "1"),
      // not deployed
      "1.0.2" -> Map("03-dmn/a.dmn" -> "2", s"$engines/other/a.bpmn" -> "1", "src/test/resources/camunda/a.bpmn" -> "1")
    )
    repository(dir, "acme-fil-is", "2.0.0" -> Map("a.dmn" -> "1", "project/Settings.scala" -> s"  val customerOrchescalaV = \"$filIsUses\"\n"))
    val company = repository(dir, "acme-orchescala", "0.5.1" -> Map(
      "project/ProjectDef.scala"        -> """  val name = "acme-orchescala"
                                      |  val dockerBaseImage  = "ghcr.io/acme/base:1.0.2"
                                      |""".stripMargin,
      "project/Settings.scala"          -> "  val orchescalaV = \"0.15.1\"\n",
      "00-docs/CONFIG.conf"             -> s"// is it released = true?\nreleased = $released\n",
      "00-docs/VERSIONS.conf"           -> versions("1.0.1", "2.0.0"),
      "00-docs/VERSIONS_PREVIOUS.conf"  -> versions("1.0.0", "2.0.0")
    ))
    val clone   = dir / "clone"
    os.proc("git", "clone", "-q", company, clone).call()
    os.write(clone / ".gitlab" / "versions-issue.sh", GenericFileGenerator.pipelineScripts(isCompany = true, withIssue = true).toMap.apply("versions-issue.sh"), createFolders = true)
    val list    = apps(dir)
    if list.nonEmpty then os.write(clone / "apps.txt", list)
    if security.nonEmpty then os.write(clone / "security.md", security)
    // notes the requests, and that the token came by stdin and not as an argument
    val bin     = dir / "bin"
    os.write(
      bin / "curl",
      s"""#!/usr/bin/env bash
         |echo "$$*" >> "$dir/requests"
         |grep -q 'PRIVATE-TOKEN: secret' || exit 1
         |for a in "$$@"; do case "$$a" in description@*) cp "$${a#description@}" "$dir/issue.md" ;; esac; done
         |case "$$*" in
         |  *"-X "*) echo '{"id":900,"iid":7,"author":{"id":3}}' ;;
         |  *) echo '$openIssues' ;;
         |esac
         |""".stripMargin,
      createFolders = true
    )
    os.perms.set(bin / "curl", "rwxr-xr-x")
    val result  = os.proc("bash", clone / ".gitlab" / "versions-issue.sh", args).call(
      cwd = dir,
      env = Map(
        "PATH"            -> s"$bin:${sys.env("PATH")}",
        "CI_API_V4_URL"   -> "https://gitlab.example.com/api/v4",
        "CI_PROJECT_ID"   -> "42",
        "CI_PROJECT_URL"  -> "https://gitlab.example.com/acme/acme-orchescala",
        "CI_PIPELINE_URL" -> "https://gitlab.example.com/p/1",
        "ISSUE_MENTIONS"  -> "@acme/developers"
      ) ++ env,
      check = false,
      mergeErrIntoOut = true
    )
    def read(file: String) = if os.exists(dir / file) then os.read(dir / file) else ""
    if read("requests").nonEmpty then assert(!read("requests").contains("secret"), "the token is an argument")
    (result.exitCode, result.out.text(), read("requests") + read("issue.md"))
  end run

  private def allApps(dir: os.Path) =
    s"acme-shop file://$dir/acme-shop 1.0.1\nacme-fil-is file://$dir/acme-fil-is 2.0.0\nacme-gone file://$dir/acme-gone 3.0.0\n"

  test("a new issue: the versions, the changed processes, what is not released, who is informed"):
    val (code, out, issue) = run(allApps, released = false)
    assertEquals(code, 0, out)
    assert(issue.contains("-X POST --data-urlencode title=Neue Worker-Versionen (acme-orchescala 0.5.1)"), issue)
    assert(issue.contains("hat 1 Apps released: orchescala 0.15.1, Base Image 1.0.2."), issue)
    Seq("- [ ] TST", "- [ ] IMP", "- [ ] PRD").foreach(box => assert(issue.contains(box), issue))
    // as in VERSIONS.conf, with the comments and the apps that were not started
    assert(
      issue.contains(
        """```
          |  acmeShopWorkerVersion = "1.0.2"
          |  acmeFilIsWorkerVersion = "2.0.0"
          |  acmeOldWorkerVersion = "" // NO WORKERS
          |```""".stripMargin
      ),
      issue
    )
    // the next release is not released yet: in production are the previous versions
    assert(issue.contains("""  acmeShopVersion = "1.0.2" // PRD 1.0.0, Dateien geändert: camunda 2, camunda8 1"""), issue)
    assert(!issue.contains("acmeFilIsVersion"), issue)
    assert(issue.contains("- acme-fil-is: weiterhin 2.0.0\n- acme-gone: nicht lesbar"), issue)
    assert(issue.contains("Zur Information: @acme/developers"), issue)
    assert(out.contains("https://gitlab.example.com/acme/acme-orchescala/-/issues/7"), out)

  test("the tickets that are new since production - only with the configured prefixes"):
    def shop(released: Boolean, tickets: String) =
      val (code, out, issue) = run(allApps, released = released, env = Map("ISSUE_TOKEN" -> "secret", "ISSUE_TICKETS" -> tickets))
      assertEquals(code, 0, out)
      assert(issue.contains("  acmeFilIsWorkerVersion = \"2.0.0\"\n"), issue)
      issue.linesIterator.find(_.contains("acmeShopWorkerVersion")).get.trim
    // in production is 1.0.0, or 1.0.1
    assertEquals(shop(released = false, "SHOP|CARD"), "acmeShopWorkerVersion = \"1.0.2\" // CARD-7 SHOP-3 SHOP-12")
    assertEquals(shop(released = true, "SHOP|CARD"), "acmeShopWorkerVersion = \"1.0.2\" // SHOP-3")
    assertEquals(shop(released = true, "CARD"), "acmeShopWorkerVersion = \"1.0.2\"")

  test("an app that is not in production yet has no tickets - it says so"):
    val (code, out, issue) = run(
      dir =>
        repository(dir, "acme-new", "0.1.0" -> Map("a.txt" -> "1"), "0.1.1" -> Map("a.txt" -> "2"))
        s"acme-new file://$dir/acme-new 0.1.0\n"
      ,
      env = Map("ISSUE_TOKEN" -> "secret", "ISSUE_TICKETS" -> "SHOP")
    )
    assertEquals(code, 0, out)
    assert(issue.contains("  acmeNewWorkerVersion = \"0.1.1\" // neu, noch nicht in PRD\n"), issue)

  test("no process changed since production: only the workers"):
    val (code, out, issue) = run(allApps)
    assertEquals(code, 0, out)
    assert(issue.contains("### Worker-Versionen") && !issue.contains("### Prozesse"), issue)

  test("a security update says what was fixed - a normal one that it is none"):
    val (code, out, issue) = run(allApps, security = "#### orchescala\n**0.15.1**\n\n- `lib`: CVE-1\n")
    assertEquals(code, 0, out)
    assert(issue.contains("### Behobene Sicherheitslücken\n**Dieses Update ist zwingend.**\n\n#### orchescala\n**0.15.1**\n\n- `lib`: CVE-1"), issue)
    val normal             = run(allApps)._3
    assert(normal.contains("ohne Security-Fix") && !normal.contains("zwingend"), normal)

  test("the open issue of the same version is updated - no second one"):
    val (code, out, issue) = run(allApps, openIssues = found("Neue Worker-Versionen (acme-orchescala 0.5.1)"))
    assertEquals(code, 0, out)
    assert(issue.contains("-X PUT") && issue.contains("/projects/42/issues/5") && !issue.contains("-X POST"), issue)

  private def found(title: String) =
    s"""[{"id":900,"iid":5,"project_id":42,"title":"$title","author":{"id":3}}]"""

  test("an open issue with a similar title is not touched"):
    val (code, out, issue) = run(allApps, openIssues = found("Copy of Neue Worker-Versionen (acme-orchescala 0.5.1)"))
    assertEquals(code, 0, out)
    assert(issue.contains("-X POST") && !issue.contains("-X PUT"), issue)

  test("the apps were started again: an app that was released the first time is not missing"):
    val (code, out, issue) = run(allApps, filIsUses = "0.5.1")
    assertEquals(code, 0, out)
    assert(issue.contains("hat 2 Apps released") && !issue.contains("acme-fil-is: weiterhin") && issue.contains("- acme-gone"), issue)

  test("no issue: no app was started, or none has a new version"):
    val (code, out, requests) = run(_ => "")
    assert(code == 0 && out.contains("No apps were started") && requests.isEmpty, out)
    val (same, log, none)     = run(dir => s"acme-shop file://$dir/acme-shop 1.0.2\n")
    assert(same == 0 && log.contains("No app has a new version") && none.isEmpty, log)

  test("without the token it fails - a dry run only prints the issue"):
    val (code, out, _)    = run(allApps, env = Map("ISSUE_TOKEN" -> ""))
    assert(code != 0 && out.contains("ISSUE_TOKEN is missing"), out)
    val (dry, log, none) = run(allApps, env = Map("ISSUE_TOKEN" -> ""), args = Seq("--dry-run"))
    assert(dry == 0 && log.contains("### Worker-Versionen") && none.isEmpty, log)

end VersionsIssueScriptTest
