package orchescala
package simulation

import orchescala.domain.*
import orchescala.domain.CamundaVariable.*

import scala.reflect.ClassTag

case class TestOverride(
    key: String,
    overrideType: TestOverrideType,
    value: Option[CamundaVariable] = None
)

case class TestOverrides(overrides: Seq[TestOverride]): // Seq[TestOverride])

  def :+(testOverride: TestOverride): TestOverrides = TestOverrides(
    overrides :+ testOverride
  )
end TestOverrides

enum TestOverrideType:
  case Exists, NotExists, IsEquals, HasSize, Contains

object TestOverrideType:
  given InOutCodec[TestOverrideType] = deriveCodec
  given ApiSchema[TestOverrideType]  = deriveApiSchema

def addOverride[
    T <: Product
](
    model: T,
    key: String,
    overrideType: TestOverrideType,
    value: Option[CamundaVariable] = None
): TestOverrides =
  val testOverride                    = TestOverride(key, overrideType, value)
  val newOverrides: Seq[TestOverride] = model match
    case TestOverrides(overrides) =>
      overrides :+ testOverride
    case _                        =>
      Seq(testOverride)
  TestOverrides(newOverrides)
end addOverride

object TestOverrides:
  given InOutCodec[TestOverrides] = deriveInOutCodec

object TestOverride:
  given InOutCodec[TestOverride] = deriveInOutCodec

trait TestOverrideExtensions:

  extension [T <: WithTestOverrides[T]](withOverride: T)

    def exists(
        key: String
    ): T =
      add(key, TestOverrideType.Exists)

    def notExists(
        key: String
    ): T =
      add(key, TestOverrideType.NotExists)

    def isEquals[V: InOutEncoder](
        key: String,
        value: V
    ): T =
      add(
        key,
        TestOverrideType.IsEquals,
        camundaVariable(value)
      )
    // used for collections
    def hasSize(
        key: String,
        size: Int
    ): T =
      add(
        key,
        TestOverrideType.HasSize,
        Some(CInteger(size))
      )

    // used for collections
    def contains(
        key: String,
        value: CamundaVariable
    ): T =
      add(
        key,
        TestOverrideType.Contains,
        Some(value)
      )

    private def add(
        key: String,
        overrideType: TestOverrideType,
        value: Option[CamundaVariable] = None
    ): T =
      withOverride.add(TestOverride(key, overrideType, value))
        .asInstanceOf[T]

    private def camundaVariable[V: InOutEncoder](
        value: V
    ) =
      val v = value match
        case _: scala.reflect.Enum => value
        case _: (Seq[?] | Product) => value.asJson
        case _                     => value
      Some(CamundaVariable.valueToCamunda(v))
    end camundaVariable
  end extension
end TestOverrideExtensions
