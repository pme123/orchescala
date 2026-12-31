#!/usr/bin/env bash
# DO NOT ADJUST. This file is replaced by `./helper.scala update`.
# A release by hand in GitLab, from develop. For the pipeline (see .gitlab-ci.yml):
#   .gitlab/release.sh --prepare patch|minor|major   the next version and the CHANGELOG, as a merge request
#   .gitlab/release.sh --publish                     releases the newest version of the CHANGELOG, after that merge
# Needs the variables of PATCH_NEEDS and a login to push the image, like patch-release.sh.
{ # read as a whole, like patch-release.sh
RELEASE=true # there is no rehearsal
@@COMMON@@
@@PROJECT@@
# the last release: the highest tag, without the security patches (1.2.3-1)
last_release() {
  git tag --list 'v*' | sed -nE 's/^v([0-9]+\.[0-9]+\.[0-9]+)$/\1/p' | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1
}
newest_in_changelog() { sed -nE 's/^## ([0-9]+\.[0-9]+\.[0-9]+) .*/\1/p' CHANGELOG.md | head -n 1; }

next_version() { # <version> <patch|minor|major>
  [[ "$1" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]] || fail "No release found in the tags"
  case "$2" in
    patch) echo "${BASH_REMATCH[1]}.${BASH_REMATCH[2]}.$((BASH_REMATCH[3] + 1))" ;;
    minor) echo "${BASH_REMATCH[1]}.$((BASH_REMATCH[2] + 1)).0" ;;
    major) echo "$((BASH_REMATCH[1] + 1)).0.0" ;;
    *) fail "Usage: $0 --prepare patch|minor|major" ;;
  esac
}

prepare() { # <patch|minor|major>
  local branch base url answer options
  NEXT=$(next_version "$CURRENT" "$1")
  branch="release/$NEXT"
  step "$NAME: $CURRENT -> $NEXT"
  [ "$(newest_in_changelog)" = "$CURRENT" ] || fail "The CHANGELOG has $(newest_in_changelog), but the last release is $CURRENT. Release it with RELEASE_TYPE publish"
  answer=$(git ls-remote origin "refs/heads/$branch")
  [ -z "$answer" ] || fail "The branch $branch is already there: merge its merge request. To prepare it again, close that one, if there is one, and delete the branch"
  [ -n "$(git log --no-merges --format=%s "v$CURRENT..HEAD" | grep -v '^Init new Version' || true)" ] || fail "There is nothing new since $CURRENT"

  # before the merge request: with red tests there is none, and develop stays as it is
  step "Tests"
  run_tests

  step "CHANGELOG"
  base=$(git rev-parse HEAD)
  # writes the draft and stops with an error, before anything is changed or pushed - another error leaves no draft
  if run_helper publish "$NEXT"; then fail "The helper did not stop for the draft of the CHANGELOG"; fi
  grep -q '^//---DRAFT start' CHANGELOG.md || fail "The helper wrote no draft into CHANGELOG.md, its error is above"
  sed -i.bak -E '/^\/\/---DRAFT (start|end)[[:space:]]*$/d' CHANGELOG.md && rm CHANGELOG.md.bak
  [ "$(git status --porcelain)" = " M CHANGELOG.md" ] || fail "Not only the CHANGELOG changed:
$(git status --short)"

  step "Merge request"
  git checkout --quiet -B "$branch" # the runner can still have the one of a run before
  git commit --quiet --all -m "Release $NEXT: CHANGELOG" -m "Commits up to $base"
  url="${CI_PROJECT_URL:-}/-/edit/$branch/CHANGELOG.md"
  options=(-o merge_request.create -o merge_request.target=develop -o merge_request.remove_source_branch
    -o "merge_request.title=Release $NEXT (last release: $CURRENT)"
    # a push option is one line
    -o "merge_request.description=<p>1. Adjust the <a href=\"$url\">CHANGELOG</a> on this branch, if needed.</p><p>2. <b>The merge releases $NEXT</b>: libraries, image, docs and the tag. Please do not squash.</p><p>No release? Close it and delete the branch, develop is not changed.</p>")
  [ -z "${GITLAB_USER_LOGIN:-}" ] || options+=(-o "merge_request.assign=$GITLAB_USER_LOGIN")
  answer=$(git push "${options[@]}" origin "$branch" 2>&1) || fail "Cannot push $branch: $answer"
  echo "$answer"
  grep -q '/merge_requests/[0-9]' <<< "$answer" || echo "WARNING: GitLab did not confirm a merge request. If there is none, create it from $branch to develop."
  step "Prepared $NAME $NEXT - the merge releases it"
}

# commits that came to develop after the draft are not in the CHANGELOG
check_newer_commits() {
  local base commits
  base=$(git log -1 --format=%b --grep="^Release $NEXT: CHANGELOG\$" | sed -nE 's/^Commits up to ([0-9a-f]{40})$/\1/p')
  if [ -z "$base" ]; then
    [ "${CI_PIPELINE_SOURCE:-}" = web ] || fail "The commit of the draft is missing (squashed?): it is not known, whether the CHANGELOG has all commits. Check it, then start a pipeline with RELEASE_TYPE publish"
    echo "WARNING: the commit of the draft is missing (squashed?) - not checked, whether the CHANGELOG has all commits"
    return
  fi
  # the files, not the commits: a merge can change something too
  if project_git diff --quiet "$base" HEAD -- ':!CHANGELOG.md'; then TESTED=true; fi
  commits=$(project_commits "$base..HEAD" ':!CHANGELOG.md')
  [ -n "$commits" ] || return 0
  if [ "${CI_PIPELINE_SOURCE:-}" = web ]; then
    echo "WARNING: these commits came after the draft of the CHANGELOG:
$commits"
  else
    fail "These commits came after the draft of the CHANGELOG. Add them to it on develop, then start a pipeline with RELEASE_TYPE publish:
$commits"
  fi
}

publish() {
  NEXT=$(newest_in_changelog)
  [ -n "$NEXT" ] || fail "No version found in CHANGELOG.md"
  step "$NAME: $CURRENT -> $NEXT"
  if git rev-parse --quiet --verify "refs/tags/v$NEXT" > /dev/null; then fail "$NEXT is already released. Prepare the next release first"; fi
  ! grep -q '^//---DRAFT' CHANGELOG.md || fail "The CHANGELOG is still a draft"
  TESTED=false # is it the code that --prepare has tested?
  check_newer_commits

  step "Tests"
  if [ "$TESTED" = true ]; then echo "Done before the merge request, the code is the same"; else run_tests; fi

  step "Release $NEXT"
  run_helper publish "$NEXT"
  git ls-remote --exit-code origin "refs/tags/v$NEXT" > /dev/null || fail "The tag v$NEXT is missing"
  step "Released $NAME $NEXT"
}

NAME=$(value name project/ProjectDef.scala)
[ "$(basename "$PWD")" = "$NAME" ] || fail "The folder has to be called $NAME"
[ "$(git branch --show-current)" = develop ] || fail "A release is made from develop"
CURRENT=$(last_release)
check_variables
check_clean
# also before the draft: a missing login must not show up only after the merge
login_image
case "${1:-}" in
  --prepare) prepare "${2:-}" ;;
  --publish) publish ;;
  *) fail "Usage: $0 --prepare patch|minor|major | --publish" ;;
esac
exit
}
