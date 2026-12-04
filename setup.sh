#!/usr/bin/env bash

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" &>/dev/null && pwd)

DESTINATION=${1:-$PWD}

cp -r "$SCRIPT_DIR/claude" "$DESTINATION/.claude"
cp "$SCRIPT_DIR/CLAUDE.md" "$DESTINATION/"

read -r -n 1 -p "Add setup to .gitignore? ([y]/n)" add_gitignore
echo

if [[ ${add_gitignore:-y} == [yY] ]]; then
    grep -qxF "CLAUDE.local.md" "$DESTINATION/.gitignore" 2>/dev/null ||
        echo "CLAUDE.local.md" >>"$DESTINATION/.gitignore"
fi
