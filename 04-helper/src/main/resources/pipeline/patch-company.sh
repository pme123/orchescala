#!/usr/bin/env bash
# DO NOT ADJUST. This file is replaced by `./helper.scala update`.
# Raises this company project to the newest patch of orchescala and of the base image, with the files orchescala generates
# (`./helper.scala update`, also this one). Tests it and releases the next patch version. Then it writes apps.yml, the
# pipeline that starts patch-release in the apps.
# For the pipeline (see .gitlab-ci.yml), it also runs on a Mac.
#   ./patch-release.sh --dry-run    releases nothing: raises, tests and builds the image, also if nothing is new
#   ./patch-release.sh --release
# At night (a schedule) it only releases a security update: one of the new versions has the section "### Security" in its
# changelog. Started by hand, it takes every new patch.
# START_APPS=true starts the apps also if there is nothing new here, e.g. after some of them failed.
# APPS_PARALLEL is the number of apps that run at the same time (3).
# Only patches: a new minor version of orchescala or of the base image is raised by hand.
# Needs for the release: the variables of PATCH_NEEDS and a login to push the image: DOCKER_AUTH_CONFIG, else the one of
# the libraries (CI_REGISTRY_USER).
{ # read as a whole: the update replaces this file while it runs
@@COMMON@@
BASE_IMAGE=ghcr.io/pme123/orchescala-base-image
BASE_IMAGE_REPO=https://github.com/pme123/orchescala-base-image.git
ORCHESCALA_REPO=https://github.com/pme123/orchescala.git
# the released versions of a repository. For orchescala too: Maven Central can refuse a lookup (rate limit)
released_versions() { git ls-remote --tags "$1" | sed -nE 's|.*refs/tags/v([0-9.]+)$|\1|p'; }
# the tag is there some minutes before the libraries are. Another answer than 404 does not say that (rate limit)
check_published() { # <version of orchescala>
  local status
  status=$(curl -s -m 30 -o /dev/null -w '%{http_code}' \
    "https://repo1.maven.org/maven2/io/github/pme123/orchescala-helper_3/$1/orchescala-helper_3-$1.pom" || true)
  [ "$status" != 404 ] || fail "orchescala $1 is not on Maven Central yet, start again later"
}
# the newest x.y.z of the lines with the same x.y as $1; no version is never a placeholder
newest_patch() { local minor="${1%.*}"; grep -E "^${minor//./\\.}\.[0-9]+$" | sort -t. -k3,3n | tail -n 1 || true; }
# the section Security of the versions after $1 up to $2, from a changelog - nothing if there is none
security_notes() {
  awk -v from="$1" -v to="$2" '
    function number(v, p) { split(v, p, "."); return p[1] * 1000000 + p[2] * 1000 + p[3] }
    /^## +[0-9]+\.[0-9]+\.[0-9]+( |$)/ { version = $2; wanted = number(version) > number(from) && number(version) <= number(to); on = 0; next }
    /^## / { wanted = on = 0; next }
    /^### / { on = wanted && tolower($2) == "security" && NF == 2; if (on) print "**" version "**\n"; next }
    on && NF { print; next }
    on { print "" }'
}
# $WORK/security.md: why an update is one for security, empty if it is none
note_security() { # <name> <repository> <from> <to>
  local notes
  [ "$3" != "$4" ] || return 0
  # an update that cannot be judged is an error, not a normal one
  git clone --quiet --depth 1 --no-checkout --branch "v$4" "$2" "$WORK/changelog-$4" 2> "$WORK/error" || fail "The changelog of $1 $4 cannot be read: $(tail -n 1 "$WORK/error")"
  notes=$(git -C "$WORK/changelog-$4" show HEAD:CHANGELOG.md | security_notes "$3" "$4") || fail "The changelog of $1 $4 cannot be read"
  rm -rf "$WORK/changelog-$4"
  if [ -n "$notes" ]; then printf '#### %s\n%s\n\n' "$1" "$notes" >> "$WORK/security.md"; fi
}
# a security update in a newer minor version never comes by itself: the job is red until it is raised by hand
check_newer_minor() { # <name> <repository> <version>
  local newest
  newest=$(released_versions "$2" | grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1)
  [ "${newest%.*}" != "${3%.*}" ] || return 0
  : > "$WORK/security.md"
  note_security "$1" "$2" "$3" "$newest"
  [ ! -s "$WORK/security.md" ] || fail "$1 $newest has a security update, but only patches of ${3%.*} are raised here. Raise the minor version by hand"
}
replace() { sed -i.bak -E "s|(val $1 *= *\")[^\"]*\"|\1$2\"|" "$3" && rm "$3.bak"; }
# `./helper.scala update` with the new orchescala: helper.scala has the last release of this project, and with it the
# templates of the old one. So the helper is compiled here, with a main class that is only there for this run.
update_files() {
  local main=04-helper/src/main/scala/PatchUpdate.scala site=04-gateway/src/main/resources/site
  trap "rm -f '$main'" EXIT # also if the update fails or the job is cancelled
  printf '@main def patchUpdate(): Unit = %s.orchescala.helper.CompanyOrchescalaDevHelper.runForCompany("update")\n' "$ORG" > "$main"
  sbt --server "helper/runMain patchUpdate" || fail "The generated files could not be updated, the error of sbt is above"
  rm "$main"
  # a link to the docs with the path of this machine: the one of the repository stays, a new one is not committed
  if git ls-files --error-unmatch "$site" > /dev/null 2>&1; then git checkout --quiet -- "$site"; else git clean --quiet --force -- "$site"; fi
  grep -q '^patch-release:' .gitlab-ci.yml || fail "The update removed the job patch-release: pipelineConfig.patchRelease is missing in the company config"
}

# group/project of a clone url: ssh://git@host:22/group/project.git, https://host/group/project.git, git@host:group/project.git
project_path() {
  local path="${1%.git}"
  case "$path" in
    *://*) path="${path#*://}"; path="${path#*/}" ;;
    *:*) path="${path#*:}" ;;
  esac
  echo "$path"
}

