#!/usr/bin/env bash
# DO NOT ADJUST. This file is replaced by `./helper.scala update`.
# Installs what a release needs and the image does not have: the docker client with buildx, coursier and a newer
# Scala CLI. Fixed versions with their checksums: the job can push to the project and to the registry.
set -euo pipefail
DOCKER=29.2.1
BUILDX=0.39.1
COURSIER=2.1.27
SCALA_CLI=1.18.0 # the 1.11.0 of the image crashes with Scala 3.10.1 (NoClassDefFoundError in the compiler)
bin=/usr/local/bin
arch=$(uname -m)
case "$arch" in
  x86_64)
    buildx_arch=amd64
    DOCKER_SHA=995b1d0b51e96d551a3b49c552c0170bc6ce9f8b9e0866b8c15bbc67d1cf93a3
    BUILDX_SHA=903090816da68f8bc1a2ff5346dd163a5adacfce4548d003c75df42cd47a9bf4
    COURSIER_SHA=9bf62b300a043260f39bc738ddb90dd02a1d2cc998931251614e1749d3231e07
    SCALA_CLI_SHA=eb41442f870bcae75aa5d6622ac96a173dae14fed59f71c97125eb21536bb060 ;;
  aarch64)
    buildx_arch=arm64
    DOCKER_SHA=236c5064473295320d4bf732fbbfc5b11b6b2dc446e8bc7ebb9222015fb36857
    BUILDX_SHA=05c88e0f9152825e609a1cdb391faf14d5f94d23d071eaecb87bae69d98da8b8
    COURSIER_SHA=dc85935416e54047233a9ffa449636b02673c5d8bbb6468e949f2f4350f80df1
    SCALA_CLI_SHA=a9e5d10b4bb623839d1697518102d5b6a81d8f9ed8031b10b97f87f35a63ae68 ;;
  *) echo "!!! No tools for $arch !!!" >&2; exit 1 ;;
esac
tmp=$(mktemp -d)
get() { # <name> <checksum> <url>
  curl -fsSL --retry 3 -o "$tmp/$1" "$3"
  echo "$2  $tmp/$1" | sha256sum --check --quiet - || { echo "!!! The checksum of $3 is wrong !!!" >&2; exit 1; }
}
# removes the old one first: it can be a link into the image
install_gz() { gzip -d < "$tmp/$1" > "$tmp/$1.bin"; rm -f "$bin/$1"; install -m 755 "$tmp/$1.bin" "$bin/$1"; }

get docker "$DOCKER_SHA" "https://download.docker.com/linux/static/stable/${arch}/docker-${DOCKER}.tgz"
get buildx "$BUILDX_SHA" "https://github.com/docker/buildx/releases/download/v${BUILDX}/buildx-v${BUILDX}.linux-${buildx_arch}"
get cs "$COURSIER_SHA" "https://github.com/coursier/coursier/releases/download/v${COURSIER}/cs-${arch}-pc-linux.gz"
get scala "$SCALA_CLI_SHA" "https://github.com/VirtusLab/scala-cli/releases/download/v${SCALA_CLI}/scala-cli-${arch}-pc-linux.gz"
tar -xzf "$tmp/docker" -C "$bin" --strip-components 1 docker/docker
mkdir -p /usr/local/lib/docker/cli-plugins
install -m 755 "$tmp/buildx" /usr/local/lib/docker/cli-plugins/docker-buildx
install_gz cs
install_gz scala
# without the compile server (Bloop) of Scala CLI: on a busy runner it does not start within its 30 seconds.
# Here for all calls, also the ones of `#!/usr/bin/env -S scala shebang`
mv "$bin/scala" "$bin/scala-without-options"
cat > "$bin/scala" <<'SCRIPT'
#!/usr/bin/env bash
case "${1:-}" in
  run | shebang) command=$1; shift; exec "$0-without-options" "$command" --server=false "$@" ;;
  *) exec "$0-without-options" "$@" ;;
esac
SCRIPT
chmod 755 "$bin/scala"
rm -rf "$tmp"
# sbt does not know COURSIER_REPOSITORIES: the same repos in the same order for sbt itself, and with
# sbt.override.build.repos (SBT_OPTS of the job) for the builds. Their credentials come from the build (`credentials`).
sbt_repositories() {
  local repo n=0
  echo "[repositories]"
  while read -r repo; do
    case "$repo" in
      ivy2Local) echo "  local" ;;
      central) echo "  maven-central" ;;
      https://*) n=$((n + 1)); echo "  repo-$n: $repo" ;;
      *) echo "!!! COURSIER_REPOSITORIES: $repo is not supported for sbt !!!" >&2; return 1 ;;
    esac
  done < <(tr '|' '\n' <<< "${COURSIER_REPOSITORIES:-ivy2Local|central}")
}
mkdir -p ~/.sbt
sbt_repositories > ~/.sbt/repositories
for tool in git java sbt scala cs docker; do command -v "$tool" > /dev/null || { echo "!!! $tool is missing !!!"; exit 1; }; done
docker buildx version
scala version --cli-version
