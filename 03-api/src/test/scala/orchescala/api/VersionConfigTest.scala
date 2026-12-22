package orchescala.api

import munit.FunSuite

class VersionConfigTest extends FunSuite:

  test("a release, a SNAPSHOT and a security patch"):
    assertEquals(VersionConfig("1.2.3"), VersionConfig(1, 2, 3))
    assertEquals(VersionConfig("1.2.3-SNAPSHOT"), VersionConfig(1, 2, 3, isSnapshot = true))
    assertEquals(VersionConfig("1.2.3-1"), VersionConfig(1, 2, 3, securityPatch = Some(1)))
    Seq("1.2.3", "1.2.3-SNAPSHOT", "1.2.3-1", "1.2.3-12").foreach: v =>
      assertEquals(VersionConfig(v).toString, v)

  test("anything else is no version"):
    Seq("1.2", "1.2.3.4", "1.2.3-0", "1.2.3-01", "1.2.3-RC1", "1.2.3-1-SNAPSHOT", "1.2.*", "abc", "99999999999.1.1").foreach: v =>
      assertEquals(VersionConfig.parse(v), None, v)
    assert(intercept[IllegalArgumentException](VersionConfig("1.2")).getMessage.contains("'1.2' is no version"))

  test("a security patch is between its release and the next one"):
    val sorted = Seq("1.2.3", "1.2.3-1", "1.2.3-2", "1.2.3-10", "1.2.4", "1.10.0", "2.0.0")
    assertEquals(sorted.reverse.map(VersionConfig(_)).sorted.map(_.toString), sorted)
    assert(VersionConfig("1.2.3-1").isHigherThan(VersionConfig("1.2.3")))
    assert(!VersionConfig("1.2.3").isHigherThan(VersionConfig("1.2.3-SNAPSHOT")))
    assert(VersionConfig("1.2.3-1").isPatch(VersionConfig("1.2.3")))
    assertEquals(VersionConfig("1.2.3-2").release, VersionConfig("1.2.3"))

end VersionConfigTest
