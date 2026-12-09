package orchescala.domaintest

// as a project sees it: `orchescala.domain` brings the constraints - no import of `constraint.all`
import orchescala.domain.*
import io.github.iltotore.iron.*
import io.github.iltotore.iron.circe.given
import sttp.tapir.codec.iron.given
import io.circe.syntax.*
import io.circe.parser.decode
import munit.FunSuite

case class Renters(
    names: Seq[String] :| MinLength[1],
    mails: Option[Seq[String :| ValidEmail] :| MaxLength[2]] = None
)

object Renters:
  given ApiSchema[Renters]   = deriveApiSchema
  given InOutCodec[Renters] = deriveInOutCodec

  lazy val example = Renters(
    names = Seq("Muster").refineUnsafe
  )
end Renters

class RefinedListTest extends FunSuite:

  test("a refined list: its example is written and read"):
    val json = Renters.example.asJson
    assertEquals(decode[Renters](json.noSpaces), Right(Renters.example))

  test("a refined list: an empty one is refused"):
    assert(decode[Renters]("""{"names": []}""").isLeft)

  test("a refined list: more elements than allowed are refused"):
    assert(decode[Renters]("""{"names": ["a"], "mails": ["a@b.ch", "b@b.ch", "c@b.ch"]}""").isLeft)
end RefinedListTest
