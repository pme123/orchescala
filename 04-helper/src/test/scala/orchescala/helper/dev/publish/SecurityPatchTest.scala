package orchescala.helper.dev.publish

import munit.FunSuite
import orchescala.helper.dev.publish.SecurityPatch.*

import java.time.LocalDate

/** The patch of a released version and its release from the maintenance branch - with a real git
  * repository and remote.
  */
class SecurityPatchTest extends FunSuite:

  private val image = "registry.example.com/jre"

  private def settings(baseImage: String = s"$image:1.0.0", company: String = "0.10.3") =
    s"""object Settings {
       |  val customerOrchescalaV = "$company"
       |  val orchescalaV = "0.10.2"
       |  lazy val dockerSettings = Seq(
       |    dockerBaseImage := "$baseImage",
       |    dockerBuildOptions += "--platform=linux/amd64"
       |  )
       |}
       |""".stripMargin

  private def projectDef(version: String) = s"""object ProjectDef { val version = "$version" }\n"""

  /** `develop`, `master` and the tags v1.4.0, v1.4.1 on the remote - `develop` has unreleased work
    * and a new helper.
    */
  private def withProject(body: (os.Path, Seq[String] => String) => Unit): Unit =
    val dir = os.temp.dir(prefix = "security-patch-")
    try
      val remote               = dir / "remote.git"
      val repo                 = dir / "project"
      os.proc("git", "init", "-q", "--bare", "-b", "master", remote).call(cwd = dir)
      os.proc("git", "init", "-q", "-b", "develop", repo).call(cwd = dir)
      def git(args: Seq[String]): String = os.proc("git" +: args).call(cwd = repo, stderr = os.Pipe).out.text().trim
      git(Seq("config", "user.email", "test@example.com"))
      git(Seq("config", "user.name", "test"))
      git(Seq("remote", "add", "origin", remote.toString))
      os.write(repo / "project" / "Settings.scala", settings(), createFolders = true)
      os.write(repo / "CHANGELOG.md", "# Changelog\n\n\n## 1.4.1 - 2026-11-01\n### Changed\n- something\n")
      os.write(repo / "helper.scala", "old helper")
      Seq("1.4.0", "1.4.1").foreach: version =>
        os.write.over(repo / "project" / "ProjectDef.scala", projectDef(version))
        git(Seq("add", "."))
        git(Seq("commit", "-q", "-m", s"Released Version $version"))
        git(Seq("tag", "-a", "--no-sign", s"v$version", "-m", version))
      git(Seq("branch", "master"))
      os.write(repo / "Unfinished.scala", "// work on develop")
      os.write.over(repo / "helper.scala", "new helper")
      os.write.over(repo / "project" / "ProjectDef.scala", projectDef("1.5.0-SNAPSHOT"))
      git(Seq("add", "."))
      git(Seq("commit", "-q", "-m", "work on develop"))
      git(Seq("push", "-q", "--tags", "origin", "develop", "master"))
      body(repo, git)
    finally os.remove.all(dir)

  private val newImage = Versions(baseImage = Some(s"$image:1.0.1"))

  test("the options of the command"):
    assertEquals(versions("i:1", Seq.empty), Right(Versions(Some("i:1"))))
    assertEquals(
      versions("i:1", Seq("--orchescala", "0.10.4", "--company", "0.10.5")),
      Right(Versions(Some("i:1"), Some("0.10.5"), Some("0.10.4")))
    )
    assertEquals(versions("i:1", Seq("--company", "0.10.4-1")).map(_.company), Right(Some("0.10.4-1")))
    assertEquals(versions("i:1", Seq("--company")), Left("--company"))
    assertEquals(versions("i:1", Seq("--company", "0.10.5-SNAPSHOT")), Left("--company 0.10.5-SNAPSHOT"))
    assertEquals(versions("i:1", Seq("--other", "1.0.0")), Left("--other 1.0.0"))

  test("only the versions change in Settings.scala"):
    val (code, changes) = patched(settings(), Versions(Some(s"$image:1.0.1"), company = Some("0.10.5")))
    assertEquals(code, settings(s"$image:1.0.1", "0.10.5"))
    assertEquals(changes.map(_.toString), Seq(s"Base image: $image:1.0.0 -> $image:1.0.1", "Company: 0.10.3 -> 0.10.5"))
    assertEquals(patched(settings(), Versions(Some(s"$image:1.0.0"))), settings() -> Seq.empty)

  test("a patch never goes back, and needs a fixed value"):
    def failure(code: String, versions: Versions) = intercept[IllegalStateException](patched(code, versions)).getMessage
    assertEquals(
      failure(settings(s"$image:1.0.10"), Versions(Some(s"$image:1.0.9"))),
      s"Base image: $image:1.0.9 is older than $image:1.0.10 - a patch never goes back."
    )
    assertEquals(
      failure(settings(), Versions(company = Some("0.9.9"))),
      "Company: 0.9.9 is older than 0.10.3 - a patch never goes back."
    )
    assertEquals(
      failure("dockerBaseImage := ProjectDef.dockerBaseImage", newImage),
      "Base image: no fixed value in project/Settings.scala - set it there by hand."
    )
    // a security patch is newer than its release
    assertEquals(patched(settings(), Versions(company = Some("0.10.3-1")))._2.size, 1)
    assertEquals(
      failure(settings(company = "0.10.3-2"), Versions(company = Some("0.10.3-1"))),
      "Company: 0.10.3-1 is older than 0.10.3-2 - a patch never goes back."
    )
    // the base image of orchescala needs its entrypoint - only a release that has it can get the image
    val orchescalaImage = Versions(Some("ghcr.io/pme123/orchescala-base-image:1.0.1"))
    assert(failure(settings(), orchescalaImage).contains("needs `dockerEntrypoint"))
    val withEntrypoint  = settings() + """dockerEntrypoint := "/opt/sbin/entrypoint.sh" +: dockerEntrypoint.value"""
    assertEquals(patched(withEntrypoint, orchescalaImage)._2.size, 1)
    // the digest does not hide an older version
    val current = patched(withEntrypoint, Versions(Some("ghcr.io/pme123/orchescala-base-image:1.0.1@sha256:b")))._1
    assert(
      failure(current, Versions(Some("ghcr.io/pme123/orchescala-base-image:1.0.0@sha256:a"))).contains("a patch never goes back")
    )
    assertEquals(patched(current, Versions(Some("ghcr.io/pme123/orchescala-base-image:1.0.2@sha256:c")))._2.size, 1)
    // another image: its version says nothing about the old one
    assertEquals(patched(settings(), Versions(Some("other/jre:0.1.0")))._2.size, 1)

  test("the CHANGELOG entry - one entry, also if the command runs again"):
    val day    = LocalDate.of(2026, 12, 21)
    val before = "# Changelog\n\n## 1.4.1 - 2026-11-01\n- something\n"
    val once   = changelog(before, "1.4.1-1", Seq(Change("Base image", "a", "b")), day)
    assertEquals(
      once,
      "# Changelog\n\n## 1.4.1-1 - 2026-12-21\n### Security\n- Base image: a -> b\n\n## 1.4.1 - 2026-11-01\n- something\n"
    )
    val twice  = changelog(once, "1.4.1-1", Seq(Change("Company", "c", "d")), day)
    assertEquals("## 1\\.4\\.1-1 ".r.findAllIn(twice).size, 1)
    assert(twice.contains("- Company: c -> d") && twice.contains("- Base image: a -> b"), twice)
    // the next one goes on top of the last patch
    val next   = changelog(once, "1.4.1-2", Seq(Change("Base image", "b", "c")), day)
    assert(next.startsWith("# Changelog\n\n## 1.4.1-2 - 2026-12-21\n### Security\n- Base image: b -> c\n\n## 1.4.1-1 - "), next)
    assertEquals(changelog("# Changelog\n", "0.1.1", Seq(Change("x", "a", "b")), day), "# Changelog\n\n## 0.1.1 - 2026-12-21\n### Security\n- x: a -> b\n")

  test("patch: a maintenance branch from the release - nothing of develop, but the new helper"):
    withProject: (repo, git) =>
      val patch = run("1.4.1", newImage, repo)
      assertEquals(patch.map(_._1), Some("1.4.1-1"))
      assertEquals(patch.toSeq.flatMap(_._2.map(_.what)), Seq("Base image"))
      assertEquals(git(Seq("branch", "--show-current")), "maintenance/1.4.1")
      assertEquals(git(Seq("rev-parse", "HEAD~1")), git(Seq("rev-parse", "v1.4.1^{commit}")))
      assertEquals(
        git(Seq("diff", "--name-only", "v1.4.1", "HEAD")).linesIterator.toSeq,
        Seq("CHANGELOG.md", "helper.scala", "project/Settings.scala")
      )
      assertEquals(os.read(repo / "project" / "Settings.scala"), settings(s"$image:1.0.1"))
      assertEquals(os.read(repo / "helper.scala"), "new helper")
      assert(!os.exists(repo / "Unfinished.scala"))
      assert(os.read(repo / "CHANGELOG.md").contains("## 1.4.1-1 - "), os.read(repo / "CHANGELOG.md"))
      // committed, not pushed
      assertEquals(git(Seq("status", "--porcelain")), "")
      assertEquals(git(Seq("ls-remote", "--heads", "origin", "maintenance/*")), "")

  test("patch: an older release - the next number of the line is released already, with other changes"):
    withProject: (repo, git) =>
      assertEquals(run("1.4.0", newImage, repo).map(_._1), Some("1.4.0-1"))
      assertEquals(git(Seq("branch", "--show-current")), "maintenance/1.4.0")
      assertEquals(git(Seq("rev-parse", "HEAD~1")), git(Seq("rev-parse", "v1.4.0^{commit}")))

  test("patch: nothing to patch - no branch"):
    withProject: (repo, git) =>
      assertEquals(run("1.4.1", Versions(Some(s"$image:1.0.0")), repo), None)
      assertEquals(git(Seq("branch", "--show-current")), "develop")
      assertEquals(git(Seq("branch", "--list", "maintenance/*")), "")

  test("patch: refused with uncommitted changes and for a version that is not released"):
    withProject: (repo, git) =>
      def failure(version: String) = intercept[IllegalStateException](run(version, newImage, repo)).getMessage
      assert(failure("1.4.2").startsWith("1.4.2 is not released"), failure("1.4.2"))
      assert(failure("1.4.2").contains("(last release: 1.4.1)"), failure("1.4.2"))
      assert(failure("1.5.0-SNAPSHOT").contains("is no released version"), failure("1.5.0-SNAPSHOT"))
      assert(failure("abc").contains("is no released version"), failure("abc"))
      assert(failure("1.4.1-1").contains("counted up from 1.4.1"), failure("1.4.1-1"))
      os.write.append(repo / "CHANGELOG.md", "edited")
      assert(failure("1.4.1").startsWith("Uncommitted changes"))
      assertEquals(git(Seq("branch", "--show-current")), "develop")

  test("the release from the maintenance branch - develop and master stay as they are"):
    withProject: (repo, git) =>
      val before = Seq("develop", "master").map(b => git(Seq("rev-parse", b)))
      run("1.4.1", newImage, repo)
      val branch = ReleaseBranch.verify("1.4.1-1", repo)
      val file   = repo / "project" / "ProjectDef.scala"
      PublishHelper.verifyNextVersion("1.4.1-1", repo, _ => fail("no question for the next security patch"))
      PublishHelper.pushBranch(branch, repo)
      PublishHelper.replaceVersion("1.4.1-1", file)
      PublishHelper.git("1.4.1-1", PublishHelper.replaceVersion(_, file), branch, repo)
      assertEquals(git(Seq("branch", "--show-current")), "maintenance/1.4.1")
      assertEquals(Seq("develop", "master").map(b => git(Seq("rev-parse", b))), before)
      assertEquals(Seq("develop", "master").map(b => git(Seq("rev-parse", s"origin/$b"))), before)
      assert(git(Seq("show", "v1.4.1-1:project/ProjectDef.scala")).contains("\"1.4.1-1\""))
      // no SNAPSHOT version after it: the branch is the released patch
      assertEquals(git(Seq("rev-parse", "HEAD")), git(Seq("rev-parse", "v1.4.1-1^{commit}")))
      assertEquals(git(Seq("rev-parse", "HEAD")), git(Seq("rev-parse", "origin/maintenance/1.4.1")))
      assert(git(Seq("ls-remote", "--tags", "origin", "v1.4.1-1")).nonEmpty)

      // the next patch, from another clone's point of view: the branch is on the remote only
      git(Seq("checkout", "-q", "develop"))
      git(Seq("branch", "-q", "-D", "maintenance/1.4.1"))
      val second = run("1.4.1", Versions(Some(s"$image:1.0.2")), repo)
      assertEquals(second.map(_._1), Some("1.4.1-2"))
      assertEquals(second.toSeq.flatMap(_._2.map(_.from)), Seq(s"$image:1.0.1"))
      assertEquals(git(Seq("rev-parse", "HEAD~1")), git(Seq("rev-parse", "origin/maintenance/1.4.1")))

  test("the next patch without its branch - from the tag of the last patch"):
    withProject: (repo, git) =>
      run("1.4.1", newImage, repo)
      git(Seq("tag", "--no-sign", "v1.4.1-1"))
      git(Seq("checkout", "-q", "develop"))
      git(Seq("branch", "-q", "-D", "maintenance/1.4.1"))
      assertEquals(run("1.4.1", Versions(Some(s"$image:1.0.2")), repo).map(_._1), Some("1.4.1-2"))
      assertEquals(git(Seq("rev-parse", "HEAD~1")), git(Seq("rev-parse", "v1.4.1-1^{commit}")))

  test("the release from develop - as before: merged into master, the next minor SNAPSHOT"):
    withProject: (repo, git) =>
      val file   = repo / "project" / "ProjectDef.scala"
      val branch = ReleaseBranch.verify("1.5.0", repo)
      PublishHelper.replaceVersion("1.5.0", file)
      PublishHelper.git("1.5.0", PublishHelper.replaceVersion(_, file), branch, repo)
      assertEquals(git(Seq("branch", "--show-current")), "develop")
      assert(os.read(file).contains("\"1.6.0-SNAPSHOT\""), os.read(file))
      assertEquals(git(Seq("rev-parse", "master")), git(Seq("rev-parse", "v1.5.0^{commit}")))
      assertEquals(git(Seq("rev-parse", "develop")), git(Seq("rev-parse", "origin/develop")))
      assertEquals(git(Seq("rev-parse", "master")), git(Seq("rev-parse", "origin/master")))

  test("a release from another branch or of another version is refused"):
    withProject: (repo, git) =>
      def failure(version: String) = intercept[IllegalStateException](ReleaseBranch.verify(version, repo)).getMessage
      assert(failure("1.4.1-1").contains("it is released from maintenance/1.4.1, not from `develop`"), failure("1.4.1-1"))
      git(Seq("checkout", "-q", "-b", "feature/x"))
      assert(failure("1.5.0").contains("not from `feature/x`"))
      git(Seq("checkout", "-q", "-b", "maintenance/1.4.x")) // a line is no release
      assert(failure("1.4.1-1").contains("not from `maintenance/1.4.x`"))
      git(Seq("checkout", "-q", "-b", "maintenance/1.4.1"))
      assertEquals(failure("1.5.0"), "1.5.0 is no version of the branch maintenance/1.4.1.")
      assertEquals(failure("1.4.1"), "1.4.1 is no version of the branch maintenance/1.4.1.")
      assertEquals(failure("1.4.0-1"), "1.4.0-1 is no version of the branch maintenance/1.4.1.")

  test("a security patch is no snapshot"):
    assertEquals(
      Seq("1.4.1", "1.4.1-1", "1.4.1-SNAPSHOT", "1.4.1-RC1").map(ReleaseBranch.isSnapshot),
      Seq(false, false, true, true)
    )

end SecurityPatchTest
