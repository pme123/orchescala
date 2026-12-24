package orchescala.domain

import io.github.iltotore.iron.constraint.numeric.{GreaterEqual, LessEqual}
import sttp.tapir.Validator
import sttp.tapir.codec.iron.{PrimitiveValidatorForPredicate, ValidatorForPredicate}

/** `BigDecimal :| GreaterEqual[1]`: Tapir only knows bounds of the type of the value itself
  * (`Long :| GreaterEqual[1L]`) - there is no literal type for a `BigDecimal`, so its bounds are
  * `Int`, `Long` or `Double`. Only for the bounds Orch Spec writes, not for `Greater` and `Less`.
  */
given bigDecimalGreaterEqual[Min <: Int | Long | Double](using
    min: ValueOf[Min]
): PrimitiveValidatorForPredicate[BigDecimal, GreaterEqual[Min]] =
  ValidatorForPredicate.fromPrimitiveValidator(Validator.min(boundOf(min.value)))

given bigDecimalLessEqual[Max <: Int | Long | Double](using
    max: ValueOf[Max]
): PrimitiveValidatorForPredicate[BigDecimal, LessEqual[Max]] =
  ValidatorForPredicate.fromPrimitiveValidator(Validator.max(boundOf(max.value)))

private def boundOf(bound: Int | Long | Double): BigDecimal = bound match
  case i: Int    => BigDecimal(i)
  case l: Long   => BigDecimal(l)
  case d: Double => BigDecimal(d)
