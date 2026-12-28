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
    iban: String :| SwissIban["00230"],
    other: Option[String :| SwissIban["04835"]] = None,
    editNumber: Option[String :| Match["""\d{2}\.\d{3}\.\d{3}"""]] = None
)

object Account:
  given ApiSchema[Account]  = deriveApiSchema
  given InOutCodec[Account] = deriveInOutCodec

  lazy val example = Account(
    iban = "CH08 0023 0011 6238 5295 7",
    other = Some("CH5604835012345678009"),
    editNumber = Some("12.345.678")
  )
end Account

class SwissIbanTest extends FunSuite:

  test("in one piece and in groups of four"):
    assert(SwissIban.isValid("CH0800230011623852957", "00230"))
    assert(SwissIban.isValid("CH08 0023 0011 6238 5295 7", "00230"))
    assert(!SwissIban.isValid("CH08 00230011 6238 5295 7", "00230"))

  test("the checksum"):
    assert(!SwissIban.isValid("CH0900230011623852957", "00230"))
    assert(!SwissIban.isValid("CH0800230011623852975", "00230"))

  test("only a Swiss IBAN of the right length"):
    assert(!SwissIban.isValid("DE89370400440532013000", "00230"))
    assert(!SwissIban.isValid("CH080023001162385295", "00230"))
    assert(!SwissIban.isValid("", "00230"))

  test("only the bank asked for"):
    assert(SwissIban.isValid("CH0800230011623852957", "00230"))
    assert(!SwissIban.isValid("CH5604835012345678009", "00230"))

  test("the default: an IBAN of the bank of the field"):
    val single: String :| SwissIban["04835"]     = defaultSwissIban
    val account                                  =
      Account(iban = defaultSwissIban, other = Some(defaultSwissIban))
    val all: Seq[String :| SwissIban["30000"]]   = Seq(defaultSwissIban)
    assertEquals(account.iban.toString, "CH0800230011623852957")
    assert(SwissIban.isValid(single, "04835"))
    assert(SwissIban.isValid(account.iban, "00230"))
    assert(all.forall(SwissIban.isValid(_, "30000")))
    assertEquals(decode[Account](account.asJson.noSpaces), Right(account))
    for bank <- Seq("00100", "06000", "80808", "99999") do
      assert(SwissIban.isValid(SwissIban.example(bank), bank), bank)

  test("the schema: the validator refuses a wrong format"):
    val validator = summon[sttp.tapir.Schema[String :| SwissIban["00230"]]].validator
    def errors(iban: String) = validator(iban.assume[SwissIban["00230"]])
    for iban <- Seq("CH0800230011623852957", "CH08 0023 0011 6238 5295 7") do assert(errors(iban).isEmpty, iban)
    for iban <- Seq("CH08 00230011 6238 5295 7", "DE89370400440532013000", "CH080023001162385295", "") do
      assert(errors(iban).nonEmpty, iban)

  test("the clearing number is required"):
    assert(!SwissIban.isValid("CH0800230011623852957", ""))
    assert(!SwissIban.isValid("CH0800230011623852957", "0023"))
    assert(compileErrors("""val x: String :| SwissIban[""] = "CH0800230011623852957"""").contains("five digits"))
    intercept[IllegalArgumentException](SwissIban.example(""))

  test("a wrong literal does not compile"):
    assert(compileErrors("""val x: String :| SwissIban["00230"] = "CH5604835012345678009"""").nonEmpty)
    assertEquals(compileErrors("""val x: String :| SwissIban["00230"] = "CH0800230011623852957""""), "")

  test("the class: written and read, a wrong value is refused"):
    assertEquals(decode[Account](Account.example.asJson.noSpaces), Right(Account.example))
    assert(decode[Account]("""{"iban": "CH0900230011623852957"}""").isLeft)
    assert(decode[Account]("""{"iban": "CH5604835012345678009"}""").isLeft)
    assert(decode[Account]("""{"iban": "CH0800230011623852957", "editNumber": "1234.678"}""").isLeft)
end SwissIbanTest