# the apps of `apiConfig`: APPS (name and path of those with the patch job on develop), UNREADABLE
# $WORK/apps.txt: their names, clone urls and versions before the start, for versions-issue.sh
APPS=()
UNREADABLE=()
find_apps() {
  local name url dir by_hand=()
  step "Apps"
  dir=$(mktemp -d)
  cat > "$dir/projects.scala" <<SCALA
//> using scala $(value scalaV project/Settings.scala)
//> using dep $ORG::$ORG-orchescala-api:$CURRENT

@main def projects(): Unit =
  for
    repo    <- $ORG.orchescala.api.CompanyApiCreator.apiConfig.projectsConfig.perGitRepoConfigs
    project <- repo.projects
  do println(s"PROJECT \${project.name} \${repo.cloneBaseUrl}/\${project.name}.git")
SCALA
  scala run "$dir/projects.scala" > "$dir/list" || fail "The projects of apiConfig cannot be read"
  while read -r _ name url; do
    if ! GIT_TERMINAL_PROMPT=0 git clone --quiet --depth 1 --no-checkout --branch develop "$url" "$dir/$name" 2> "$dir/error"; then
      UNREADABLE+=("$name")
      echo "WARNING: $name cannot be read: $(grep -m 1 -E '^(remote|fatal|ERROR):' "$dir/error" || tail -n 1 "$dir/error")"
    elif [ -n "$(git -C "$dir/$name" ls-tree --name-only HEAD patch-release.sh)" ]; then
      APPS+=("$name $(project_path "$url")")
      echo "$name $url $(git -C "$dir/$name" show HEAD:CHANGELOG.md 2> /dev/null | sed -nE 's/^## ([0-9]+\.[0-9]+\.[0-9]+) .*/\1/p' | head -n 1)" >> "$WORK/apps.txt"
      echo "with a patch job: $name"
    else by_hand+=("$name"); fi
  done < <(grep '^PROJECT ' "$dir/list")
  rm -rf "$dir"
  [ ${#by_hand[@]} -eq 0 ] || echo "without a patch job, by hand: ${by_hand[*]}"
  [ ${#APPS[@]} -gt 0 ] || stop "No app with a patch job found"
}
# apps.yml: a job for each app that starts its pipeline on develop and takes over the result. The apps share a few resource
# groups: a group runs one app after the other, also after a failed one. All at once are too much for one runner, they ran
# into the timeout of the job. The groups are the same for all pipelines of this project, on purpose: they share the runner.
start_apps() {
  local app number=0 parallel="${APPS_PARALLEL:-3}"
  # not an error: the company project is released already
  [[ "$parallel" =~ ^[1-9][0-9]?$ ]] || { echo "APPS_PARALLEL is not a number from 1 to 99: '$parallel', it is 3" >&2; parallel=3; }
  # for versions-issue.sh
  if [ -f "$WORK/apps.txt" ]; then cp "$WORK/apps.txt" apps.txt; fi
  if [ -s "$WORK/security.md" ]; then cp "$WORK/security.md" security.md; fi
  echo "stages: [apps]"
  for app in "${APPS[@]}"; do
    printf '\n%s:\n  stage: apps\n  resource_group: apps-%s\n  trigger:\n    project: %s\n    branch: develop\n    strategy: depend\n' \
      "${app%% *}" "$((number % parallel + 1))" "${app#* }"
    number=$((number + 1))
  done
  [ ${#UNREADABLE[@]} -eq 0 ] || script_job not-started "echo 'Cannot be read, not started: ${UNREADABLE[*]}'; exit 1"
}
# the apps are started again: what the last release of this project was for
note_last_release() {
  local before
  : > "$WORK/security.md"
  before=$(sed -nE 's/^## ([0-9]+\.[0-9]+\.[0-9]+) .*/\1/p' CHANGELOG.md | sed -n 2p)
  [ -n "$before" ] && git rev-parse --verify --quiet "refs/tags/v$before" > /dev/null || return 0
  # only for the text of the issue: the start of the apps does not fail for it
  git show "v$before:project/Settings.scala" > "$WORK/before-settings" 2> /dev/null || return 0
  git show "v$before:project/ProjectDef.scala" > "$WORK/before-definition" 2> /dev/null || return 0
  note_security orchescala "$ORCHESCALA_REPO" "$(value orchescalaV "$WORK/before-settings")" "$OLD_ORCHESCALA"
  before=$(value dockerBaseImage "$WORK/before-definition")
  case "$OLD_IMAGE $before" in
    "$BASE_IMAGE":*" $BASE_IMAGE":*) note_security "Base Image" "$BASE_IMAGE_REPO" "${before##*:}" "${OLD_IMAGE##*:}" ;;
  esac
}
# GitLab needs a pipeline with at least one job
no_apps() { echo "stages: [apps]"; script_job no-apps "echo '$1'"; }
script_job() { printf '\n%s:\n  stage: apps\n  tags: [%s]\n  image: alpine:3\n  script:\n    - "%s"\n' "$1" "${PATCH_RUNNER:-docker}" "$2"; }

NAME=$(value name project/ProjectDef.scala)
ORG=$(value org project/ProjectDef.scala)
AT_NIGHT=false
if [ "${CI_PIPELINE_SOURCE:-}" = schedule ]; then AT_NIGHT=true; fi
HAS_IMAGE=false # the gateway
if grep -q 'dockerBuildSettings' build.sbt; then
  HAS_IMAGE=true
fi
check_variables
check_clean
if $HAS_IMAGE; then login "$(value dockerRepository project/ProjectDef.scala)" "$NAME-gateway"; fi

step "Versions"
versions
# of the last release, develop can be ahead of it
git show "v$CURRENT:project/Settings.scala" > "$WORK/released-settings"
git show "v$CURRENT:project/ProjectDef.scala" > "$WORK/released-definition"
OLD_ORCHESCALA=$(value orchescalaV "$WORK/released-settings")
ORCHESCALA=$(released_versions "$ORCHESCALA_REPO" | newest_patch "$OLD_ORCHESCALA" || true)
[ -n "$ORCHESCALA" ] || fail "No version of orchescala found"
echo "$NAME $CURRENT -> $NEXT"
echo "orchescala $OLD_ORCHESCALA -> $ORCHESCALA"
[ "$ORCHESCALA" = "$OLD_ORCHESCALA" ] || check_published "$ORCHESCALA"
OLD_IMAGE=$(value dockerBaseImage "$WORK/released-definition")
IMAGE=$OLD_IMAGE
case "$OLD_IMAGE" in
  "$BASE_IMAGE":*)
    IMAGE=$(released_versions "$BASE_IMAGE_REPO" | newest_patch "${OLD_IMAGE##*:}" || true)
    [ -n "$IMAGE" ] || fail "No version of the base image found"
    IMAGE=$BASE_IMAGE:$IMAGE
    echo "base image ${OLD_IMAGE##*:} -> ${IMAGE##*:}" ;;
  "") echo "base image: the one of orchescala" ;;
  *) echo "base image $OLD_IMAGE: not the one of orchescala, it is raised by hand" ;;
esac
note_security orchescala "$ORCHESCALA_REPO" "$OLD_ORCHESCALA" "$ORCHESCALA"
note_security "Base Image" "$BASE_IMAGE_REPO" "${OLD_IMAGE##*:}" "${IMAGE##*:}"
no_release=""
if [ "$ORCHESCALA $IMAGE" = "$OLD_ORCHESCALA $OLD_IMAGE" ]; then
  no_release="Nothing new, no release needed."
elif [ -s "$WORK/security.md" ]; then
  echo "A security update:"
  cat "$WORK/security.md"
elif $AT_NIGHT; then
  no_release="No security update, only a normal one: no release at night. By hand: New pipeline on develop."
fi
if $RELEASE && [ -n "$no_release" ]; then
  echo "$no_release"
  if [ "${START_APPS:-}" = true ]; then
    note_last_release
    find_apps
    start_apps > apps.yml
    exit 0
  fi
  if $AT_NIGHT; then
    check_newer_minor orchescala "$ORCHESCALA_REPO" "$OLD_ORCHESCALA"
    case "$OLD_IMAGE" in "$BASE_IMAGE":*) check_newer_minor "Base Image" "$BASE_IMAGE_REPO" "${OLD_IMAGE##*:}" ;; esac
  fi
  no_apps "$no_release" > apps.yml
  exit 0
fi
check_unreleased

step "Update"
replace orchescalaV "$ORCHESCALA" project/Settings.scala
if [ "$IMAGE" != "$OLD_IMAGE" ]; then
  docker manifest inspect "$IMAGE" > /dev/null || fail "The base image $IMAGE cannot be read"
  replace dockerBaseImage "$IMAGE" project/ProjectDef.scala
fi
update_files
[ "$(value orchescalaV project/Settings.scala) $(value dockerBaseImage project/ProjectDef.scala)" = "$ORCHESCALA $IMAGE" ] || fail "The versions could not be raised"
git status --short
git --no-pager diff --stat

step "Tests"
sbt --server "set Global / concurrentRestrictions := Seq(sbt.Tags.limitAll(2)); Test/compile; test"

find_apps # before the release, nothing may fail after it
if ! $RELEASE; then
  if $HAS_IMAGE; then
    step "Image"
    sbt --server "gateway / Docker / publishLocal"
    docker image ls --format '{{.Repository}}:{{.Tag}} {{.Size}}' | grep "$NAME-gateway" | head -n 3 || true
  fi
  no_apps "A rehearsal starts no apps" > apps.yml
  step "Dry run: $NEXT is not released"
  exit 0
fi

# helper.scala uses a SNAPSHOT of its own project, which is only on the Mac of the developer: here the last release
helper=$(mktemp -d)/helper.scala
sed -E "s|^(//> using dep .*-helper:).*|\1$CURRENT|" helper.scala > "$helper"
grep -q -- "-helper:$CURRENT$" "$helper" || fail "helper.scala has no dependency on the helper"
release "Updated Orchescala to $ORCHESCALA${IMAGE:+, base image ${IMAGE##*:}}." scala shebang "$helper"
start_apps > apps.yml
exit
}
