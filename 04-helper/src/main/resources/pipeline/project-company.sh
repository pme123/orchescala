has_image() { grep -q 'dockerBuildSettings' build.sbt; } # the gateway
login_image() { if has_image; then login "$(value dockerRepository project/ProjectDef.scala)" "$NAME-gateway"; fi; }
# helper.scala uses a SNAPSHOT of its own project, which is only on the Mac of the developer: here the last release
run_helper() {
  sed -E "s|^(//> using dep .*-helper:).*|\1$CURRENT|" helper.scala > "$WORK/helper.scala"
  grep -q -- "-helper:$CURRENT$" "$WORK/helper.scala" || fail "helper.scala has no dependency on the helper"
  scala shebang "$WORK/helper.scala" "$@"
}
run_tests() { sbt --server "set Global / concurrentRestrictions := Seq(sbt.Tags.limitAll(2)); Test/compile; test"; }
