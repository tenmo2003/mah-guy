#!/usr/bin/env bash
# Stop hook: run the project's tests when uncommitted code changed since the
# last passing run. A failure sends the agent back once.
# Override detection by putting a command in .agents/test-command.
# Usage: run-tests.sh <harness> [event]
set -u

harness="${1:-claude}"
hooks_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
{ read -r active; read -r session; read -r cwd; } < <(node "$hooks_dir/lib/hook-io.cjs" get "$harness" "${2:--}" stopActive sessionId cwd) || exit 0
[ "$active" = "true" ] && exit 0
session="${session:-default}"

root="$(node "$hooks_dir/lib/project-scope.cjs" "$hooks_dir" "$cwd")" || exit 0
cd "$root" || exit 0
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 0

changed="$(git status --porcelain -uall | cut -c4- |
  grep -Ev '(\.(md|mdx|txt|rst)$|^\.(agents|claude|codex|cursor)/|^\.github/hooks/)')"
[ -n "$changed" ] || exit 0

test_command() {
  if [ -s .agents/test-command ]; then
    head -n 1 .agents/test-command
  elif [ -s .claude/test-command ]; then
    head -n 1 .claude/test-command
  elif [ -f package.json ] && python3 -c '
import json, sys
t = json.load(open("package.json")).get("scripts", {}).get("test", "")
sys.exit(0 if t and "no test specified" not in t else 1)
'; then
    if [ -f pnpm-lock.yaml ]; then echo "pnpm test"
    elif [ -f yarn.lock ]; then echo "yarn test"
    elif [ -f bun.lockb ] || [ -f bun.lock ]; then echo "bun run test"
    else echo "npm test"; fi
  elif [ -f Makefile ] && grep -q '^test:' Makefile; then echo "make test"
  elif [ -f Cargo.toml ]; then echo "cargo test"
  elif [ -f go.mod ]; then echo "go test ./..."
  elif [ -d tests ] || [ -f pytest.ini ] || grep -qs '^\[tool\.pytest' pyproject.toml; then
    command -v pytest >/dev/null && echo "pytest -q"
  fi
}

cmd="$(test_command)"
[ -n "$cmd" ] || exit 0

state_dir="${TMPDIR:-/tmp}/agent-test-hook"
mkdir -p "$state_dir"
stamp="$state_dir/$session-$(pwd | sha256sum | cut -c1-16)"
fingerprint="$( { git status --porcelain -uall; git diff HEAD 2>/dev/null; git ls-files -o --exclude-standard -z | xargs -0 -r sha256sum; } | sha256sum)"
[ "$(cat "$stamp" 2>/dev/null)" = "$fingerprint" ] && exit 0

if output="$(bash -c "$cmd" 2>&1)"; then
  echo "$fingerprint" >"$stamp"
  exit 0
fi

{
  echo "Tests failed (\`$cmd\`). Fix the code or report the failure to the user."
  tail -n 60 <<<"$output"
} | node "$hooks_dir/lib/hook-io.cjs" continue "$harness"
exit 0
