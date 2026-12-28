package orchescala.domain

import io.github.iltotore.iron.{:|, Constraint, RuntimeConstraint, assume}
import sttp.tapir.Validator
import sttp.tapir.codec.iron.{PrimitiveValidatorForPredicate, ValidatorForPredicate}

import scala.compiletime.constValue
import scala.quoted.*

/** A Swiss IBAN with a correct checksum: `String :| SwissIban["00230"]`.
  *
  * `Bank` is the clearing number (IID) of the bank, five digits - only its IBANs are valid.
  * Written in one piece or in groups of four (`CH08 0023 0011 6238 5295 7`).
  *
  * The type `Iban` only checks the format, not the checksum. It is a refined `String` itself, so the
  * restriction is set on `String`, not on `Iban`.
  */
final class SwissIban[Bank <: String]

object SwissIban:

  inline given [Bank <: String]: Constraint[String, SwissIban[Bank]] with
    inline def bank = constValue[Bank]

    override inline def test(inline value: String): Boolean = ${ check('value, '{ bank }) }

    override inline def message: String =
      "Should be a Swiss IBAN with a correct checksum, clearing number: '" + constValue[Bank] + "'"
  end given

  inline given [Bank <: String](using
      inline c: Constraint[String, SwissIban[Bank]]
  ): RuntimeConstraint[String, SwissIban[Bank]] =
    RuntimeConstraint(isValid(_, constValue[Bank]), c.message)

  /** for the schema: Tapir derives a validator only for Iron's own constraints - the OpenAPI shows the
    * format, bank and checksum are checked by the constraint
    */
  given [Bank <: String]: PrimitiveValidatorForPredicate[String, SwissIban[Bank]] =
    ValidatorForPredicate.fromPrimitiveValidator(Validator.pattern(format))

  private val format = "CH[0-9]{2}( ?)[0-9]{4}(\\1[0-9A-Z]{4}){3}\\1[0-9A-Z]"

  def isValid(iban: String, bank: String): Boolean =
    val compact = iban.replace(" ", "")
    iban.matches(format) &&
    isClearingNumber(bank) &&
    compact.startsWith(bank, 4) &&
    checksum(compact) == 1

  private def isClearingNumber(bank: String): Boolean = bank.matches("[0-9]{5}")

  /** An IBAN of the bank with the right check digits. */
  def example(bank: String): String =
    require(isClearingNumber(bank), s"A clearing number has five digits, not '$bank'")
    val account = s"${bank}011623852957"
    f"CH${98 - checksum(s"CH00$account")}%02d$account"

  /** ISO 7064 mod 97: the first four characters at the end, letters as numbers (A = 10) */
  private def checksum(compact: String): Int =
    (compact.drop(4) + compact.take(4))
      .foldLeft(0): (rest, c) =>
        val n = Character.digit(c, 36)
        (rest * (if n > 9 then 100 else 10) + n) % 97

  // a literal (an example) is checked when compiling, like Iron does it for `Match`
  private def check(value: Expr[String], bank: Expr[String])(using Quotes): Expr[Boolean] =
    (value.value, bank.value) match
      case (_, Some(b)) if !isClearingNumber(b) =>
        quotes.reflect.report.errorAndAbort(s"A clearing number has five digits, not '$b'")
      case (Some(v), Some(b)) => Expr(isValid(v, b))
      case _                  => '{ isValid($value, $bank) }
end SwissIban

/** The example value of a field: the bank comes from its type.
  * {{{
  * iban: String :| SwissIban["00230"] = defaultSwissIban
  * }}}
  */
def defaultSwissIban[Bank <: String](using bank: ValueOf[Bank]): String :| SwissIban[Bank] =
  SwissIban.example(bank.value).assume[SwissIban[Bank]]
