package orchescala.helper.dev.publish

/** The branch a release is made from:
  *   - `develop`: the next version - merged into `master`
  *   - `maintenance/<major>.<minor>.x`: a patch of a released version, without the work on
  *     `develop` - only this branch and the tag are pushed, `develop` and `master` stay as they are
  */
enum ReleaseBranch(val name: String):
  case Develop                              extends ReleaseBranch("develop")
  case Maintenance(major: Int, minor: Int) extends ReleaseBranch(s"maintenance/$major.$minor.x")

  /** The version after the release of `version` on this branch. */
  def nextSnapshot(version: String): String =
    val ReleaseBranch.Version(major, minor, patch) = version: @unchecked
    this match
      case Develop           => s"$major.${minor.toInt + 1}.0-SNAPSHOT"
      case Maintenance(_, _) => s"$major.$minor.${patch.toInt + 1}-SNAPSHOT"
end ReleaseBranch

object ReleaseBranch:
  private[publish] val Version = """^(\d+)\.(\d+)\.(\d+)$""".r
  private val MaintenanceName  = """^maintenance/(\d+)\.(\d+)\.x$""".r

  def of(branch: String): Option[ReleaseBranch] = branch match
    case "develop"                     => Some(Develop)
    case MaintenanceName(major, minor) => Some(Maintenance(major.toInt, minor.toInt))
    case _                             => None

  /** The branch of the release `newVersion` - the checked out one. An error on any other branch
    * (the release would be tagged there, but `develop` merged into `master`), and for a version
    * that is not of the line of the maintenance branch.
    */
  def verify(newVersion: String, repo: os.Path): ReleaseBranch =
    val current = os.proc("git", "branch", "--show-current").call(cwd = repo).out.text().trim
    (of(current), newVersion) match
      case (Some(Develop), _)                                          => Develop
      case (Some(line: Maintenance), Version(major, minor, _))
          if line.major == major.toInt && line.minor == minor.toInt => line
      case (Some(line), _)                                             =>
        throw IllegalStateException(s"$newVersion is no version of the branch ${line.name}.")
      case _                                                           =>
        throw IllegalStateException(
          s"A release is made from `develop` or `maintenance/<major>.<minor>.x` - not from `$current`."
        )
  end verify
end ReleaseBranch
