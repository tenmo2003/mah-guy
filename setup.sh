#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" &>/dev/null && pwd)
ALL_TARGETS="claude,codex,antigravity,grok-build,copilot"

usage() {
    cat <<EOF
Usage: setup.sh [--target LIST] [destination]

Installs the shared agent setup into destination (default: \$PWD).

  --target LIST   comma-separated harnesses (default: all)
                  claude       Claude Code       (CLAUDE.md, .claude/)
                  codex        Codex CLI         (.codex/hooks.json)
                  antigravity  Antigravity CLI   (.agents/hooks.json)
                  grok-build   Grok Build/Cursor (.cursor/hooks.json)
                  copilot      Copilot CLI       (.github/hooks/)

AGENTS.md and .agents/skills/ are always installed; opencode and most other
harnesses read them without further setup.
EOF
}

TARGETS=$ALL_TARGETS
DESTINATION=$PWD
while [[ $# -gt 0 ]]; do
    case $1 in
    --target) TARGETS=${2:?--target needs a value}; shift 2 ;;
    --target=*) TARGETS=${1#*=}; shift ;;
    -h | --help) usage; exit 0 ;;
    *) DESTINATION=$1; shift ;;
    esac
done

has_target() { [[ ",$TARGETS," == *",$1,"* ]]; }

for target in ${TARGETS//,/ }; do
    if [[ ",$ALL_TARGETS," != *",$target,"* ]]; then
        echo "Unknown target: $target" >&2
        usage >&2
        exit 1
    fi
done

ask() {
    local prompt=$1 default=$2 answer=""
    if [[ -t 0 ]]; then
        read -r -n 1 -p "$prompt" answer || true
        echo
    fi
    [[ ${answer:-$default} == [yY] ]]
}

install_file() {
    local source=$1 target=$2
    mkdir -p "$(dirname "$target")"
    if [[ -f $target ]] && ! cmp -s "$source" "$target" &&
        ! ask "Overwrite existing ${target#"$DESTINATION"/}? (y/[n])" n; then
        echo "Kept ${target#"$DESTINATION"/}"
        return
    fi
    cp "$source" "$target"
}

mkdir -p "$DESTINATION/.agents/skills"
cp -r "$SCRIPT_DIR/agents/." "$DESTINATION/.agents/"
install_file "$SCRIPT_DIR/AGENTS.md" "$DESTINATION/AGENTS.md"
NOTES=()

if has_target claude; then
    install_file "$SCRIPT_DIR/CLAUDE.md" "$DESTINATION/CLAUDE.md"
    mkdir -p "$DESTINATION/.claude"
    cp "$SCRIPT_DIR/targets/claude/settings.json" "$DESTINATION/.claude/settings.json"
    [[ -e $DESTINATION/.claude/skills ]] || ln -s ../.agents/skills "$DESTINATION/.claude/skills"
    if [[ -d $DESTINATION/.claude/hooks ]]; then
        NOTES+=("Claude Code: hooks now live in .agents/hooks; .claude/hooks is no longer used.")
    fi
fi

if has_target codex; then
    install_file "$SCRIPT_DIR/targets/codex/hooks.json" "$DESTINATION/.codex/hooks.json"
    NOTES+=("Codex: trust the project, then review the new hooks with /hooks before they run.")
fi

if has_target antigravity; then
    install_file "$SCRIPT_DIR/targets/antigravity/hooks.json" "$DESTINATION/.agents/hooks.json"
fi

# NOTE: Grok Build and Copilot CLI also run hooks from .claude/settings.json,
# so installing their own files next to Claude's would run every hook twice.
for target in grok-build copilot; do
    has_target "$target" || continue
    if has_target claude; then
        NOTES+=("$target: uses the Claude Code hooks in .claude/settings.json.")
        continue
    fi
    case $target in
    grok-build) install_file "$SCRIPT_DIR/targets/grok-build/hooks.json" "$DESTINATION/.cursor/hooks.json" ;;
    copilot) install_file "$SCRIPT_DIR/targets/copilot/hooks.json" "$DESTINATION/.github/hooks/agent-setup.json" ;;
    esac
done

if ask "Add AGENTS.local.md to .gitignore? ([y]/n)" y; then
    grep -qxF "AGENTS.local.md" "$DESTINATION/.gitignore" 2>/dev/null ||
        echo "AGENTS.local.md" >>"$DESTINATION/.gitignore"
fi

for note in "${NOTES[@]}"; do echo "- $note"; done
