#!/usr/bin/env bash
# Loads the generated sbt builds with sbt - of a company project (CompanySbtGenerator) and of one
# of its projects (SbtGenerator, SbtSettingsGenerator: what ./helper.scala update writes). Their
# project/*.scala are only strings in the generators, so this is the place their code (and its $$
# escaping) is compiled and run.
#
#   sbt "helper/Test/runMain orchescala.helper.dev.company.CompanyCheckGenerator --sbt target/company-build-check C7 C8 Op"
#   sbt "helper/Test/runMain orchescala.helper.dev.update.ProjectBuildCheckGenerator target/project-build-check"
#   .github/company-build-check.sh target/company-build-check/democompany-orchescala target/project-build-check/democompany-customer
set -euo pipefail
dir="$1"
projectDir="$2"
projectDef="$dir/project/ProjectDef.scala"
original="$(cat "$projectDef")"
log="$(mktemp)"
# ProjectDef.scala back as it was generated - also when a case fails (exit 1)
trap 'printf "%s\n" "$original" >"$projectDef"; rm -f "$log"' EXIT

load() { (cd "$dir" && sbt --server "${1:-show domain/publishTo; show domain/credentials}" </dev/null >"$log" 2>&1); }
# without the colours of sbt: on CI its lines are `ESC[0m[ESC[0minfoESC[0m] ...`, so `[info] None`
# would not be found
expect() {
  perl -pe 's/\e\[[0-9;]*[A-Za-z]//g' "$log" | grep -qF -- "$1" ||
    { echo "::error::$2 - expected: $1"; cat "$log"; exit 1; }
}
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

echo "== the base image of the gateway image: the one of orchescala with its entrypoint, else the one of ProjectDef"
load "show gateway/dockerBaseImage; show gateway/dockerEntrypoint; show gateway/dockerEnvVars" ||
  { echo "::error::the company build does not load"; cat "$log"; exit 1; }
expect "[info] ghcr.io/pme123/orchescala-base-image:" "the base image of orchescala"
expect "/opt/sbin/entrypoint.sh" "the entrypoint of the base image"
expect "WORKER_APP_PORT" "the port of the health check"
printf '%s\n' "$original" | sed -e 's#val dockerBaseImage = ""#val dockerBaseImage = "registry.example.com/jre:21"#' >"$projectDef"
load "show gateway/dockerBaseImage; show gateway/dockerEntrypoint; show gateway/dockerEnvVars" ||
  { echo "::error::the company build with a base image does not load"; cat "$log"; exit 1; }
expect "[info] registry.example.com/jre:21" "the base image of ProjectDef"
if grep -qE "entrypoint.sh|WORKER_APP_PORT" "$log"; then
  echo "::error::settings of the orchescala image for another base image"; cat "$log"; exit 1
fi
printf '%s\n' "$original" >"$projectDef"

echo "== the build of a project: the repos, registry and base image of the company (ProjectBuildCheckGenerator)"
(cd "$projectDir" && DEMOCOMPANY_MVN_REPOSITORY_USERNAME=check-user DEMOCOMPANY_MVN_REPOSITORY_PASSWORD=check-password \
  sbt --server "show worker/resolvers; show worker/credentials; show worker/publishTo; show worker/dockerRepository; show worker/dockerBaseImage" \
  </dev/null >"$log" 2>&1) || { echo "::error::the build of the project does not load"; cat "$log"; exit 1; }
expect "Artifactory Realm: https://repo_host.example.com:8443/artifactory/releases" "the release repo of the project"
expect "Artifactory Realm 2: https://repo_host.example.com:8443/artifactory/dependencies" "the dependency repo of the project"
expect 'DirectCredentials("Artifactory Realm", "repo_host.example.com", "check-user"' "the credentials of the project"
expect "[info] Some(Artifactory Realm: https://repo_host.example.com:8443/artifactory/releases)" "publishTo of the project"
expect "[info] Some(registry.example.com)" "the registry of the project"
expect "[info] registry.example.com/jre:21" "the base image of the project"

echo "The company build and the build of a project load - with the values of the company."
