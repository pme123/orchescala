package orchescala.helper.dev.publish

import orchescala.api.VersionConfig

/** The branch a release is made from:
  *   - `develop`: the next version - merged into `master`
  *   - `maintenance/<release>`, e.g. `maintenance/1.2.3`: the security patches `1.2.3-1`, `1.2.3-2`
  *     of this release, without the work on `develop` - only this branch and the tag are pushed,
  *     `develop` and `master` stay as they are
  */
enum ReleaseBranch(val name: String):
  case Develop                             extends ReleaseBranch("develop")
  case Maintenance(release: VersionConfig) extends ReleaseBranch(s"maintenance/$release")

  /** The version on this branch after the release of `version` - None: it stays. The number of the
    * next security patch comes from the tags.
    */
  def nextSnapshot(version: String): Option[String] =
    this match
      case Develop        =>
        val released = VersionConfig(version)
        Some(s"${released.major}.${released.minor + 1}.0-SNAPSHOT")
      case Maintenance(_) => None
end ReleaseBranch

object ReleaseBranch:
  private val MaintenanceName = """^maintenance/(.+)$""".r

  def of(branch: String): Option[ReleaseBranch] = branch match
    case "develop"                => Some(Develop)
    case MaintenanceName(version) => released(version).filter(_.securityPatch.isEmpty).map(Maintenance(_))
    case _                        => None

  /** A released version: `1.2.3`, or its security patch `1.2.3-1` - None for a SNAPSHOT. */
  private[publish] def released(version: String): Option[VersionConfig] =
    VersionConfig.parse(version).filterNot(_.isSnapshot)

  /** Every version with a `-` that is no security patch (`1.2.3-SNAPSHOT`, `1.2.3-RC1`). */
  def isSnapshot(version: String): Boolean =
    version.contains("-") && released(version).isEmpty

  /** The branch of the release `newVersion` - the checked out one. An error on any other branch
    * (the release would be tagged there, but `develop` merged into `master`), and for a version
    * that does not belong to the branch.
    */
  def verify(newVersion: String, repo: os.Path): ReleaseBranch =
    val current = os.proc("git", "branch", "--show-current").call(cwd = repo).out.text().trim
    val patched = released(newVersion).filter(_.securityPatch.nonEmpty).map(_.release)
    (of(current), patched) match
      case (Some(Develop), None)                                             => Develop
      case (Some(branch: Maintenance), Some(r)) if r == branch.release       => branch
      case (Some(Develop), Some(release))                                    =>
        throw IllegalStateException(
          s"$newVersion is a security patch - it is released from ${Maintenance(release).name}, not from `develop`."
        )
      case (Some(branch), _)                                                 =>
        throw IllegalStateException(s"$newVersion is no version of the branch ${branch.name}.")
      case _                                                                 =>
        throw IllegalStateException(
          s"A release is made from `develop`, a security patch from `maintenance/<release>` - not from `$current`."
        )
    end match
  end verify
end ReleaseBranch
