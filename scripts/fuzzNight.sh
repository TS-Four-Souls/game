#!/bin/sh
# A night of custom set fuzzing (scripts/fuzzNight.ts), for a scheduler: runs from the game folder with bun, appends
# its output to ~/.fos-fuzz/fuzz-night.log. Arguments are passed on (--hours, --games, --jobs, …).
cd "$(dirname "$0")/.." || exit 1
mkdir -p "$HOME/.fos-fuzz"
BUN="${BUN:-$HOME/.bun/bin/bun}"
"$BUN" scripts/fuzzNight.ts "$@" >> "$HOME/.fos-fuzz/fuzz-night.log" 2>&1
