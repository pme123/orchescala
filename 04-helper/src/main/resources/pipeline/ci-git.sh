#!/usr/bin/env bash
# DO NOT ADJUST. This file is replaced by `./helper.scala update`.
# Git in the pipeline, for patch-release.sh and release.sh:
#   .gitlab/ci-git.sh             may read the other projects: the docs (`api/run`) clone them, with ssh urls
#   .gitlab/ci-git.sh --release   may also push this project, and is on develop like a release on a Mac
# The tokens come from the environment through a credential helper: not in a url, an argument or the log.
{ # read as a whole: the checkout of develop can replace this file while it runs
set -euo pipefail
cd "$(dirname "$0")/.."
[ -n "${CI_JOB_TOKEN:-}" ] || { echo "!!! $0 is only for the pipeline !!!" >&2; exit 1; }
fail() { echo "!!! $1 !!!" >&2; exit 1; }
export GIT_TERMINAL_PROMPT=0

git config --global --add safe.directory "$PWD"
for url in "ssh://git@${CI_SERVER_HOST}:${CI_SERVER_SHELL_SSH_PORT:-2222}/" "ssh://git@${CI_SERVER_HOST}/" "git@${CI_SERVER_HOST}:"; do
  git config --global --add "url.${CI_SERVER_URL}/.insteadOf" "$url"
done
# PATCH_TOKEN is of the group, it reads every project. Without it (not a protected branch) the job token has to do: it
# reads only projects that allow this one (Settings > CI/CD > Job token permissions).
# Only for this server: another one that asks for a login must not get a token.
# shellcheck disable=SC2016
git config --global "credential.${CI_SERVER_URL}.helper" '!f() { if [ -n "${PATCH_TOKEN:-}" ]; then echo username=oauth2; echo "password=${PATCH_TOKEN}"; else echo username=gitlab-ci-token; echo "password=${CI_JOB_TOKEN}"; fi; }; f'
# says which token is used, and why the server refuses it - never the token itself
if [ -n "${PATCH_TOKEN:-}" ]; then login="oauth2:$PATCH_TOKEN"; echo "git reads with PATCH_TOKEN"
else login="gitlab-ci-token:$CI_JOB_TOKEN"; echo "git reads with the job token, PATCH_TOKEN is NOT SET (branch protected: ${CI_COMMIT_REF_PROTECTED:-unknown})"; fi
# this project and the ones it depends on
for project in "$CI_PROJECT_NAME" $(sed -nE 's/.*% "([^"]+)-domain" %.*/\1/p' project/ProjectDef.scala); do
  answer=$(printf 'user = "%s"\n' "$login" | curl -s -m 20 -K - -w '\n%{http_code}' \
    "$CI_SERVER_URL/$CI_PROJECT_NAMESPACE/$project.git/info/refs?service=git-upload-pack" | tr -d '\0' || true)
  status=${answer##*$'\n'}
  if [ "$status" = 200 ]; then echo "  $project: ok"; else echo "  $project: $status $(head -c 400 <<< "${answer%$'\n'*}" | tr '\n' ' ')"; fi
done
[ "${1:-}" = --release ] || exit 0

[ -n "${PATCH_TOKEN:-}" ] || fail "PATCH_TOKEN is missing (protected variables are only there on protected branches)"
url="${CI_PROJECT_URL}.git"
git config user.name "Patch pipeline"
git config user.email "noreply@${CI_SERVER_HOST}"
git config --replace-all "credential.${CI_SERVER_URL}.helper" "" # without the one above
# shellcheck disable=SC2016
git config --add "credential.${CI_SERVER_URL}.helper" '!f() { echo username=oauth2; echo "password=${PATCH_TOKEN}"; }; f'
git remote set-url origin "$url"
# the runner rewrites the urls of the server (insteadOf) to the ones with its CI_JOB_TOKEN, which may not push. For a
# push, this rule wins and keeps the url as it is.
git config "url.${url}.pushInsteadOf" "$url"

git fetch --quiet --tags origin "+refs/heads/develop:refs/remotes/origin/develop" "+refs/heads/master:refs/remotes/origin/master"
# A run before that failed can have pushed its commit with the new versions: with Retry this one goes on from there. It is
# refused, if somebody else has pushed. The name of the author is enough: it is against an accident, and who can push to
# develop can release too.
if [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/develop)" ]; then
  authors=$(git log --format=%an HEAD..origin/develop)
  if ! git merge-base --is-ancestor HEAD origin/develop || grep -qvxF "Patch pipeline" <<< "$authors"; then
    fail "develop moved since this pipeline started, start a new one"
  fi
  echo "develop has newer commits, all of this pipeline: goes on from $(git rev-parse --short origin/develop)"
fi
# the release commits to develop and merges it into master
git checkout --quiet -B develop --track origin/develop
git branch --quiet --force --track master origin/master
# finds an expired token before the build; whether a branch is protected against it shows only the real push
git push --quiet --dry-run origin develop master || fail "Cannot push, see the message of git above - e.g. PATCH_TOKEN expired or its role too low"
echo "On develop, may push to $url"
exit
}
