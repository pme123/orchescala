#!/usr/bin/env bash
# Loads the sbt build of a generated company project with sbt - its project/ProjectDef.scala and
# project/Settings.scala are only strings in the generator (CompanySbtGenerator), so this is the
# place their code (and its $$ escaping) is compiled and run.
#
#   sbt "helper/Test/runMain orchescala.helper.dev.company.CompanyCheckGenerator --sbt target/company-build-check C7 C8 Op"
#   .github/company-build-check.sh target/company-build-check/democompany-orchescala
#
# Three cases of the repos in ProjectDef: none, a release repo, a release repo without url.
set -euo pipefail
dir="$1"
projectDef="$dir/project/ProjectDef.scala"
original="$(cat "$projectDef")"
log="$(mktemp)"

load() { (cd "$dir" && sbt --server "${1:-show domain/publishTo; show domain/credentials}" </dev/null >"$log" 2>&1); }
expect() { grep -qF -- "$1" "$log" || { echo "::error::$2 - expected: $1"; cat "$log"; exit 1; }; }
setRepos() { # artifactoryUrl releaseRepoName
  printf '%s\n' "$original" |
    sed -e "s#val artifactoryUrl = \"\"#val artifactoryUrl = \"$1\"#" \
        -e "s#val releaseRepoName = \"\"#val releaseRepoName = \"$2\"#" >"$projectDef"
  grep -qF "val releaseRepoName = \"$2\"" "$projectDef" || { echo "::error::ProjectDef has changed - adjust this script"; exit 1; }
}

echo "== no release repo: nothing to publish to, no credentials"
load || { echo "::error::the company build does not load"; cat "$log"; exit 1; }
expect "[info] None" "no release repo"

echo "== a release repo: its url, the credentials for the host of the url"
# with spaces around and a slash at the end - read as the helper reads them
setRepos " https://artifactory.example.com/artifactory/ " " releases "
DEMOCOMPANY_MVN_REPOSITORY_USERNAME=check-user DEMOCOMPANY_MVN_REPOSITORY_PASSWORD=check-password load ||
  { echo "::error::the company build with a release repo does not load"; cat "$log"; exit 1; }
expect "Some(Artifactory Realm: https://artifactory.example.com/artifactory/releases)" "the release repo"
expect 'DirectCredentials("Artifactory Realm", "artifactory.example.com", "check-user"' "the credentials for the host of the url"

echo "== a host java.net.URI does not read (with a _): the same host as the helper (RepoConfig.hostOf)"
setRepos "https://repo_host.example.com:8443/artifactory" "releases"
DEMOCOMPANY_MVN_REPOSITORY_USERNAME=check-user DEMOCOMPANY_MVN_REPOSITORY_PASSWORD=check-password load ||
  { echo "::error::the company build with a host with _ does not load"; cat "$log"; exit 1; }
expect 'DirectCredentials("Artifactory Realm", "repo_host.example.com", "check-user"' "the host with _"

echo "== a repo name with a /: the message of the helper, not another repo"
setRepos "https://artifactory.example.com/artifactory" "libs/releases"
if DEMOCOMPANY_MVN_REPOSITORY_USERNAME=check-user DEMOCOMPANY_MVN_REPOSITORY_PASSWORD=check-password load; then
  echo "::error::a repo name with a / must fail"; cat "$log"; exit 1
fi
expect "ProjectDef.releaseRepoName must be one repo name" "the message of a repo name with a /"

echo "== a release repo without url: a clear message, not a 401 when publishing"
setRepos "" "releases"
if DEMOCOMPANY_MVN_REPOSITORY_USERNAME=check-user DEMOCOMPANY_MVN_REPOSITORY_PASSWORD=check-password load; then
  echo "::error::a release repo without url must fail"; cat "$log"; exit 1
fi
expect "ProjectDef.artifactoryUrl has no host" "the message without url"

printf '%s\n' "$original" >"$projectDef"
echo "== the registry of the gateway image: none without dockerRepository, else the one of ProjectDef"
load "show gateway/dockerRepository" || { echo "::error::the company build does not load"; cat "$log"; exit 1; }
expect "[info] None" "no registry"
printf '%s\n' "$original" | sed -e 's#val dockerRepository = ""#val dockerRepository = "registry.example.com"#' >"$projectDef"
load "show gateway/dockerRepository" || { echo "::error::the company build with a registry does not load"; cat "$log"; exit 1; }
expect "[info] Some(registry.example.com)" "the registry of ProjectDef"
printf '%s\n' "$original" >"$projectDef"

echo "The company build loads - with and without release repo and registry."
