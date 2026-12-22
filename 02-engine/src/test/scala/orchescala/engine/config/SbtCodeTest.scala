package orchescala.engine.config

import munit.FunSuite


class SbtCodeTest extends FunSuite:

  test("a literal escapes quotes and backslashes"):
    assertEquals(SbtCode.literal("""a"b\c"""), """"a\"b\\c"""")

  test("the env names of a company: upper case, other characters as _"):
    assertEquals(SbtCode.companyEnvName("acme-bank.ch", "MVN_REPOSITORY_USERNAME"), "ACME_BANK_CH_MVN_REPOSITORY_USERNAME")
    assertEquals(SbtCode.identifier("Acme-Bank.ch"), "acmebankch")

  test("the env names do not depend on the locale - only letters, digits and _"):
    // Locale.ROOT, without changing the default locale (JVM-wide): the Turkish dotless ı is I,
    // a dotted İ is no ASCII letter
    assertEquals(SbtCode.companyEnvPrefix("bankı"), "BANKI")
    assertEquals(SbtCode.companyEnvPrefix("İbank"), "_BANK")

  test("an identifier is a valid start of a Scala name"):
    assertEquals(SbtCode.identifier("3m"), "repo3m")
    assertEquals(SbtCode.identifier("--"), "repo")

  test("trimUrl: without spaces around and slashes at the end"):
    assertEquals(SbtCode.trimUrl(" https://x/r// "), "https://x/r")

  test("the host of a url"):
    Seq(
      "https://bin.example.com/artifactory/releases"         -> "bin.example.com",
      "https://my_bin.example.com:8443/artifactory/releases" -> "my_bin.example.com",
      "https://[::1]:8080/artifactory/releases"              -> "[::1]"
    ).foreach: (url, host) =>
      assertEquals(RepoConfig.hostOf(java.net.URI.create(url)), Some(host), url)
    assertEquals(SbtCode.maskUserInfo("https://u:pa/ss@bin.example.com/r"), "https://***@bin.example.com/r")

end SbtCodeTest
