#!/usr/bin/env -S scala shebang

//> using dep io.github.pme123::orchescala-helper:0.9.0-SNAPSHOT

import orchescala.helper.dev.publish.ChangeLogUpdater

@main
def release(version: String): Unit =
  println(s"Publishing orchescala: $version")

  val releaseVersion = """^(\d+)\.(\d+)\.(\d+)(-.*)?$"""
  if !version.matches(releaseVersion) then
    throw new IllegalArgumentException(
      """Your Version has not the expected format (2.1.2(-SNAPSHOT))
        |Command is ./helper.scala <VERSION>
        |""".stripMargin
    )
  securityHint(version) // before the draft stops the release
  ChangeLogUpdater.verifyChangelog(version)

  replaceVersion(version)

  val isSnapshot = version.contains("-")
  runInConsole("sbt", "--server", "-J-Xmx3G", "docs/mdoc") // compiles the scala snippets of the documentation

  if !isSnapshot then
 //   runInConsole("sbt", "--server", "-J-Xmx3G", "publishSigned")
    runInConsole("git", "fetch", "--all")
    runInConsole("git", "commit", "-a", "-m", s"Released Version $version")
    runInConsole("git", "tag", "-a", s"v$version", "-m", s"Version $version")
    runInConsole("git", "checkout", "master")
    runInConsole("git", "merge", "develop")
    runInConsole("git", "push", "--tags")
    runInConsole("git", "checkout", "develop")
    val pattern = """^(\d+)\.(\d+)\.(\d+)$""".r

    val newVersion = version match
      case pattern(major, minor, _) =>
        s"$major.${minor.toInt + 1}.0-SNAPSHOT"
    replaceVersion(newVersion)
    runInConsole("git", "commit", "-a", "-m", s"Init new Version $newVersion")
    runInConsole("git", "push", "--all")
    println(s"Published Version: $version")
  else
    runInConsole("sbt", "--server", "-J-Xmx3G", "publishLocal")
  end if
end release

/** The companies release their apps at night only for a version with the section `### Security`. */
private def securityHint(version: String): Unit =
  def git(args: String*) = os.proc("git", args).call(check = false, stderr = os.Pipe).out.lines()
  val entry   = os.read.lines(os.pwd / "CHANGELOG.md").dropWhile(!_.startsWith(s"## $version ")).drop(1).takeWhile(!_.startsWith("## "))
  val last    = git("tag", "--list", "v*", "--sort=-v:refname").find(_.matches("""v\d+\.\d+\.\d+"""))
  val changed = last.toSeq.flatMap: tag =>
    git("diff", "-U0", tag, "--", "project/security-patches.txt", "project/Dependencies.scala")
      .filter(line => line.matches("""\+(\w+ +[\w.-]+:.*# .*|.*val baseImageVersion .*)"""))
  if changed.nonEmpty && !entry.exists(_.trim == "### Security") then
    println(
      s"""
         |=== Raised for security since ${last.mkString}:
         |${changed.mkString("\n")}
         |With the section '### Security' in the CHANGELOG, the companies release all their apps in the next night.
         |Without it nothing happens, the apps get it with their next release or by hand.
         |""".stripMargin
    )
end securityHint

private def replaceVersion(newVersion: String) =
  val versionsPath = os.pwd / "version"
  os.write.over(versionsPath, newVersion)

private def runInConsole(proc: String*) =
  println(proc.mkString(" "))
  val result = os.proc(proc).call()
  println(result.out.text())
