package orchescala.helper.dev.publish

import orchescala.api.VersionConfig
import orchescala.helper.util.SbtConfig

import java.time.LocalDate

/** `./helper.scala patch <release>`: a security patch of a released version that changes only
  * versions - the base image and, if asked for, the company and orchescala version. Nothing of
  * `develop` gets in, and nothing of the releases after it.
  *
  * The patch of `1.2.3` is `1.2.3-1`, the next one `1.2.3-2` - the next number of the line (`1.2.4`)
  * is often released already, with other changes.
  *
  * It works on the maintenance branch of the release (`maintenance/1.2.3`), created from its tag, and
  * commits there. Nothing is pushed or released.
  */
object SecurityPatch:

  /** The versions to set - None: as it is. */
  final case class Versions(
      baseImage: Option[String] = None,
      company: Option[String] = None,
      orchescala: Option[String] = None
  )

  /** One changed version, e.g. `Base image`, `jre:1.0.0`, `jre:1.0.1`. */
  final case class Change(what: String, from: String, to: String):
    override def toString: String = s"$what: $from -> $to"

  /** The options of the command: `--company <version>` and `--orchescala <version>`. */
  def versions(baseImage: String, options: Seq[String]): Either[String, Versions] =
    options.grouped(2).foldLeft[Either[String, Versions]](Right(Versions(Some(baseImage)))):
      case (Right(v), Seq("--company", version)) if ReleaseBranch.released(version).nonEmpty    =>
        Right(v.copy(company = Some(version)))
      case (Right(v), Seq("--orchescala", version)) if ReleaseBranch.released(version).nonEmpty =>
        Right(v.copy(orchescala = Some(version)))
      case (Right(_), other)                                                                    => Left(other.mkString(" "))
      case (left, _)                                                                            => left

  /** `project/Settings.scala` with the versions, and what changed. */
  def patched(settings: String, versions: Versions): (String, Seq[Change]) =
    val values = Seq(
      ("Base image", """dockerBaseImage\s*:=\s*""", versions.baseImage),
      ("Company", """val customerOrchescalaV\s*=\s*""", versions.company),
      ("Orchescala", """val orchescalaV\s*=\s*""", versions.orchescala)
    )
    values.foldLeft((settings, Seq.empty[Change])):
      case ((code, changes), (what, key, Some(to))) =>
        val Value = s"""(?m)^(\\s*$key")([^"]*)(")""".r
        val from  = Value.findFirstMatchIn(code).map(_.group(2)).getOrElse(
          throw IllegalStateException(s"$what: no fixed value in project/Settings.scala - set it there by hand.")
        )
        if from == to then code -> changes
        else if SbtConfig.isOrchescalaImage(to) && !code.contains(SbtConfig.entrypoint) then
          // a patch changes only versions - the settings this image needs come with `update`
          throw IllegalStateException(
            s"$what: $to needs `dockerEntrypoint := \"${SbtConfig.entrypoint}\" +: dockerEntrypoint.value` " +
              "in the dockerSettings of project/Settings.scala - this release was built on another image. " +
              "Add it on the maintenance branch by hand."
          )
        else if isOlder(to, from) then
          throw IllegalStateException(s"$what: $to is older than $from - a patch never goes back.")
        else
          Value.replaceFirstIn(code, "$1" + scala.util.matching.Regex.quoteReplacement(to) + "$3") ->
            (changes :+ Change(what, from, to))
      case (unchanged, _)                           => unchanged
  end patched

  /** The same image (or a plain version) with a lower version - unknown formats are not compared. */
  private def isOlder(to: String, from: String): Boolean =
    def split(withDigest: String) =
      val value = withDigest.takeWhile(_ != '@') // name:1.0.0@sha256:...
      value.lastIndexOf(':') match
        case -1 => "" -> value
        case i  => value.take(i) -> value.drop(i + 1)
    val (toName, toVersion)     = split(to)
    val (fromName, fromVersion) = split(from)
    toName == fromName &&
      ReleaseBranch.released(toVersion).zip(ReleaseBranch.released(fromVersion)).exists((t, f) => f.isHigherThan(t))

  /** The CHANGELOG with the entry of the patch - as [[ChangeLogUpdater]] checks it for the release. */
  def changelog(content: String, version: String, changes: Seq[Change], today: LocalDate = LocalDate.now()): String =
    val security = s"### Security\n${changes.map(c => s"- $c").mkString("\n")}\n"
    val existing = s"(?m)^## ${java.util.regex.Pattern.quote(version)} - .*\\R".r
    val first    = """(?m)^## \d+\.\d+\.\d+(-\d+)? - """.r
    existing.findFirstMatchIn(content) // the command again, before the release
      .map(m => content.take(m.end) + security + content.drop(m.end))
      .orElse(first.findFirstMatchIn(content)
        .map(m => content.take(m.start) + s"## $version - $today\n$security\n" + content.drop(m.start)))
      .getOrElse(s"${content.stripTrailing()}\n\n## $version - $today\n$security")
  end changelog

  /** Creates (or continues) the maintenance branch of `release` and commits the next security patch
    * there - its version and the changes. None if there is nothing to patch (then no branch is
    * created).
    */
  def run(release: String, versions: Versions, repo: os.Path): Option[(String, Seq[Change])] =
    def git(args: String*): String    = os.proc("git" +: args).call(cwd = repo, stderr = os.Pipe).out.text()
    def exists(ref: String): Boolean  =
      os.proc("git", "rev-parse", "--verify", "--quiet", ref).call(cwd = repo, check = false).exitCode == 0
    val settingsFile                  = repo / "project" / "Settings.scala"

    // the CHANGELOG too - unlike a release, this changes the branch
    val changed = git("status", "--porcelain", "--untracked-files=no").trim
    if changed.nonEmpty then
      throw IllegalStateException(s"Uncommitted changes - commit or stash them before a patch:\n$changed")
    git("fetch", "--tags", "--quiet", "origin") // must work: a patch on an old state is no patch
    val last    = lastPatch(release, git("tag", "--list").linesIterator.toSeq)
    val version = last.copy(securityPatch = Some(last.securityPatch.getOrElse(0) + 1)).toString
    val line    = ReleaseBranch.Maintenance(last.release)
    val remote  = s"origin/${line.name}"
    val from    = Seq(s"refs/heads/${line.name}", s"refs/remotes/$remote").find(exists)
      .getOrElse(s"refs/tags/v$last")

    if patched(git("show", s"$from:./project/Settings.scala"), versions)._2.isEmpty then None
    else
      // the helper that runs now: the one of the old version does not know maintenance branches
      val helper = repo / "helper.scala"
      val script = Option.when(os.exists(helper))(os.read(helper))
      if exists(s"refs/heads/${line.name}") then
        git("checkout", "--quiet", line.name)
        if exists(s"refs/remotes/$remote") then git("merge", "--ff-only", "--quiet", remote)
      else git("checkout", "--quiet", "--no-track", "-b", line.name, from)

      val (settings, changes) = patched(os.read(settingsFile), versions)
      val changeLogFile       = repo / "CHANGELOG.md"
      // none: the remote branch, merged just now, has them already
      Option.when(changes.nonEmpty):
        os.write.over(settingsFile, settings)
        os.write.over(changeLogFile, changelog(os.read(changeLogFile), version, changes))
        script.foreach(os.write.over(helper, _))
        git((Seq("add", "--", "project/Settings.scala", "CHANGELOG.md") ++ script.map(_ => "helper.scala"))*)
        git("commit", "--quiet", "-m", s"Security patch $version\n\n${changes.map(c => s"- $c").mkString("\n")}")
        version -> changes
    end if
  end run

  /** The last security patch of `release`, or the release itself if there is none yet. */
  private def lastPatch(release: String, tags: Seq[String]): VersionConfig =
    def refuse(why: String) =
      throw IllegalStateException(
        s"$why - give the released version to patch, e.g. the one in production" +
          s" (last release: ${PublishHelper.lastRelease(tags).getOrElse("none")})."
      )
    ReleaseBranch.released(release) match
      case None                                   => refuse(s"'$release' is no released version")
      case Some(v) if v.securityPatch.nonEmpty    =>
        refuse(s"$release is a security patch itself, the number is counted up from ${v.release}")
      case Some(v)                                =>
        PublishHelper.securityPatches(v, tags).lastOption.getOrElse(refuse(s"$release is not released"))
  end lastPatch

end SecurityPatch
