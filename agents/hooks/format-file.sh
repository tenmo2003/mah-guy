#!/usr/bin/env bash
# Post-edit hook: format only the edited files, and only with a formatter
# the project itself has configured.
# Usage: format-file.sh <harness> [event]
set -u

hooks_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
payload="$(cat)"
cwd="$(node "$hooks_dir/lib/hook-io.cjs" get "${1:-claude}" "${2:--}" cwd <<<"$payload")" || exit 0
root="$(node "$hooks_dir/lib/project-scope.cjs" "$hooks_dir" "$cwd")" || exit 0
files="$(node "$hooks_dir/lib/hook-io.cjs" get "${1:-claude}" "${2:--}" filePaths <<<"$payload")" || exit 0
cd "$root" || exit 0

has_tool_section() { [ -f pyproject.toml ] && grep -q "^\[tool\.$1" pyproject.toml; }
has_file() { compgen -G "$1" >/dev/null; }

format_file() {
  local file="$1"
  case "$file" in
    *.js|*.jsx|*.mjs|*.cjs|*.ts|*.tsx|*.json|*.css|*.scss|*.html|*.vue|*.svelte|*.md|*.yml|*.yaml)
      if [ -x node_modules/.bin/biome ] && has_file 'biome.json*'; then
        node_modules/.bin/biome format --write --no-errors-on-unmatched "$file"
      elif [ -x node_modules/.bin/prettier ] &&
        { has_file '.prettierrc*' || has_file 'prettier.config.*' ||
          { [ -f package.json ] && grep -q '"prettier"[[:space:]]*:[[:space:]]*[{"]' package.json; }; }; then
        node_modules/.bin/prettier --write --ignore-unknown "$file"
      fi
      ;;
    *.py)
      if command -v ruff >/dev/null && { has_file 'ruff.toml' || has_file '.ruff.toml' || has_tool_section ruff; }; then
        ruff format "$file"
      elif command -v black >/dev/null && has_tool_section black; then
        black -q "$file"
      fi
      ;;
    *.go)
      if [ -f go.mod ] && command -v gofmt >/dev/null; then gofmt -w "$file"; fi
      ;;
    *.rs)
      if [ -f Cargo.toml ] && command -v rustfmt >/dev/null; then rustfmt "$file"; fi
      ;;
  esac
}

while IFS= read -r file; do
  [ -n "$file" ] && [ -f "$file" ] || continue
  case "$file" in "$root"/*) ;; *) continue ;; esac
  format_file "$file" >/dev/null 2>&1
done <<<"$files"

exit 0
