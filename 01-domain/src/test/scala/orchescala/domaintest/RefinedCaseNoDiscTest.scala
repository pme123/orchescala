package orchescala.domaintest

import orchescala.domain.*
import io.github.iltotore.iron.*
import io.github.iltotore.iron.circe.given
import sttp.tapir.codec.iron.given

// an ADT whose JSON names no case: its companion has a codec per case, as the Orch Spec export writes it
enum Party:
  case Landlord(name: String)
  case Renter(name: String, newAddress: String)
object Party:
  given ApiSchema[Party] = deriveApiSchema
  given InOutCodec[Party] = CirceCodec.from(decoder, deriveInOutEncoder)
  given InOutCodec[Party.Renter]   = deriveInOutCodec
  given InOutCodec[Party.Landlord] = deriveInOutCodec

  private lazy val decoder: InOutDecoder[Party] = (c: HCursor) =>
    if c.downField("newAddress").focus.exists(!_.isNull) then c.as[Party.Renter]
    else c.as[Party.Landlord]
end Party

case class Parties(
    landlords: Seq[Party.Landlord] :| MinLength[1]
)
object Parties:
  given ApiSchema[Parties]   = deriveApiSchema
  given InOutCodec[Parties] = deriveInOutCodec
  // what the Orch Spec export writes for a refined list of a case
  given ApiSchema[Party.Landlord]  = deriveApiSchema
  given InOutCodec[Party.Landlord] = deriveInOutCodec

  lazy val example = Parties(Seq[Party.Landlord](Party.Landlord("a")).refineUnsafe)
end Parties

class RefinedCaseNoDiscTest extends munit.FunSuite:
  test("a refined list of a case, the ADT without discriminator: written and read"):
    import io.circe.syntax.*
    val json = Parties.example.asJson
    assertEquals(json.noSpaces, """{"landlords":[{"name":"a"}]}""")
    assertEquals(io.circe.parser.decode[Parties](json.noSpaces), Right(Parties.example))
    assert(io.circe.parser.decode[Parties]("""{"landlords":[]}""").isLeft)

  test("the ADT itself: written and read back, a case read by the field only it has"):
    import io.circe.syntax.*
    val renter: Party = Party.Renter("b", "street")
    assertEquals(io.circe.parser.decode[Party](renter.asJson.noSpaces), Right(renter))
    assertEquals(io.circe.parser.decode[Party]("""{"name":"a"}"""), Right(Party.Landlord("a")))
