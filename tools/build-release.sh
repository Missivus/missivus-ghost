#!/usr/bin/env bash
#
# Builds dist/missivus-ghost-<version>.tgz and dist/missivus-graph-transport-<version>.tgz from the
# last commit, in Docker, and prints their paths. .github/workflows/release.yml runs it for every
# tag; it works the same on a laptop.
#
#     tools/build-release.sh 0.1.2
#
# It refuses if <version> is not the version inside both packages. One commit always gives the same
# bytes, so the SHA-256 of a dry run is the SHA-256 of the release. It publishes nothing to npm.

set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/../tests/lib.sh"
cd "$repo_root"
unset MISSIVUS_TREE # Always the last commit, never uncommitted files.

version="${1:?usage: $0 <version>}"
ghost="dist/missivus-ghost-$version.tgz"
transport="dist/missivus-graph-transport-$version.tgz"

work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/missivus-release.XXXXXX")"
trap 'rm -rf "$work"' EXIT
export_tree "$work/repo"

in_repo() { docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -e npm_config_update_notifier=false -v "$work/repo:/app" -w /app "$@"; }
# Only the install needs the network; nothing it downloads runs while there is one.
in_repo "$NODE_22" npm ci --ignore-scripts --no-audit --no-fund >&2
in_repo --network none "$NODE_22" sh -ec 'npm run build; mkdir -p dist; npm pack --workspaces --ignore-scripts --pack-destination dist' >&2

for package in "$ghost" "$transport"; do
  [ -f "$work/repo/$package" ] || { echo "This commit is not version $version: no $package" >&2; exit 1; }
  inside="$(tar -xzOf "$work/repo/$package" package/package.json | jq -r .version)"
  [ "$inside" = "$version" ] || { echo "$package says $inside, not $version" >&2; exit 1; }
done
needs="$(tar -xzOf "$work/repo/$ghost" package/package.json | jq -r '.dependencies["@missivus/graph-transport"]')"
[ "$needs" = "$version" ] || { echo "@missivus/ghost needs graph-transport $needs, not $version" >&2; exit 1; }

mkdir -p dist
cp "$work/repo/$ghost" "$work/repo/$transport" dist/
printf '%s\n' "$ghost" "$transport"
