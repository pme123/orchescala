package orchescala.helper.dev.company.docs

import munit.FunSuite

import java.time.Instant

class DocsJarTest extends FunSuite:

  test("version - the time it was built in UTC, every part a number: the newest is the highest"):
    assertEquals(DocsJar.version(Instant.parse("2026-12-14T07:34:55Z")), "2026.1214.073455")
    assertEquals(DocsJar.version(Instant.parse("2027-01-05T00:00:09.999Z")), "2027.0105.000009")
    val parts = (v: String) => v.split('.').map(BigInt(_)).toSeq
    import scala.math.Ordering.Implicits.seqOrdering
    assert(parts(DocsJar.version(Instant.parse("2027-01-05T00:00:09Z"))) > parts(DocsJar.version(Instant.parse("2026-12-31T23:59:59Z"))))

  test("sbtRun - the version is set for the module only, published to the repository or locally"):
    assertEquals(
      DocsJar.sbtRun("2026.1214.073455", local = false, Seq("-J-Xmx3G")),
      Seq("sbt", "--server", "-J-Xmx3G", """set docs / version := "2026.1214.073455"""", "docs/publish")
    )
    assertEquals(
      DocsJar.sbtRun("2026.1214.073455", local = true),
      Seq("sbt", "--server", """set docs / version := "2026.1214.073455"""", "docs/publishLocal")
    )
    // never more than a version in the sbt command
    intercept[IllegalArgumentException](DocsJar.sbtRun("""1.0"; publish; "x""", local = false))

  test("inBuild - the module comes with `./helper.scala update`"):
    assert(DocsJar.inBuild("lazy val helper = project\n\nlazy val docs = project\n  .in(file(\"./00-docs\"))\n"))
    assert(!DocsJar.inBuild("lazy val helper = project\n// lazy val docs = project\n"))
    assert(!DocsJar.inBuild("lazy val docsHelper = project\n"))

end DocsJarTest
