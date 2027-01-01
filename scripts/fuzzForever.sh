#!/bin/sh
# Custom set fuzz nights (scripts/fuzzNight.ts) one after the other, until ~/.fos-fuzz/stop exists (checked between
# nights; delete it to allow a new start). Each night runs from a snapshot of the last commit of a branch (a git worktree,
# refreshed before each night): work in progress in this repository never changes a night under way, and a night plays
# only committed code. At the lowest CPU priority (nice 19), on FUZZ_JOBS workers: other work on the machine comes first.
# While a file ~/.fos-fuzz/pause… exists (pause, pause-tests…), no new batch of games starts (the games under way end).
#
#   sh scripts/fuzzForever.sh            FUZZ_BRANCH (custom), FUZZ_HOURS a night (3), FUZZ_JOBS (8), FUZZ_SNAPSHOT
#                                        (~/fos-snap/fuzz); output in ~/.fos-fuzz/forever.log, reports in ~/.fos-fuzz.
REPO="$(cd "$(dirname "$0")/.." && pwd)"
BRANCH="${FUZZ_BRANCH:-custom}"
HOURS="${FUZZ_HOURS:-3}"
JOBS="${FUZZ_JOBS:-8}"
SNAP="${FUZZ_SNAPSHOT:-$HOME/fos-snap/fuzz}"
DIR="$HOME/.fos-fuzz"
BUN="${BUN:-$HOME/.bun/bin/bun}"
LOG="$DIR/forever.log"
mkdir -p "$DIR" "$(dirname "$SNAP")"
# One at a time: a second start leaves.
exec 9>"$DIR/forever.lock"
flock -n 9 || { echo "[fuzz forever] already running" >> "$LOG"; exit 0; }
echo "[fuzz forever] $(date -Is) started: $BRANCH, $HOURS h a night, $JOBS workers, snapshot $SNAP" >> "$LOG"
while [ ! -e "$DIR/stop" ]; do
    if [ ! -d "$SNAP" ]; then
        git -C "$REPO" worktree add -q --detach "$SNAP" "$BRANCH" >> "$LOG" 2>&1 || { sleep 600; continue; }
        ln -s "$REPO/node_modules" "$SNAP/node_modules"
        mkdir -p "$SNAP/data" && ln -s "$(readlink -f "$REPO/data/cards")" "$SNAP/data/cards"
    fi
    git -C "$SNAP" checkout -q --detach "$BRANCH" >> "$LOG" 2>&1
    echo "[fuzz forever] $(date -Is) night on $(git -C "$SNAP" log --oneline -1)" >> "$LOG"
    (cd "$SNAP" && nice -n 19 "$BUN" scripts/fuzzNight.ts --hours "$HOURS" --jobs "$JOBS" >> "$LOG" 2>&1)
    sleep 5
done
echo "[fuzz forever] $(date -Is) stopped ($DIR/stop)" >> "$LOG"
