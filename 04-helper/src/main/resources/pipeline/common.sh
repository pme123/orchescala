set -euo pipefail
cd "$(dirname "$0")/.."
fail() { echo "!!! $1 !!!" >&2; exit 1; }
# what stops a release, but not a rehearsal
stop() { if $RELEASE; then fail "$1"; else echo "WARNING: a release would stop here: $1"; fi; }
step() { printf '\n=== %s\n' "$1"; }
value() { sed -nE "s/.*val $1 *= *\"([^\"]*)\".*/\1/p" "$2" | head -n 1; }

WORK=$(mktemp -d) # files of this run only

# before the build, not in the middle of the release - on a Mac the variables may come from somewhere else
check_variables() {
  local name
  if $RELEASE && [ -n "${CI_JOB_TOKEN:-}" ]; then
    for name in ${PATCH_NEEDS:-PATCH_TOKEN}; do
      [ -n "${!name:-}" ] || fail "The variable $name is missing (protected ones are only there on protected branches)"
    done
  fi
}

# may CI_REGISTRY_USER push the image? Opens an upload and cancels it, no content is sent
may_push() { # <registry> <image>
  local auth realm service bearer location
  auth=$(curl -s -m 30 -o /dev/null -D - "https://$1/v2/" | tr -d '\r' | grep -i '^www-authenticate: bearer ') || return 1
  realm=$(sed -nE 's/.*realm="(https:[^"]*)".*/\1/p' <<< "$auth")
  service=$(sed -nE 's/.*service="([^"]*)".*/\1/p' <<< "$auth")
  [ -n "$realm" ] || return 1
  bearer=$(printf 'user = "%s:%s"\n' "${CI_REGISTRY_USER:-}" "${CI_REGISTRY_PASSWORD:-}" \
    | curl -s -m 30 -K - "$realm?service=$service&scope=repository:$2:pull,push" \
    | sed -nE 's/.*"token" *: *"([^"]*)".*/\1/p') || return 1
  [ -n "$bearer" ] || return 1
  bearer=$(printf 'header = "Authorization: Bearer %s"' "$bearer")
  curl -s -m 30 -K - -X POST -H 'Content-Length: 0' -D "$WORK/upload" -o /dev/null "https://$1/v2/$2/blobs/uploads/" <<< "$bearer" || return 1
  [ "$(awk 'NR==1 {print $2}' "$WORK/upload")" = 202 ] || return 1
  location=$(tr -d '\r' < "$WORK/upload" | awk 'tolower($1)=="location:" {print $2}')
  case "$location" in /*) location="https://$1$location" ;; esac
  case "$location" in "https://$1/"*) curl -s -m 30 -K - -X DELETE -o /dev/null "$location" <<< "$bearer" || true ;; esac
}

# in the pipeline: with DOCKER_AUTH_CONFIG, else with the login of the libraries. On a Mac docker has its login.
login() { # <registry> <image>
  local auth
  [ -n "${CI_JOB_TOKEN:-}" ] || return 0
  step "Login to $1"
  export DOCKER_CONFIG="${DOCKER_CONFIG:-/tmp/.docker}"
  mkdir -p "$DOCKER_CONFIG"
  auth="${DOCKER_AUTH_CONFIG:-}"
  unset DOCKER_AUTH_CONFIG # docker reads it too, a broken one would disturb every command
  [ -z "$auth" ] || printf '%s' "$auth" > "$DOCKER_CONFIG/config.json"
  if [ -n "$auth" ] && docker login "$1" < /dev/null > /dev/null 2>&1; then
    echo "with DOCKER_AUTH_CONFIG"
    return
  fi
  rm -f "$DOCKER_CONFIG/config.json"
  if may_push "$1" "$2" && printf '%s' "$CI_REGISTRY_PASSWORD" | docker login --username "$CI_REGISTRY_USER" --password-stdin "$1" > /dev/null 2>&1; then
    echo "with CI_REGISTRY_USER, DOCKER_AUTH_CONFIG is missing or not valid"
  else
    rm -f "$DOCKER_CONFIG/config.json"
    stop "no login may push to $1: DOCKER_AUTH_CONFIG is missing or not valid, and CI_REGISTRY_USER may not push"
  fi
}

# the release commits everything: on a Mac there can be work that is not committed
check_clean() {
  [ -z "$(git status --porcelain)" ] || stop "there are changes that are not committed:
$(git status --short)"
}

# git for the files of the project itself, not of its pipeline or docs
project_git() { # <command>... -- <more pathspecs>...
  git "$@" . ':!.gitlab' ':!.gitlab-ci.yml' ':!.gitignore' ':!rollout.json' ':!00-docs' ':!00-ki-prompts'
}
# <range> <more pathspecs>...
project_commits() { project_git log --no-merges --format='%h %an: %s' "$1" -- "${@:2}"; }

