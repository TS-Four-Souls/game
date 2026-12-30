/**
 * A night of custom set fuzzing (CUSTOM_CARDS_PLAN.md §9), with nobody watching: plays new random sets in parallel
 * (src/tests/fuzzNight.worker.test.ts), groups the problems by what they are about (fuzzSignature.ts), leaves out the
 * known false positives (fuzzKnown.json), shrinks each new one to the fewest cards that still show it, and writes a short
 * report: one entry per new bug, with its cards and the command that replays it.
 *
 *   bun scripts/fuzzNight.ts [--games 4800] [--jobs 8] [--dir ~/.fos-fuzz] [--from <seed>] [--shrink 6] [--slow 30000]
 *
 * The directory keeps the next seed and the signatures already reported (state.json), each night's results and report
 * (night-<date>/), and the latest report (latest.md). Each night plays new sets, after the last night's.
 */
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { problemSignature } from "../src/tests/fuzzSignature";

const GAME_ROOT = path.resolve(import.meta.dir, "..");
const WORKER = "src/tests/fuzzNight.worker.test.ts";
const FIRST_SEED = 100_001; // after the sets of the batches played by hand (up to 39200)

function option(name: string, fallback: string): string {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1]! : fallback;
}
const GAMES = Number(option("games", "4800"));
const JOBS = Number(option("jobs", "8"));
const DIR = option("dir", path.join(os.homedir(), ".fos-fuzz"));
const SHRINKS = Number(option("shrink", "6"));
const SLOW_MS = Number(option("slow", "30000"));
/** A worker that writes no game for this long is stuck in a game: stopped, and that game reported. */
const STUCK_MS = 240_000;
const SHRINK_MS = 45 * 60_000;

interface GameLine { seed: number; problems: string[]; steps: number; ms: number }
interface Shrunk { seed: number; signature: string; reproduced: boolean; without: string[]; variant: number; cards: { id: string; type: string; subtype?: string; abilities: string[] }[] }
interface Seen { firstSeen: string; lastSeen: string; games: number; seeds: number[]; example: string; shrunk?: Shrunk }
interface State { nextSeed: number; signatures: Record<string, Seen> }
interface Known { pattern: string; why: string }

const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
const night = path.join(DIR, `night-${stamp}`);
fs.mkdirSync(night, { recursive: true });
const statePath = path.join(DIR, "state.json");
const state: State = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, "utf8")) : { nextSeed: FIRST_SEED, signatures: {} };
const from = Number(option("from", String(state.nextSeed)));
const known: (Known & { regex: RegExp })[] = (JSON.parse(fs.readFileSync(path.join(import.meta.dir, "fuzzKnown.json"), "utf8")) as Known[])
    .map(k => ({ ...k, regex: new RegExp(k.pattern) }));

/** Runs the worker; stops it when `stuck` says so (checked every 5 s) or after `timeout`. */
function runWorker(env: Record<string, string>, log: string, timeout: number, stuck: () => boolean = () => false): Promise<void> {
    return new Promise(resolve => {
        const fd = fs.openSync(log, "a");
        const child = spawn(process.execPath, ["test", WORKER], { cwd: GAME_ROOT, env: { ...process.env, ...env }, stdio: ["ignore", fd, fd] });
        const started = Date.now();
        const timer = setInterval(() => { if (stuck() || Date.now() - started > timeout) child.kill("SIGKILL"); }, 5000);
        child.on("exit", () => { clearInterval(timer); fs.closeSync(fd); resolve(); });
    });
}

const readLines = (file: string): GameLine[] =>
    fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l) as GameLine) : [];

/** Plays these seeds in one worker, again after the game it was stuck in (reported as such) until all are played. */
async function playChunk(seeds: number[], index: number): Promise<GameLine[]> {
    const lines: GameLine[] = [];
    let left = seeds;
    for (let run = 0; left.length > 0; run++) {
        const out = path.join(night, `play-${index}-${run}.jsonl`);
        let size = 0, changed = Date.now(), stuck = false;
        await runWorker({ FUZZ_WORKER: "play", FUZZ_SEEDS: left.join(","), FUZZ_OUT: out }, path.join(night, `play-${index}.log`), Number.MAX_SAFE_INTEGER, () => {
            const now = fs.existsSync(out) ? fs.statSync(out).size : 0;
            if (now !== size) { size = now; changed = Date.now(); }
            return (stuck = Date.now() - changed > STUCK_MS);
        });
        const done = readLines(out);
        lines.push(...done);
        const next = left[done.length];
        if (next === undefined) break;
        if (done.length === 0 && !stuck) { // the worker itself fails (it doesn't compile…): not each game's problem
            lines.push({ seed: next, problems: [`WORKER FAILED before playing: see ${path.join(night, `play-${index}.log`)}`], steps: 0, ms: 0 });
            break;
        }
        lines.push({ seed: next, problems: [`NO RESULT: the game didn't end (stuck over ${STUCK_MS / 1000} s, or the worker crashed)`], steps: 0, ms: STUCK_MS });
        left = left.slice(done.length + 1);
    }
    return lines;
}

const started = Date.now();
const seeds = Array.from({ length: GAMES }, (_, i) => from + i);
const per = Math.ceil(GAMES / JOBS);
const chunks = Array.from({ length: JOBS }, (_, i) => seeds.slice(i * per, (i + 1) * per)).filter(c => c.length > 0);
console.log(`[fuzz night] sets ${from}–${from + GAMES - 1}, ${chunks.length} workers, results in ${night}`);
const games = (await Promise.all(chunks.map((c, i) => playChunk(c, i)))).flat();

