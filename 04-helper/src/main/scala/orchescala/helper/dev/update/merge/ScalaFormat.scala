package orchescala.helper.dev.update.merge

import scala.concurrent.duration.*
import scala.util.Try

/** After the merge the written Scala files get the project's format (`.scalafmt.conf`): what Orch
  * Spec exports is laid out by a generator - a long example on one line. Formatting is form only,
  * the next merge finds the code all the same.
  */
object ScalaFormat:

  /** scalafmt may have to be fetched at its first run. */
  val timeout: FiniteDuration = 5.minutes

  enum Outcome:
    /** so many files formatted, with this tool */
    case Formatted(files: Int, tool: String)
    /** nothing to format, or the project has no `.scalafmt.conf` */
    case Nothing
    /** not formatted - the merge is done all the same */
    case Failed(why: String)

  /** The Scala files to format: the written ones that are still there - not one with conflict
    * markers, it is no Scala until the conflict is solved.
    */
  private[merge] def files(project: os.Path, written: Seq[String], conflicts: Set[String]): Seq[String] =
    written.distinct.filter: f =>
      f.endsWith(".scala") && !conflicts(f) && os.isFile(project / os.RelPath(f)) &&
        // whatever the merge said of it: a file with a marker in it is not formatted
        !os.read.lines(project / os.RelPath(f)).exists(_.startsWith("<<<<<<< "))

  // `scalafmt` itself, or the one of the Scala runner the helper is started with
  private val tools: Seq[(String, Seq[String])] = Seq(
    "scalafmt"      -> Seq("scalafmt", "--non-interactive", "--quiet"),
    "scala-cli fmt" -> Seq("scala-cli", "fmt"),
    "scala fmt"     -> Seq("scala", "fmt")
  )

  def format(
      project: os.Path,
      written: Seq[String],
      conflicts: Set[String],
      run: (Seq[String], os.Path) => os.CommandResult = (command, cwd) => ExternalTool.call(command, timeout, cwd = cwd)
  ): Outcome =
    val toFormat = files(project, written, conflicts)
    if toFormat.isEmpty || !os.isFile(project / ".scalafmt.conf") then Outcome.Nothing
    else
      // the first tool that is there formats all - in parts, a command line has its limit. A tool
      // that is not there (Left) leaves it to the next one; one that ran and failed is the answer:
      // another tool may bring another scalafmt and would format what the first has written already
      def withTool(name: String, command: Seq[String]): Either[String, Outcome] =
        toFormat.grouped(50).foldLeft[Either[String, Outcome]](Right(Outcome.Formatted(toFormat.size, name))):
          case (Right(ok: Outcome.Formatted), part) =>
            Try(run(command ++ part, project)) match
              case scala.util.Success(r) if r.exitCode == 0 => Right(ok)
              case scala.util.Success(r)                    =>
                Right(Outcome.Failed(s"$name: ${ExternalTool.withoutCredentials((r.err.text() + r.out.text()).trim).takeRight(800)}"))
              // it could not be started: not there
              case scala.util.Failure(e: java.io.IOException) => Left(Option(e.getMessage).getOrElse(e.toString))
              // it ran and did not finish (a timeout) or broke otherwise: no other tool after it
              case scala.util.Failure(e)                    => Right(Outcome.Failed(s"$name: ${Option(e.getMessage).getOrElse(e.toString)}"))
          case (done, _)                            => done
      tools.foldLeft[Either[Seq[String], Outcome]](Left(Seq.empty)):
        case (Left(errors), (name, command)) =>
          withTool(name, command) match
            case Left(e)                    => Left(errors :+ s"$name: $e")
            // with what the tools before it said: why this one was tried at all
            case Right(Outcome.Failed(why)) => Right(Outcome.Failed((errors :+ why).mkString("\n")))
            case Right(done)                => Right(done)
        case (done, _)                       => done
      .fold(errors => Outcome.Failed(errors.mkString("\n")), identity)
  end format
end ScalaFormat
