package orchescala.helper.dev.publish

import munit.FunSuite

class PublishHelperTest extends FunSuite:

  /** A git repository with one committed file and a CHANGELOG. */
  private def repo(): os.Path =
    val dir = os.temp.dir(prefix = "orchescala-release-")
    def git(args: String*) = os.proc("git" +: args).call(cwd = dir)
    git("init", "-q")
    git("config", "user.email", "test@example.com")
    git("config", "user.name", "test")
    os.write(dir / "build.sbt", "version := \"1.0.0\"")
    os.write(dir / "CHANGELOG.md", "# Changelog")
    git("add", ".")
    git("commit", "-q", "-m", "init")
    dir

  test("verifyVersion - a security patch has a number from 1, without leading zeros"):
    Seq("1.2.3", "1.2.3-SNAPSHOT", "1.2.3-RC1", "1.2.3-1", "1.2.3-12").foreach(PublishHelper.verifyVersion)
    Seq("1.2", "1.2.3-0", "1.2.3-01").foreach: version =>
      intercept[IllegalArgumentException](PublishHelper.verifyVersion(version))

  test("ReleaseBranch.of - develop and the maintenance branch of a release only"):
    assertEquals(ReleaseBranch.of("develop"), Some(ReleaseBranch.Develop))
    assertEquals(ReleaseBranch.of("maintenance/1.2.3").map(_.name), Some("maintenance/1.2.3"))
    Seq("", "master", "maintenance/1.2.3-1", "maintenance/1.2.3-SNAPSHOT", "maintenance/x").foreach: branch =>
      assertEquals(ReleaseBranch.of(branch), None, branch)

  test("a release refuses uncommitted changes - `git commit -a` took them into the release"):
    val dir = repo()
    os.write.over(dir / "build.sbt", "version := \"1.1.0\" // unfinished work")
    val error = intercept[IllegalStateException](WorkingTree.verifyCleanWorkingTree(dir))
    assert(error.getMessage.contains("build.sbt"), error.getMessage)

  test("the edited CHANGELOG and untracked files are fine"):
    val dir = repo()
    os.write.over(dir / "CHANGELOG.md", "# Changelog\n## 1.1.0")
    os.write(dir / "notes.txt", "not tracked")
    WorkingTree.verifyCleanWorkingTree(dir)

  private val tags = Seq("v1.9.18", "v1.9.19", "v1.8.3", "not-a-release")

  test("the next patch, minor or major follows the releases"):
    assertEquals(PublishHelper.nextVersionProblem("1.9.20", tags), None)
    assertEquals(PublishHelper.nextVersionProblem("1.10.0", tags), None)
    assertEquals(PublishHelper.nextVersionProblem("2.0.0", tags), None)

  test("a patch of an older line - e.g. 1.9.20 when 1.10.0 is released already"):
    assertEquals(PublishHelper.nextVersionProblem("1.9.20", tags :+ "v1.10.0"), None)
    assertEquals(PublishHelper.nextVersionProblem("1.8.4", tags), None)

  test("a typo is found - 1.19.20 was released for 1.9.20"):
    val problem = PublishHelper.nextVersionProblem("1.19.20", tags)
    assert(problem.exists(_.contains("expected 1.9.20, 1.10.0, 2.0.0")), problem)

  test("a skipped or repeated version is found"):
    assert(PublishHelper.nextVersionProblem("1.9.21", tags).isDefined)
    assert(PublishHelper.nextVersionProblem("1.9.19", tags).isDefined)
    assert(PublishHelper.nextVersionProblem("1.11.0", tags).isDefined)

  test("a security patch follows its release - also of an older one"):
    assertEquals(PublishHelper.nextVersionProblem("1.9.18-1", tags), None)
    assertEquals(PublishHelper.nextVersionProblem("1.9.18-2", tags :+ "v1.9.18-1"), None)
    val skipped = PublishHelper.nextVersionProblem("1.9.18-3", tags :+ "v1.9.18-1")
    assert(skipped.exists(_.contains("(last: 1.9.18-1) - expected 1.9.18-2")), skipped)
    val repeated = PublishHelper.nextVersionProblem("1.9.18-1", tags :+ "v1.9.18-1")
    assert(repeated.exists(_.contains("expected 1.9.18-2")), repeated)
    val unknown = PublishHelper.nextVersionProblem("1.9.17-1", tags)
    assert(unknown.exists(_.contains("1.9.17 - but this version is not released")), unknown)

  test("a security patch does not count for the next version"):
    val patched = tags ++ Seq("v1.9.19-1", "v1.9.19-2")
    assertEquals(PublishHelper.nextVersionProblem("1.9.20", patched), None)
    assertEquals(PublishHelper.nextVersionProblem("1.10.0", patched), None)
    assert(PublishHelper.nextVersionProblem("1.9.21", patched).isDefined)
    assertEquals(PublishHelper.lastRelease(patched), Some("1.9.19-2"))

  test("no releases yet, or a SNAPSHOT: nothing to check"):
    assertEquals(PublishHelper.nextVersionProblem("0.1.0", Seq.empty), None)
    assertEquals(PublishHelper.nextVersionProblem("1.19.20-SNAPSHOT", tags), None)

  test("a failed fetch of the tags is said - the local tags may be behind"):
    val dir      = repo()
    os.proc("git", "remote", "add", "origin", "/no/such/repo.git").call(cwd = dir) // unreachable
    val warnings = collection.mutable.ListBuffer.empty[String]
    PublishHelper.verifyNextVersion("1.0.0", dir, _ => true, warn = warnings += _)
    assertEquals(warnings.size, 1)
    assert(warnings.head.contains("could not fetch the tags"), warnings.head)

  test("against the tags of the repository - stops without a yes"):
    val dir = repo()
    os.proc("git", "tag", "--no-sign", "v1.9.19").call(cwd = dir)
    PublishHelper.verifyNextVersion("1.9.20", dir, _ => fail("no question for the next patch"))
    PublishHelper.verifyNextVersion("1.19.20", dir, _ => true) // continued on a yes
    val error = intercept[IllegalArgumentException]:
      PublishHelper.verifyNextVersion("1.19.20", dir, _ => false)
    assert(error.getMessage.contains("release stopped"), error.getMessage)

end PublishHelperTest
