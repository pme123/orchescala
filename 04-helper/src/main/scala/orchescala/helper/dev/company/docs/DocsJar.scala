package orchescala.helper.dev.company.docs

import java.time.format.DateTimeFormatter
import java.time.{Instant, ZoneOffset}

/** The documentation site of a company (`00-docs/site`) as a jar of its own - the module `docs` of the
  * company build (see CompanySbtGenerator), published like every other module into the repository of
  * the company. The Orch Studio loads its newest version from there (`STUDIO_SITE_JAR`): at its start
  * and after a release - nothing is pushed to the studio, and new documentation needs no new image.
  */
object DocsJar:

  /** The module of the company build. */
  val module = "docs"

  /** The version of a docs jar: the time it was built (UTC) - `2026.1214.073455`. Not the version of
    * the company project: the documentation changes with every release of a project, and a release
    * version is taken only once in the repository. Every part is a number, so the newest version is the
    * highest one.
    */
  def version(now: Instant = Instant.now()): String =
    DateTimeFormatter.ofPattern("yyyy.MMdd.HHmmss").withZone(ZoneOffset.UTC).format(now)

  /** The sbt run that publishes the jar with this version - `local`: to `~/.ivy2/local`
    * (`publishLocal`), for a company without a repository. `--server`: sbt in its own JVM that ends with
    * the run (see SbtRuns).
    */
  def sbtRun(version: String, local: Boolean, sbtOptions: Seq[String] = Seq.empty): Seq[String] =
    require(version.matches("""[0-9A-Za-z][0-9A-Za-z.+_-]*"""), s"No version of a docs jar: $version")
    Seq("sbt", "--server") ++ sbtOptions ++ Seq(
      s"""set $module / version := "$version"""",
      s"$module/${if local then "publishLocal" else "publish"}"
    )
  end sbtRun

  /** Has the company build the module `docs`? It comes with `./helper.scala update`. */
  def inBuild(buildSbt: String): Boolean =
    buildSbt.linesIterator.exists(_.trim.startsWith(s"lazy val $module ="))

end DocsJar
