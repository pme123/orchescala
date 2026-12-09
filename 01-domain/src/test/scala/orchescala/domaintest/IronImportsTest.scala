package orchescala.domaintest

import orchescala.domain.*
import io.github.iltotore.iron.*
import io.github.iltotore.iron.constraint.all.*

// a project that imports Iron's constraints itself, next to `orchescala.domain.*`: the names
// `orchescala.domain` brings are the same ones - no ambiguous reference
class IronImportsTest extends munit.FunSuite:

  type Name  = String :| MinLength[1]
  type Mail  = String :| (Not[Blank] & ValidEmail)
  type Count = Int :| Positive
  type Code  = String :| Match["[A-Z]{2}"]

  test("the constraints with both imports in scope"):
    val name: Name   = "Peter"
    val count: Count = 3
    assertEquals(name.toString, "Peter")
    assertEquals(count + 1, 4)
    assert(("no mail": String).refineEither[Not[Blank] & ValidEmail].isLeft)
    assert(("CH": String).refineEither[Match["[A-Z]{2}"]].isRight)
end IronImportsTest
