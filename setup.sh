#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" &>/dev/null && pwd)
ALL_TARGETS="claude,codex,antigravity,grok-build,copilot"

usage() {
    cat <<EOF
Usage: setup.sh [--target LIST] [destination]

Installs the shared agent setup into the project at destination. Without a
destination it installs globally, into your home directory, for every project.

  --target LIST   comma-separated harnesses (default: all)
                  claude       Claude Code       (CLAUDE.md, .claude/)
                  codex        Codex CLI         (.codex/hooks.json)
                  antigravity  Antigravity CLI   (.agents/hooks.json)
                  grok-build   Grok Build/Cursor (.cursor/hooks.json)
                  copilot      Copilot CLI       (.github/hooks/)

AGENTS.md, .agents/skills/ and .agents/agents/ are always installed; opencode
and most other harnesses read them without further setup. Each harness links
the subagents into its own agents folder (Cursor also reads .grok/agents/,
Antigravity reads .agents/agents/ in a project); Codex gets them as TOML.

Globally, AGENTS.md goes to ~/.agents/ and each harness links its own
instructions file to it. Global hooks step aside in projects that have their
own .agents/hooks/, so a hook never runs twice.
EOF
}

TARGETS=$ALL_TARGETS
DESTINATION=""
while [[ $# -gt 0 ]]; do
    case $1 in
    --target) TARGETS=${2:?--target needs a value}; shift 2 ;;
    --target=*) TARGETS=${1#*=}; shift ;;
    -h | --help) usage; exit 0 ;;
    *) DESTINATION=$1; shift ;;
    esac
done

GLOBAL=false
if [[ -z $DESTINATION ]]; then
    GLOBAL=true
    DESTINATION=$HOME
fi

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

link_file() {
    local source=$1 link=$2
    [[ -L $link && $(readlink "$link") == "$source" ]] && return
    if [[ -e $link || -L $link ]]; then
        if ! ask "Replace existing ${link#"$DESTINATION"/} with a link to $source? (y/[n])" n; then
            echo "Kept ${link#"$DESTINATION"/}"
            return
        fi
        rm -f "$link"
    fi
    mkdir -p "$(dirname "$link")"
    ln -s "$source" "$link"
}

link_agents() {
    local source_dir=$1 target_dir=$2 agent
    for agent in "$SCRIPT_DIR"/agents/agents/*.md; do
        link_file "$source_dir/${agent##*/}" "$target_dir/${agent##*/}"
    done
}

