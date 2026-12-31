#!/usr/bin/env bash
# DO NOT ADJUST. This file is replaced by `./helper.scala update`.
# After patch-release has run in the apps: opens an issue with their new versions, for the config of the environments.
#   .gitlab/versions-issue.sh              opens the issue, or updates the open one of the same company version
#   .gitlab/versions-issue.sh --dry-run    only prints it
# From patch-release.sh: apps.txt, the apps it started with their versions before, and security.md, if it was a security
# update.
# Needs ISSUE_TOKEN: a project access token (`api`, Reporter). ISSUE_MENTIONS: who is informed, e.g. "@acme/developers".
# ISSUE_TICKETS: the prefixes of the Jira tickets, e.g. "SHOP|CARD" - without it there are no tickets.
{ # read as a whole, like patch-release.sh
set -euo pipefail
cd "$(dirname "$0")/.."
fail() { echo "!!! $1 !!!" >&2; exit 1; }
value() { sed -nE "s/.*val $1 *= *\"([^\"]*)\".*/\1/p" | head -n 1; }
# reads to the end: a closed pipe would stop the script
newest_release() { awk '/^## [0-9]+\.[0-9]+\.[0-9]+ / && !found { print $2; found = 1 }'; }
# acme-fil-is -> acmeFilIs, as the versions are called in VERSIONS.conf
camel() { awk -F- '{ r = $1; for (i = 2; i <= NF; i++) r = r toupper(substr($i, 1, 1)) substr($i, 2); print r }' <<< "$1"; }
# the tickets in the changelog (stdin) of the versions after $1: the newest is at the top
tickets_since() {
  [ -n "$1" ] && [ -n "${ISSUE_TICKETS:-}" ] || return 0
  awk -v since="$1" 'function number(v, p) { split(v, p, "."); return (p[1] * 1000 + p[2]) * 1000 + p[3] }
    /^## [0-9]+\.[0-9]+\.[0-9]+/ { isNew = number($2) > number(since) } isNew' \
    | { grep -owE "($ISSUE_TICKETS)-[0-9]+" || true; } | sort -u -t- -k1,1 -k2,2n | paste -sd' ' -
}

[ -f apps.txt ] || { echo "No apps were started, no issue needed."; exit 0; }
DRY_RUN=false
if [ "${1:-}" = --dry-run ]; then DRY_RUN=true; fi
$DRY_RUN || [ -n "${ISSUE_TOKEN:-}" ] || fail "The variable ISSUE_TOKEN is missing (protected ones are only there on protected branches)"
export GIT_TERMINAL_PROMPT=0
work=$(mktemp -d)

# this pipeline started before the release: what is released is on develop
git fetch --quiet origin develop
own() { git show "FETCH_HEAD:$1" 2> /dev/null || true; }
NAME=$(own project/ProjectDef.scala | value name)
VERSION=$(own CHANGELOG.md | newest_release)
ORCHESCALA=$(own project/Settings.scala | value orchescalaV)
IMAGE=$(own project/ProjectDef.scala | value dockerBaseImage)
own 00-docs/VERSIONS.conf > "$work/versions"
# in production is VERSIONS.conf, or as long as the next release is prepared there the one before
production=VERSIONS.conf
if own 00-docs/CONFIG.conf | grep -qE '^ *released *= *false'; then production=VERSIONS_PREVIOUS.conf; fi
own "00-docs/$production" > "$work/production"

# without the comments: they are the tickets of the version that was there before. One without a version keeps it, it says
# why there is none
grep 'WorkerVersion *= *"' "$work/versions" | sed -E 's|^([^"]*"[^"]+").*|\1|' > "$work/workers" || true
released=0 # by this pipeline
current=0  # on this version of the company project, also by a pipeline before
: > "$work/processes"
: > "$work/missing"
while read -r name url before; do
  key=$(camel "$name")
  now=""
  if git clone --quiet --depth 1 --no-checkout --branch develop "$url" "$work/$name" 2> /dev/null; then
    now=$(git -C "$work/$name" show HEAD:CHANGELOG.md | newest_release)
  fi
  if [ -z "$now" ]; then echo "- $name: nicht lesbar" >> "$work/missing"; continue; fi
  # the last release, develop can be ahead of it. The apps were started again: this one was released the first time
  git -C "$work/$name" fetch --quiet --depth 1 origin "refs/tags/v$now:refs/tags/v$now" 2> /dev/null || true
  uses=$(git -C "$work/$name" show "v$now:project/Settings.scala" 2> /dev/null | value customerOrchescalaV || true)
  if [ "$now" != "$before" ]; then released=$((released + 1)); fi
  if [ "$now" != "$before" ] || [ "$uses" = "$VERSION" ]; then current=$((current + 1)); else echo "- $name: weiterhin $now" >> "$work/missing"; fi
  # what is new for production, as in the comments of VERSIONS.conf
  since=$(sed -nE "s/^ *${key}WorkerVersion *= *\"([^\"]+)\".*/\1/p" "$work/production" | head -n 1)
  tickets=$({ git -C "$work/$name" show "v$now:CHANGELOG.md" 2> /dev/null || true; } | tickets_since "$since")
  # not in production yet: all of its tickets would be new
  if [ -z "$since" ] && [ -n "${ISSUE_TICKETS:-}" ]; then tickets="neu, noch nicht in PRD"; fi
  line="\"$now\"${tickets:+ // $tickets}"
  echo "$name $before -> $now"
  if grep -q "^ *${key}WorkerVersion *=" "$work/workers"; then
    sed -i.bak -E "s|^( *${key}WorkerVersion *= *)\"[^\"]*\"|\1$line|" "$work/workers"
  else
    echo "  ${key}WorkerVersion = $line" >> "$work/workers"
  fi
  # the processes are deployed on their own: only needed if a file changed since production in the folder of an engine -
  # these are deployed, with their scripts and forms
  old=$(sed -nE "s/^ *${key}Version *= *\"([^\"]+)\".*/\1/p" "$work/production" | head -n 1)
  if [ -n "$old" ] && [ "$old" != "$now" ]; then
    if git -C "$work/$name" fetch --quiet --depth 1 origin "refs/tags/v$old:refs/tags/v$old" "refs/tags/v$now:refs/tags/v$now" 2> /dev/null; then
      files=$(git -C "$work/$name" diff --name-only "v$old" "v$now" -- src/main/resources/{camunda,camunda8,operaton} \
        | cut -d/ -f4 | sort | uniq -c | awk '{ printf "%s%s %s", separator, $2, $1; separator = ", " }')
      [ -z "$files" ] || echo "  ${key}Version = \"$now\" // PRD $old, Dateien geändert: $files" >> "$work/processes"
    else
      echo "  // $name: Tag v$old oder v$now fehlt, nicht verglichen" >> "$work/processes"
    fi
  fi
done < apps.txt

if [ "$released" = 0 ]; then echo "No app has a new version, no issue needed."; exit 0; fi

TITLE="Neue Worker-Versionen ($NAME $VERSION)"
{
  echo "Die Patch-Pipeline hat $current Apps released: orchescala $ORCHESCALA${IMAGE:+, Base Image ${IMAGE##*:}}."
  if [ -s security.md ]; then printf '\n### Behobene Sicherheitslücken\n**Dieses Update ist zwingend.**\n\n%s\n' "$(cat security.md)"
  else printf '\nEin normales Update, ohne Security-Fix.\n'; fi
  printf '\n- [ ] TST\n- [ ] IMP\n- [ ] PRD\n'
  printf '\n### Worker-Versionen\n```\n%s\n```\n' "$(cat "$work/workers")"
  if [ -s "$work/processes" ]; then
    printf '\n### Prozesse geändert seit PRD\nBei Bedarf auch anheben:\n```\n%s\n```\n' "$(cat "$work/processes")"
  fi
  if [ -s "$work/missing" ]; then printf '\n### Nicht released\n%s\n' "$(cat "$work/missing")"; fi
  if [ -n "${CI_PIPELINE_URL:-}" ]; then printf '\n[Pipeline](%s)\n' "$CI_PIPELINE_URL"; fi
  if [ -n "${ISSUE_MENTIONS:-}" ]; then printf '\nZur Information: %s\n' "$ISSUE_MENTIONS"; fi
} > "$work/issue.md"
printf '\n=== %s\n' "$TITLE"
cat "$work/issue.md"
if $DRY_RUN; then exit 0; fi

issues="$CI_API_V4_URL/projects/$CI_PROJECT_ID/issues"
# the token not as an argument
api() { printf 'header = "PRIVATE-TOKEN: %s"\n' "$ISSUE_TOKEN" | curl -sS -m 60 -f -K - "$@"; }
# the first iid of the answer is the one of the issue
iid() { grep -oE '"iid": *[0-9]+' | head -n 1 | tr -dc 0-9 || true; }
# the search also finds similar titles: only the issue with exactly this one is updated. Its checkboxes are open again,
# there are new versions to deploy
same_title() { grep -oE '"iid": *[0-9]+, *"project_id": *[0-9]+, *"title": *"[^"]*"' | sed -E 's/"title": *"/"title":"/' | grep -F "\"title\":\"$TITLE\"" || true; }
found=$(api -G --data-urlencode "search=$TITLE" -d in=title -d state=opened "$issues") || fail "The issues cannot be read, ISSUE_TOKEN expired or without api"
open=$(same_title <<< "$found" | iid)
if [ -n "$open" ]; then
  answer=$(api -X PUT --data-urlencode "description@$work/issue.md" "$issues/$open") || fail "The issue $open cannot be updated"
else
  answer=$(api -X POST --data-urlencode "title=$TITLE" --data-urlencode "description@$work/issue.md" "$issues") || fail "The issue cannot be created"
fi
printf '\n=== %s/-/issues/%s\n' "$CI_PROJECT_URL" "$(iid <<< "$answer")"
exit
}