// The problems by signature, the known false positives apart.
const groups = new Map<string, { seeds: number[]; example: string }>();
const skipped = new Map<string, number>();
let failedGames = 0;
for (const g of games) {
    const problems = [...g.problems];
    if (g.ms > SLOW_MS && !problems.some(p => p.startsWith("NO RESULT"))) problems.push(`SLOW GAME: over ${SLOW_MS / 1000} s`);
    let real = false;
    for (const problem of new Set(problems)) {
        const signature = problemSignature(problem);
        const k = known.find(k => k.regex.test(signature));
        if (k) { skipped.set(k.pattern, (skipped.get(k.pattern) ?? 0) + 1); continue; }
        real = true;
        const group = groups.get(signature) ?? { seeds: [], example: problem };
        if (!group.seeds.includes(g.seed)) group.seeds.push(g.seed);
        groups.set(signature, group);
    }
    if (real) failedGames++;
}

// Each new signature shrunk on its smallest game, a few at a time (not a stuck or slow game: shrinking replays it).
const fresh = [...groups.keys()].filter(s => state.signatures[s] === undefined);
const shrinkable = fresh.filter(s => !s.startsWith("NO RESULT") && !s.startsWith("SLOW GAME")).slice(0, SHRINKS);
const shrunk = new Map<string, Shrunk>();
for (let i = 0; i < shrinkable.length; i += JOBS)
    await Promise.all(shrinkable.slice(i, i + JOBS).map(async (signature, j) => {
        const out = path.join(night, `shrink-${i + j}.json`);
        await runWorker({ FUZZ_WORKER: "shrink", FUZZ_SEEDS: String(Math.min(...groups.get(signature)!.seeds)), FUZZ_SIGNATURE: signature, FUZZ_OUT: out },
            path.join(night, `shrink-${i + j}.log`), SHRINK_MS);
        if (fs.existsSync(out)) shrunk.set(signature, JSON.parse(fs.readFileSync(out, "utf8")) as Shrunk);
    }));

// The report.
const today = new Date().toISOString().slice(0, 10);
const replay = (seed: number, without: readonly string[] = [], variant = 0) =>
    `FUZZ_WORKER=play FUZZ_SEEDS=${seed}${without.length ? ` FUZZ_WITHOUT=${without.join(",")}` : ""}${variant ? ` FUZZ_VARIANT=${variant}` : ""} FUZZ_PRINT=1 bun test ${WORKER}`;
const seedList = (s: number[]) => [...s].sort((a, b) => a - b).slice(0, 8).join(", ") + (s.length > 8 ? ", …" : "");
const minutes = Math.round((Date.now() - started) / 60_000);
const lines: string[] = [
    `# Fuzz night ${today}`,
    "",
    `Sets ${from}–${from + GAMES - 1}: ${games.length} games in ${minutes} min, ${failedGames} with a problem (${(100 * failedGames / Math.max(games.length, 1)).toFixed(3)}%).`,
    `${fresh.length} new, ${groups.size - fresh.length} seen before, ${[...skipped.values()].reduce((a, b) => a + b, 0)} known false positives skipped.`,
    "",
];
if (fresh.length > 0) lines.push("## New", "");
fresh.forEach((signature, n) => {
    const group = groups.get(signature)!;
    const s = shrunk.get(signature);
    lines.push(`### ${n + 1}. ${signature}`, "", `- ${group.seeds.length} game(s): ${seedList(group.seeds)}`, `- Example: ${group.example.slice(0, 700)}`);
    if (s?.reproduced) {
        lines.push(`- Fewest cards (${s.cards.length} of the set, the character and its eternal card always in): replay with \`${replay(s.seed, s.without, s.variant)}\``);
        for (const c of s.cards) lines.push(`  - ${c.id} ${c.type}${c.subtype ? ` ${c.subtype}` : ""}: ${JSON.stringify(c.abilities)}`);
    } else lines.push(`- ${s ? "Not shown again on a replay" : "Not shrunk"}: replay with \`${replay(Math.min(...group.seeds))}\``);
    lines.push("");
});
const again = [...groups.keys()].filter(s => !fresh.includes(s));
if (again.length > 0) {
    lines.push("## Seen before", "");
    for (const s of again) lines.push(`- ${s}: ${groups.get(s)!.seeds.length} game(s) (${seedList(groups.get(s)!.seeds)}), first seen ${state.signatures[s]!.firstSeen}`);
    lines.push("");
}
if (skipped.size > 0) {
    lines.push("## Known false positives skipped", "");
    for (const [pattern, count] of skipped) lines.push(`- \`${pattern}\`: ${count}`);
    lines.push("");
}
const report = lines.join("\n");
fs.writeFileSync(path.join(night, "report.md"), report);
fs.writeFileSync(path.join(DIR, "latest.md"), report);

// What is reported once isn't reported as new again.
for (const [signature, group] of groups) {
    const seen = state.signatures[signature];
    if (seen) Object.assign(seen, { lastSeen: today, games: seen.games + group.seeds.length, seeds: [...seen.seeds, ...group.seeds].slice(0, 20) });
    else state.signatures[signature] = { firstSeen: today, lastSeen: today, games: group.seeds.length, seeds: group.seeds.slice(0, 20), example: group.example.slice(0, 700), shrunk: shrunk.get(signature) };
}
if (option("from", "") === "") state.nextSeed = from + GAMES;
fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
console.log(`[fuzz night] ${games.length} games, ${failedGames} with a problem, ${fresh.length} new: ${path.join(DIR, "latest.md")}`);