link_skills() {
    local source_dir=$1 target_dir=$2 skill name
    [[ -L $target_dir ]] && return
    if [[ ! -e $target_dir ]]; then
        mkdir -p "$(dirname "$target_dir")"
        ln -s "$source_dir" "$target_dir"
        return
    fi
    if [[ ! -d $target_dir ]]; then
        NOTES+=("Skipped ${target_dir#"$DESTINATION"/}: it is not a folder, so no skills are linked.")
        return 0
    fi
    [[ $source_dir == /* ]] || source_dir=../$source_dir
    for skill in "$DESTINATION"/.agents/skills/*/; do
        name=$(basename "$skill")
        if [[ -d $target_dir/$name && ! -L $target_dir/$name ]]; then
            NOTES+=("Kept your own ${target_dir#"$DESTINATION"/}/$name; the shared $name skill is not linked.")
            continue
        fi
        link_file "$source_dir/$name" "$target_dir/$name"
    done
}

install_codex_agents() {
    local target_dir=$1 agent toml
    for agent in "$SCRIPT_DIR"/agents/agents/*.md; do
        toml=$(mktemp)
        if node "$SCRIPT_DIR/lib/agent-toml.cjs" "$agent" >"$toml"; then
            install_file "$toml" "$target_dir/$(basename "$agent" .md).toml"
        else
            NOTES+=("Codex: skipped ${agent##*/}, it could not be converted.")
        fi
        rm -f "$toml"
    done
}

install_config() {
    node "$SCRIPT_DIR/lib/install-config.cjs" "$1" "$2" "$HOOKS_DIR" "${3:-}" ||
        NOTES+=("Skipped ${2#"$DESTINATION"/}: fix its JSON and run setup again.")
}

mkdir -p "$DESTINATION/.agents/skills"
cp -r "$SCRIPT_DIR/agents/." "$DESTINATION/.agents/"
NOTES=()

install_global() {
    local agents_md=$DESTINATION/.agents/AGENTS.md skills=$DESTINATION/.agents/skills
    local codex_home=${CODEX_HOME:-$DESTINATION/.codex}
    local grok_home=${GROK_HOME:-$DESTINATION/.grok}
    local copilot_home=${COPILOT_HOME:-$DESTINATION/.copilot}
    HOOKS_DIR=$DESTINATION/.agents/hooks
    install_file "$SCRIPT_DIR/AGENTS.md" "$agents_md"

    if has_target claude; then
        link_file "$agents_md" "$DESTINATION/.claude/CLAUDE.md"
        install_config "$SCRIPT_DIR/targets/claude/settings.json" "$DESTINATION/.claude/settings.json"
        link_skills "$skills" "$DESTINATION/.claude/skills"
        link_agents "$DESTINATION/.agents/agents" "$DESTINATION/.claude/agents"
    fi
    if has_target codex; then
        link_file "$agents_md" "$codex_home/AGENTS.md"
        install_config "$SCRIPT_DIR/targets/codex/hooks.json" "$codex_home/hooks.json"
        install_codex_agents "$codex_home/agents"
        NOTES+=("Codex: review the new hooks with /hooks before they run.")
    fi
    if has_target antigravity; then
        link_file "$agents_md" "$DESTINATION/.gemini/AGENTS.md"
        install_config "$SCRIPT_DIR/targets/antigravity/hooks.json" "$DESTINATION/.gemini/config/hooks.json"
        link_agents "$DESTINATION/.agents/agents" "$DESTINATION/.gemini/config/agents"
        link_skills "$skills" "$DESTINATION/.gemini/antigravity-cli/skills"
    fi
    # NOTE: Grok Build reads Claude Code's hook format natively, but only
    # Cursor's format from a project's .cursor/hooks.json.
    if has_target grok-build; then
        link_file "$agents_md" "$grok_home/AGENTS.md"
        install_config "$SCRIPT_DIR/targets/claude/settings.json" "$grok_home/hooks/agent-setup.json" hooks
        link_agents "$DESTINATION/.agents/agents" "$grok_home/agents"
        NOTES+=("grok-build: run 'grok inspect' to check the hooks are listed once.")
    fi
    if has_target copilot; then
        link_file "$agents_md" "$copilot_home/copilot-instructions.md"
        install_config "$SCRIPT_DIR/targets/copilot/hooks.json" "$copilot_home/hooks/agent-setup.json"
        link_agents "$DESTINATION/.agents/agents" "$copilot_home/agents"
    fi
}

if $GLOBAL; then
    install_global
    for note in "${NOTES[@]}"; do echo "- $note"; done
    exit 0
fi

install_file "$SCRIPT_DIR/AGENTS.md" "$DESTINATION/AGENTS.md"

if has_target claude; then
    install_file "$SCRIPT_DIR/CLAUDE.md" "$DESTINATION/CLAUDE.md"
    mkdir -p "$DESTINATION/.claude"
    cp "$SCRIPT_DIR/targets/claude/settings.json" "$DESTINATION/.claude/settings.json"
    link_skills ../.agents/skills "$DESTINATION/.claude/skills"
    link_agents ../../.agents/agents "$DESTINATION/.claude/agents"
    if [[ -d $DESTINATION/.claude/hooks ]]; then
        NOTES+=("Claude Code: hooks now live in .agents/hooks; .claude/hooks is no longer used.")
    fi
fi

if has_target codex; then
    install_file "$SCRIPT_DIR/targets/codex/hooks.json" "$DESTINATION/.codex/hooks.json"
    install_codex_agents "$DESTINATION/.codex/agents"
    NOTES+=("Codex: trust the project, then review the new hooks with /hooks before they run.")
fi

if has_target antigravity; then
    install_file "$SCRIPT_DIR/targets/antigravity/hooks.json" "$DESTINATION/.agents/hooks.json"
fi

has_target grok-build && link_agents ../../.agents/agents "$DESTINATION/.grok/agents"
has_target copilot && link_agents ../../.agents/agents "$DESTINATION/.github/agents"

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
