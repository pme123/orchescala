login_image() { login "$(sed -nE 's/.*dockerRepository := Some\("([^"]*)"\).*/\1/p' project/Settings.scala | head -n 1)" "$NAME-worker"; }
run_helper() { ./helper.scala "$@"; }
# no simulations: they need a running engine
run_tests() { sbt --server "set Global / concurrentRestrictions := Seq(sbt.Tags.limitAll(2)); Test/compile; domain/test; api/test; worker/test"; }
