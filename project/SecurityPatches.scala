import sbt.*
import sbt.Keys.*

/** Libraries we get through other libraries and raise ourselves, because the version that comes with
  * them has a known vulnerability - see `project/security-patches.txt` (written by the nightly
  * `.github/workflows/security.yml`).
  *
  * A patch is a normal dependency of the module, not a `dependencyOverrides`: only dependencies are in
  * the published pom - so the companies and their worker apps get the patched version as well.
  */
object SecurityPatches {

  private val patchesFile = file("project/security-patches.txt")

  /** `engine org.example:library:1.2.3` - the module is the id of the sbt project. */
  private case class Patch(module: String, org: String, name: String, version: String)

  private def patches: Seq[Patch] =
    IO.readLines(patchesFile)
      .map(_.takeWhile(_ != '#').trim)
      .filter(_.nonEmpty)
      .map { line =>
        line.split("[\\s:]+") match {
          case Array(module, org, name, version) => Patch(module, org, name, version)
          case _                                 =>
            sys.error(s"$patchesFile: expected `module org:name:version`, but found: $line")
        }
      }

  /** The libraries of a module on the JVM as `target/security/<module>.json` - what the nightly scans. */
  lazy val securityLibraries =
    taskKey[Unit]("Writes the libraries of this module to target/security for the vulnerability scan")

  lazy val settings = Seq(
    // allDependencies and not libraryDependencies: it is the last step, so a library the module
    // already has (with an older version) is raised instead of being there twice
    allDependencies   := Def.uncached {
      patches.filter(_.module == thisProject.value.id).foldLeft(allDependencies.value) { (deps, p) =>
        def isPatched(d: ModuleID) =
          d.organization == p.org && (d.name == p.name || s"${d.name}_3" == p.name)
        if (deps.exists(isPatched)) deps.map(d => if (isPatched(d)) d.withRevision(p.version) else d)
        else deps :+ p.org % p.name % p.version
      }
    },
    securityLibraries := Def.uncached {
      val id        = thisProject.value.id
      // a renamed or removed module would lose its patches without a word
      val unknown   = patches.map(_.module).toSet -- buildStructure.value.allProjectRefs.map(_.project)
      if (unknown.nonEmpty)
        sys.error(s"$patchesFile: no such module: ${unknown.toSeq.sorted.mkString(", ")}")
      val dependsOn = thisProject.value.dependencies
        .filter(_.configuration.forall(_.split(";").exists(c => !c.trim.startsWith("test"))))
        .map(_.project.project)
      val libraries = (Runtime / update).value
        .configuration(ConfigRef("runtime"))
        .toSeq
        .flatMap(_.modules)
        .filterNot(_.evicted)
        .map(_.module)
        .filterNot(_.organization == organization.value)
        .map(m => s"${m.organization}:${m.name}:${m.revision}")
        .distinct
        .sorted
      def strings(values: Seq[String]) = values.map(v => s"\"$v\"").mkString("[", ", ", "]")
      IO.write(
        file("target/security") / s"$id.json",
        s"""{"module": "$id", "artifact": "${name.value}", "platform": "${platform.value}",
           | "dependsOn": ${strings(dependsOn)},
           | "libraries": ${strings(libraries)}}
           |""".stripMargin
      )
    }
  )
}
