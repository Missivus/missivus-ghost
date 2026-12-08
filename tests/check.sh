#!/usr/bin/env bash
#
# Every check, in Docker, which is the only dependency. CI runs the same commands.
#
#     tests/check.sh static        lint, npm audit (high and above)
#     tests/check.sh unit <node>   build, tests and the installed command, on Node 22, 24 or 26
#     tests/check.sh gate          the negative gate against the official Ghost image
#
# MISSIVUS_TREE picks the commit (default HEAD); "worktree" includes uncommitted files.

set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/missivus-check.XXXXXX")"
trap 'rm -rf "$work"' EXIT

in_repo() {
  export_tree "$work/repo"
  docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -e npm_config_update_notifier=false \
    -v "$work/repo:/app" -w /app "$@"
}

case "${1:-}" in
  static)
    in_repo "$NODE_22" sh -ec 'node -v; npm ci --ignore-scripts --no-audit --no-fund; npm run build; npm run lint; npm audit --audit-level=high'
    ;;
  unit)
    image="NODE_${2:?usage: $0 unit <node>}"
    # The last part installs the packed tarballs as a user does: npm links the command, and a
    # command that only works as "node dist/cli.js" is a command that does not work.
    in_repo "${!image:?no pinned image for Node $2}" sh -ec '
      node -v; npm ci --ignore-scripts --no-audit --no-fund; npm run build; npm test
      npm pack --workspaces --ignore-scripts --pack-destination /tmp >/dev/null
      npm install --global --prefix /tmp/installed --no-audit --no-fund /tmp/missivus-*.tgz
      timeout 5 /tmp/installed/bin/missivus-ghost >/tmp/start.log 2>&1 || true
      cat /tmp/start.log; grep -q "listening on" /tmp/start.log; echo "installed command starts"'
    ;;
  gate)
    exec "$repo_root/tests/gate/run.sh"
    ;;
  *)
    sed -n '5,9p' "$0" >&2
    exit 2
    ;;
esac
