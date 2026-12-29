#!/usr/bin/env bash
# DO NOT ADJUST. This file is replaced by `./helper.scala update`.
# Installs what a release needs and the image does not have: the docker client with buildx, coursier and a newer
# Scala CLI.
set -euo pipefail
DOCKER=29.2.1
BUILDX=0.39.1
SCALA_CLI=1.18.0 # the 1.11.0 of the image crashes with Scala 3.10.1 (NoClassDefFoundError in the compiler)
bin=/usr/local/bin
arch=$(uname -m) # x86_64, aarch64
get() { curl -fsSL --retry 3 "$@"; }

get "https://download.docker.com/linux/static/stable/${arch}/docker-${DOCKER}.tgz" | tar -xz -C "$bin" --strip-components 1 docker/docker
plugins=/usr/local/lib/docker/cli-plugins
mkdir -p "$plugins"
get -o "$plugins/docker-buildx" "https://github.com/docker/buildx/releases/download/v${BUILDX}/buildx-v${BUILDX}.linux-$([ "$arch" = x86_64 ] && echo amd64 || echo arm64)"
chmod +x "$plugins/docker-buildx"
case "$arch" in
  x86_64) get https://github.com/coursier/launchers/raw/master/cs-x86_64-pc-linux.gz | gzip -d > "$bin/cs" ;;
  *) get https://github.com/VirtusLab/coursier-m1/releases/latest/download/cs-aarch64-pc-linux.gz | gzip -d > "$bin/cs" ;;
esac
chmod +x "$bin/cs"
get "https://github.com/VirtusLab/scala-cli/releases/download/v${SCALA_CLI}/scala-cli-${arch}-pc-linux.gz" | gzip -d > "$bin/scala.new"
chmod +x "$bin/scala.new" && mv "$bin/scala.new" "$bin/scala" # it can be a link into the image
# sbt itself comes from Maven Central only, like in worker-test
mkdir -p ~/.sbt
printf '[repositories]\n  local\n  maven-central\n' > ~/.sbt/repositories
for tool in git java sbt scala cs docker; do command -v "$tool" > /dev/null || { echo "!!! $tool is missing !!!"; exit 1; }; done
docker buildx version
scala version --cli-version
