case "${1:-}" in
  --dry-run) RELEASE=false ;;
  --release) RELEASE=true ;;
  *) echo "Usage: $0 --dry-run | --release" >&2; exit 1 ;;
esac

# the version of the last release and the next patch: CURRENT, NEXT
versions() {
  CURRENT=$(sed -nE 's/^## ([0-9]+\.[0-9]+\.[0-9]+) .*/\1/p' CHANGELOG.md | head -n 1)
  [[ "$CURRENT" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]] || fail "No version found in CHANGELOG.md"
  NEXT="${BASH_REMATCH[1]}.${BASH_REMATCH[2]}.$((BASH_REMATCH[3] + 1))"
}

# a patch is no way to release the work of somebody else - the commit of a run before that failed is fine
check_unreleased() {
  local commits
  commits=$(git log --no-merges --format='%h %an: %s' "v$CURRENT..HEAD" -- . ':!.gitlab' ':!.gitlab-ci.yml' \
    ':!.gitignore' ':!rollout.json' ':!00-docs' ':!00-ki-prompts' \
    | grep -vE '^[0-9a-f]+ (Patch pipeline: |[^:]*: Init new Version)' || true)
  [ -z "$commits" ] || stop "develop has commits that are not released yet:
$commits"
}

# commit, changelog, publish with the helper, tag
release() { # <message of the commit> <command of the helper>...
  local message="$1"; shift
  step "Release $NEXT"
  git add --all
  git diff --cached --quiet || git commit --quiet -m "$message"
  # writes the draft of the CHANGELOG and stops with an error - another error leaves no draft. Before the push: then
  # nothing of a release that did not start is on develop.
  if "$@" publish "$NEXT"; then fail "The helper did not stop for the draft of the CHANGELOG"; fi
  grep -q '^//---DRAFT start' CHANGELOG.md || fail "The helper wrote no draft into CHANGELOG.md, its error is above"
  git push origin HEAD:develop || fail "Cannot push to develop: PATCH_TOKEN expired, its role too low, or develop moved"
  sed -i.bak -E '/^\/\/---DRAFT (start|end)[[:space:]]*$/d' CHANGELOG.md && rm CHANGELOG.md.bak
  "$@" publish "$NEXT"
  git ls-remote --exit-code origin "refs/tags/v$NEXT" > /dev/null || fail "The tag v$NEXT is missing"
  step "Released $NAME $NEXT"
}
