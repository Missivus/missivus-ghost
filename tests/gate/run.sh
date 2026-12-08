#!/usr/bin/env bash
#
# The negative gate. Sends every kind of Ghost email through a shim whose credentials cannot work,
# lets Microsoft's real login endpoint refuse them, and fails if anything of that refusal, or of the
# configuration, reaches a response, a page or Ghost's log, or if the secret reaches anything at all.
#
#     tests/gate/run.sh                          the last commit
#     MISSIVUS_TREE=v0.1.1 tests/gate/run.sh     another version of the shim, judged by this gate
#     GATE_OUT=/some/folder tests/gate/run.sh    keep the responses and logs
#
# It needs to reach login.microsoftonline.com. If it cannot, it fails; it never skips.

set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/../lib.sh"

GATE_DIR="$repo_root/tests/gate"
GATE_WORK="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/missivus-gate.XXXXXX")"
GATE_OUT="${GATE_OUT:-$GATE_WORK/out}"
GATE_PROJECT="missivus-gate-$$"
mkdir -p "$GATE_OUT"

hex() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }
guid() { local h; h="$(hex 16)"; echo "${h:0:8}-${h:8:4}-4${h:13:3}-a${h:17:3}-${h:20:12}"; }
GATE_TENANT_ID="$(guid)"
GATE_CLIENT_ID="$(guid)"
GATE_SECRET="MSSVS-CANARY-$(hex 12)"
GATE_SENDER="gate-sender-$(hex 4)@example.com"
export GATE_DIR GATE_WORK GATE_OUT GATE_PROJECT GATE_TENANT_ID GATE_CLIENT_ID GATE_SECRET GATE_SENDER

compose() { docker compose -f "$GATE_DIR/compose.yaml" "$@"; }
cleanup() {
  compose --profile runner down --volumes --timeout 2 >/dev/null 2>&1 || true
  rm -rf "$GATE_WORK" 2>/dev/null || true
}
trap cleanup EXIT

echo "Shim: ${MISSIVUS_TREE:-HEAD} ($(git -C "$repo_root" describe --always --tags "$(test "${MISSIVUS_TREE:-HEAD}" = worktree && echo HEAD || echo "${MISSIVUS_TREE:-HEAD}")")) · Ghost: ${GHOST%@*}"
export_tree "$GATE_WORK/repo"
docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$GATE_WORK/repo:/app" -w /app "$NODE_SLIM" \
  sh -ec 'npm ci --ignore-scripts --no-audit --no-fund >/dev/null; npm run build >/dev/null'

compose up --detach --quiet-pull 2>"$GATE_OUT/compose.log" || { cat "$GATE_OUT/compose.log"; exit 1; }
drive=0
compose run --rm runner drive || drive=$?
# Bounded: before 0.1.2 the flag did not exist, and an unknown flag starts a second daemon.
set +e
compose exec -T shim timeout 60 node packages/ghost/dist/cli.js --test-email admin@example.com >"$GATE_OUT/test-email.txt" 2>&1
echo $? >"$GATE_OUT/test-email.exit"
set -e
compose logs --no-color --no-log-prefix shim >"$GATE_OUT/shim.log" 2>&1
compose logs --no-color --no-log-prefix ghost ghost-codes >"$GATE_OUT/ghost.log" 2>&1
if [ "$drive" != 0 ]; then
  echo "GATE FAILED: the emails could not all be triggered. Last lines of the logs:"
  tail -n 8 "$GATE_OUT/shim.log" "$GATE_OUT/ghost.log" | cut -c1-600
  exit 1
fi
compose run --rm runner assert
