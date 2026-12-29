#!/usr/bin/env bash
# DO NOT ADJUST. This file is replaced by `./helper.scala update`.
# Raises this app to the newest company project, and with it orchescala, the base image and the libraries. Tests it and
# releases the next patch version. The versions of the other apps it uses stay: the build takes the newest company
# project for their workers too. So the apps do not wait for each other, only for the company project.
# For the pipeline (see .gitlab-ci.yml), it also runs on a Mac.
#   ./patch-release.sh --dry-run    releases nothing: raises, tests and builds the image, also if nothing is new
#   ./patch-release.sh --release
# Needs for the release: the variables of PATCH_NEEDS and a login to push the image: DOCKER_AUTH_CONFIG, else the one of
# the libraries (CI_REGISTRY_USER).
{ # read as a whole: the update replaces this file while it runs
@@COMMON@@
minor() { echo "${1%.*}"; }
base_image() { sed -nE 's/.*dockerBaseImage := "([^"]*)".*/\1/p' "$1" | head -n 1; }
# the newest release of a library; a lookup can fail, then there is no version - never a placeholder
newest() {
  local version pause
  for pause in 0 10 30; do
    sleep "$pause"
    version=$(cs complete-dep "$1:" --mode force 2> /dev/null | grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1 || true)
    if [ -n "$version" ]; then echo "$version"; return; fi
  done
  fail "No version of $1 found"
}

NAME=$(value name project/ProjectDef.scala)
ORG=$(value org project/ProjectDef.scala)
check_variables
check_clean
login "$(sed -nE 's/.*dockerRepository := Some\("([^"]*)"\).*/\1/p' project/Settings.scala | head -n 1)" "$NAME-worker"

step "Versions"
versions
COMPANY=$(newest "$ORG:$ORG-orchescala-helper_3")
# of the last release, develop can be ahead of it
git show "v$CURRENT:project/Settings.scala" > "$WORK/released-settings"
OLD_COMPANY=$(value customerOrchescalaV "$WORK/released-settings")
OLD_ORCHESCALA=$(value orchescalaV "$WORK/released-settings")
OLD_IMAGE=$(base_image "$WORK/released-settings")
echo "$NAME $CURRENT -> $NEXT"
# the helper writes to a sub folder otherwise
[ "$(basename "$PWD")" = "$NAME" ] || fail "The folder has to be called $NAME"
echo "company project $OLD_COMPANY -> $COMPANY"

step "Update"
sed -i.bak -E "s|^(//> using dep .*-helper:).*|\1$COMPANY|" helper.scala && rm helper.scala.bak
./helper.scala update
git checkout --quiet -- project/ProjectDef.scala # the versions of the other apps stay
grep -q '^patch-release:' .gitlab-ci.yml || fail "The update removed the job patch-release: pipelineConfig.patchRelease is missing in the company project"
[ "$(value customerOrchescalaV project/Settings.scala)" = "$COMPANY" ] || fail "The update did not take the company project $COMPANY"
if grep -v 'val version' project/ProjectDef.scala project/Settings.scala | grep -q 'SNAPSHOT"'; then
  fail "A lookup failed in the update: there is a SNAPSHOT dependency"
fi
grep -q 'dockerBuildSettings,' build.sbt || fail "build.sbt: dockerBuildSettings is missing in the module worker"
ORCHESCALA=$(value orchescalaV project/Settings.scala)
IMAGE=$(base_image project/Settings.scala)
echo "orchescala $OLD_ORCHESCALA -> $ORCHESCALA, base image $OLD_IMAGE -> $IMAGE"
git --no-pager diff --stat
if $RELEASE && [ "$COMPANY $ORCHESCALA $IMAGE" = "$OLD_COMPANY $OLD_ORCHESCALA $OLD_IMAGE" ]; then
  echo "The company project is not new, no release needed."; exit 0
fi
# the workers of the other apps are built with the old versions, that fits only within the same minor version
if [ "$(minor "$COMPANY") $(minor "$ORCHESCALA")" != "$(minor "$OLD_COMPANY") $(minor "$OLD_ORCHESCALA")" ]; then
  stop "a new minor version of the company project or orchescala is no patch, raise the apps by hand in their order"
fi
check_unreleased

step "Tests"
# no simulations: they need a running engine
sbt --server "set Global / concurrentRestrictions := Seq(sbt.Tags.limitAll(2)); Test/compile; domain/test; api/test; worker/test"

if ! $RELEASE; then
  step "Image"
  sbt --server "worker / Docker / publishLocal"
  docker image ls --format '{{.Repository}}:{{.Tag}} {{.Size}}' | grep "$NAME-worker" | head -n 3 || true
  step "Docs" # part of the release: clones the other projects, uploads nothing
  if ! sbt --server "api/run"; then
    [ -z "${PATCH_TOKEN:-}" ] && [ -n "${CI_JOB_TOKEN:-}" ] || fail "The docs failed"
    echo "WARNING: the docs failed. Without PATCH_TOKEN that can be the missing access to the other projects."
  fi
  step "Dry run: $NEXT is not released"
  exit 0
fi

release "Updated Orchescala to $ORCHESCALA, $ORG-orchescala $COMPANY, base image ${IMAGE##*:}." ./helper.scala
exit
}
