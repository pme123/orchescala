package orchescala.domaintest

import orchescala.domain.*
import io.github.iltotore.iron.*
import io.github.iltotore.iron.circe.given
import sttp.tapir.codec.iron.given
import io.circe.parser.decode
import io.circe.syntax.*
import munit.FunSuite

// as Orch Spec writes it
case class Account(
    iban: String :| SwissIban["00762"],
    other: Option[String :| SwissIban[""]] = None,
    editNumber: Option[String :| Match["""\d{2}\.\d{3}\.\d{3}"""]] = None
)

object Account:
  given ApiSchema[Account]  = deriveApiSchema
  given InOutCodec[Account] = deriveInOutCodec

  lazy val example = Account(
    iban = "CH93 0076 2011 6238 5295 7",
    other = Some("CH5604835012345678009"),
    editNumber = Some("12.345.678")
  )
end Account

class SwissIbanTest extends FunSuite:

  test("in one piece and in groups of four"):
    assert(SwissIban.isValid("CH9300762011623852957"))
    assert(SwissIban.isValid("CH93 0076 2011 6238 5295 7"))
    assert(!SwissIban.isValid("CH93 00762011 6238 5295 7"))

  test("the checksum"):
    assert(!SwissIban.isValid("CH9400762011623852957"))
    assert(!SwissIban.isValid("CH9300762011623852975"))

  test("only a Swiss IBAN of the right length"):
    assert(!SwissIban.isValid("DE89370400440532013000"))
    assert(!SwissIban.isValid("CH930076201162385295"))
    assert(!SwissIban.isValid(""))

  test("only the bank asked for"):
    assert(SwissIban.isValid("CH9300762011623852957", "00762"))
    assert(!SwissIban.isValid("CH5604835012345678009", "00762"))

  test("the default: an IBAN of the bank of the field"):
    val bank: String :| SwissIban["04835"]       = defaultSwissIban
    val any: String :| SwissIban[""]             = defaultSwissIban
    val account                                  =
      Account(iban = defaultSwissIban, other = Some(defaultSwissIban))
    val all: Seq[String :| SwissIban["30000"]]   = Seq(defaultSwissIban)
    assertEquals(any.toString, "CH9300762011623852957")
    assert(SwissIban.isValid(bank, "04835"))
    assert(SwissIban.isValid(account.iban, "00762"))
    assert(all.forall(SwissIban.isValid(_, "30000")))
    assertEquals(decode[Account](account.asJson.noSpaces), Right(account))
    for bank <- Seq("00100", "06000", "80808", "99999") do
      assert(SwissIban.isValid(SwissIban.example(bank), bank), bank)

  test("a wrong literal does not compile"):
    assert(compileErrors("""val x: String :| SwissIban["00762"] = "CH5604835012345678009"""").nonEmpty)
    assertEquals(compileErrors("""val x: String :| SwissIban["00762"] = "CH9300762011623852957""""), "")

  test("the class: written and read, a wrong value is refused"):
    assertEquals(decode[Account](Account.example.asJson.noSpaces), Right(Account.example))
    assert(decode[Account]("""{"iban": "CH9400762011623852957"}""").isLeft)
    assert(decode[Account]("""{"iban": "CH5604835012345678009"}""").isLeft)
    assert(decode[Account]("""{"iban": "CH9300762011623852957", "editNumber": "1234.678"}""").isLeft)
end SwissIbanTest
