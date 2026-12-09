package orchescala.domaintest

import orchescala.domain.*
import io.github.iltotore.iron.*
import io.github.iltotore.iron.circe.given
import sttp.tapir.codec.iron.given

enum Beneficiary:
  case Landlord(name: String)
  case Renter(name: String)
object Beneficiary:
  given ApiSchema[Beneficiary]   = deriveApiSchema
  given InOutCodec[Beneficiary] = deriveInOutCodec

case class Holder(
    landlords: Seq[Beneficiary.Landlord] :| MinLength[1]
)
object Holder:
  // Iron asks for schema and codec of the case by name - the Orch Spec export writes these two
  given ApiSchema[Beneficiary.Landlord] = deriveApiSchema
  given InOutCodec[Beneficiary.Landlord] = deriveInOutCodec
  given ApiSchema[Holder]   = deriveApiSchema
  given InOutCodec[Holder] = deriveInOutCodec

  lazy val example = Holder(Seq[Beneficiary.Landlord](Beneficiary.Landlord("a")).refineUnsafe)

class RefinedCaseTest extends munit.FunSuite:
  test("a refined list of an enum case: written and read"):
    import io.circe.syntax.*
    val json = Holder.example.asJson
    assertEquals(json.noSpaces, """{"landlords":[{"name":"a"}]}""")
    assertEquals(io.circe.parser.decode[Holder](json.noSpaces), Right(Holder.example))
