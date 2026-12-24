package orchescala.domaintest

import orchescala.domain.{*, given}
import io.github.iltotore.iron.*
import io.github.iltotore.iron.circe.given
import sttp.tapir.codec.iron.given
import io.circe.parser.decode
import io.circe.syntax.*
import munit.FunSuite
import sttp.tapir.Validator

// as Orch Spec writes them: the bounds have the type of the field, the ones of a BigDecimal as they are
case class Numbers(
    count: Int :| (GreaterEqual[1] & LessEqual[12]),
    key: Long :| GreaterEqual[1L],
    rate: Option[Double :| (GreaterEqual[0.5] & LessEqual[12.0])],
    amount: BigDecimal :| GreaterEqual[1],
    price: Option[BigDecimal :| (GreaterEqual[0.5] & LessEqual[3000000000L])] = None,
    positive: BigDecimal :| Positive
)

object Numbers:
  given ApiSchema[Numbers]  = deriveApiSchema
  given InOutCodec[Numbers] = deriveInOutCodec

  lazy val example = Numbers(
    count = 3,
    key = 3,
    rate = Some(3),
    amount = BigDecimal(1),
    price = Some(BigDecimal(0.5)),
    positive = BigDecimal(100)
  )
end Numbers

class NumberConstraintsTest extends FunSuite:

  test("a class with bounds of every number type: written and read"):
    assertEquals(decode[Numbers](Numbers.example.asJson.noSpaces), Right(Numbers.example))

  test("a BigDecimal outside of its bounds is refused"):
    def withNumber(field: String, value: BigDecimal) =
      Numbers.example.asJson.deepMerge(Json.obj(field -> value.asJson)).as[Numbers]
    assert(withNumber("amount", BigDecimal("1.01")).isRight)
    assert(withNumber("amount", BigDecimal("0.99")).isLeft)
    assert(withNumber("price", BigDecimal("0.49")).isLeft)
    assert(withNumber("price", BigDecimal("3000000000.01")).isLeft)

  test("the schema has the bounds of a BigDecimal"):
    assertEquals(
      summon[sttp.tapir.Schema[BigDecimal :| GreaterEqual[1]]].validator.show,
      Validator.min(BigDecimal(1)).show
    )
    val range = summon[sttp.tapir.Schema[BigDecimal :| (GreaterEqual[0.5] & LessEqual[3000000000L])]].validator.show
    assertEquals(
      range,
      Validator.min(BigDecimal(0.5)).and(Validator.max(BigDecimal(3000000000L))).show
    )

  test("the validator of the schema refuses a BigDecimal outside of its bounds"):
    val validator = bigDecimalGreaterEqual[0.5].validator
    assert(validator(BigDecimal("0.49")).nonEmpty)
    assert(validator(BigDecimal("0.5")).isEmpty)
    assert(bigDecimalLessEqual[3000000000L].validator(BigDecimal("3000000000.01")).nonEmpty)
end NumberConstraintsTest
