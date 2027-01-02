/**
 * A night of custom set fuzzing (CUSTOM_CARDS_PLAN.md §9), with nobody watching: plays new random sets in parallel
 * (src/tests/fuzzNight.worker.test.ts), groups the problems by what they are about (fuzzSignature.ts), leaves out the
 * known false positives (fuzzKnown.json), shrinks each new one to the fewest cards that still show it, and writes a short
 * report: one entry per new bug, with its cards and the command that replays it.
 *
 *   bun scripts/fuzzNight.ts [--hours 15 | --games <n>] [--jobs <cores>] [--dir ~/.fos-fuzz] [--from <seed>] [--shrink 6] [--slow 30000] [--corpus-games 12]
 *
 * --hours: plays until then (the last 45 minutes kept for shrinking when the run is 2 hours or more), the games under
 * way finished; --games: plays this many instead. --jobs defaults to 16 (on a 24 core Core Ultra 9 275HX, 480 games take 199 s on 8
 * workers, 158 s on 12, 143 s on 16 and no less on 20 or 24), fewer with fewer cores or under 600 MB each.
 *
 * The directory keeps the next seed and the signatures already reported (state.json), each night's results and report
 * (night-<date>/), and the latest report (latest.md). Each night plays new sets, after the last night's.
 *
 * The corpus (src/tests/fuzzCorpus.ts): a night starts with --corpus-games games of each entry (focus games: the entry's
 * cards in play from the start), the committed ones (src/tests/fuzzCorpus/, bugs fixed: a problem there is a regression)
 * and the open ones (<dir>/corpus/: each game with a new problem, or with one seen before, adds its set there). An open
 * entry whose games all passed is reported: once its fix is committed, move it to src/tests/fuzzCorpus/.
 *
 * While a file <dir>/pause… exists (pause, pause-tests…), no worker starts another batch (the games under way end): scripts/fuzzForever.sh runs nights
 * one after the other, and a test run can pause them.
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
const GAMES = option("games", "") === "" ? undefined : Number(option("games", ""));
const HOURS = Number(option("hours", "15"));
const JOBS = Number(option("jobs", String(Math.max(1, Math.min(16, os.cpus().length, Math.floor(os.totalmem() / 600e6))))));
/**
 * Games a worker plays before it is started again: few enough to end soon after the time is up, and to keep its memory low
 * (60 games: under a minute, 400 MB at most); enough that starting it (reading the cards) is a small part of its time.
 */
const BATCH = 60;
const DIR = option("dir", path.join(os.homedir(), ".fos-fuzz"));
const SHRINKS = Number(option("shrink", "6"));
const SLOW_MS = Number(option("slow", "30000"));
/** A worker that writes no game for this long is stuck in a game: stopped, and that game reported. */
const STUCK_MS = 240_000;
const SHRINK_MS = 45 * 60_000;
const CORPUS_GAMES = Number(option("corpus-games", "12"));

interface GameLine { seed: number; problems: string[]; steps: number; ms: number; manifest?: unknown; without?: string[]; sameAbilityUses?: number }
interface CorpusLine { corpus: string; seed: number; variant: number; problems: string[]; steps: number; ms: number }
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
const isKnown = (signature: string) => known.some(k => k.regex.test(signature));
/** Paused while a file "pause…" is in the directory (e.g. "pause" by hand, "pause-tests" by a test run). */
const isPaused = () => fs.readdirSync(DIR).some(f => f.startsWith("pause"));
const paused = async () => { while (isPaused()) await new Promise(resolve => setTimeout(resolve, 10_000)); };

// The corpus: committed entries (fixed bugs), open ones (found by the nights).
const COMMITTED = path.join(GAME_ROOT, "src/tests/fuzzCorpus");
const OPEN = path.join(DIR, "corpus");
fs.mkdirSync(OPEN, { recursive: true });
const corpusNames = (dir: string) => fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith(".json")).map(f => f.slice(0, -5)).sort() : [];
const committedNames = new Set(corpusNames(COMMITTED));
const openNames = corpusNames(OPEN).filter(n => !committedNames.has(n));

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
let runs = 0;
async function playChunk(seeds: number[], index: number): Promise<GameLine[]> {
    const lines: GameLine[] = [];
    let left = seeds;
    while (left.length > 0) {
        const out = path.join(night, `play-${index}-${runs++}.jsonl`);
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

/** The corpus entries' games, the entries dealt to the workers in turn. */
async function playCorpus(): Promise<CorpusLine[]> {
    const names = [...committedNames, ...openNames];
    if (names.length === 0 || CORPUS_GAMES <= 0) return [];
    const chunks = Array.from({ length: Math.min(JOBS, names.length) }, (_, i) => names.filter((_, j) => j % JOBS === i));
    const lines = await Promise.all(chunks.map(async (chunk, i) => {
        await paused();
        const out = path.join(night, `corpus-${i}.jsonl`);
        await runWorker({ FUZZ_WORKER: "corpus", FUZZ_CORPUS: `${COMMITTED}:${OPEN}`, FUZZ_ENTRIES: chunk.join(","), FUZZ_VARIANTS: String(CORPUS_GAMES), FUZZ_OUT: out },
            path.join(night, `corpus-${i}.log`), chunk.length * CORPUS_GAMES * STUCK_MS);
        return fs.existsSync(out) ? fs.readFileSync(out, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l) as CorpusLine) : [];
    }));
    return lines.flat();
}

const started = Date.now();
console.log(`[fuzz night] corpus: ${committedNames.size} committed, ${openNames.length} open entries, ${CORPUS_GAMES} games each`);
const corpusLines = await playCorpus();
const playUntil = started + HOURS * 3_600_000 - (HOURS >= 2 ? SHRINK_MS : 0);
const deadline = started + HOURS * 3_600_000;
let nextSeed = from;
let played = 0;
/** The next seeds for a worker, none once the games are played or the time is up (waits while paused). */
async function take(): Promise<number[]> {
    await paused();
    const left = GAMES === undefined ? (Date.now() < playUntil ? BATCH : 0) : Math.min(BATCH, from + GAMES - nextSeed);
    const batch = Array.from({ length: Math.max(0, left) }, (_, i) => nextSeed + i);
    nextSeed += batch.length;
    return batch;
}
async function playWorker(index: number): Promise<GameLine[]> {
    const lines: GameLine[] = [];
    for (let batch = await take(); batch.length > 0; batch = await take()) {
        lines.push(...await playChunk(batch, index));
        played += batch.length;
    }
    return lines;
}
console.log(`[fuzz night] from set ${from}, ${GAMES === undefined ? `for ${HOURS} h` : `${GAMES} games`}, ${JOBS} workers, results in ${night}`);
const progress = setInterval(() => console.log(`[fuzz night] ${new Date().toISOString().slice(11, 16)} ${played} games played`), 30 * 60_000);
const games = (await Promise.all(Array.from({ length: JOBS }, (_, i) => playWorker(i)))).flat();
clearInterval(progress);

// The problems by signature, the known false positives apart.
const groups = new Map<string, { seeds: number[]; example: string }>();
const skipped = new Map<string, number>();
let failedGames = 0;
// Slow next to the other games of the night, by step: a loaded machine makes every game slower, and a long game's late
// steps cost more (more cards, more listeners): 4 to 5 times the median on the games played to the step limit.
const perStep = games.filter(g => g.steps > 0).map(g => g.ms / g.steps).sort((a, b) => a - b);
const slowStep = 8 * (perStep[Math.floor(perStep.length / 2)] ?? 0);
const isSlow = (g: GameLine) => g.ms > SLOW_MS && g.steps > 0 && g.ms / g.steps > slowStep;
for (const g of games) {
    const problems = [...g.problems];
    if (isSlow(g) && !problems.some(p => p.startsWith("NO RESULT"))) problems.push(`SLOW GAME: over ${Math.round(slowStep)} ms a step`);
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
// A game stopped on a stack of over 400 effects (customSetFuzz.ts MAX_STACK): a loop to look at by hand, listed apart.
const isBigStack = (signature: string) => /\bBIG STACK\b/.test(signature);
const bigStacks = [...groups.keys()].filter(isBigStack);
const fresh = [...groups.keys()].filter(s => state.signatures[s] === undefined && !isBigStack(s));
const shrinkable = fresh.filter(s => !s.startsWith("NO RESULT") && !s.startsWith("SLOW GAME")).slice(0, SHRINKS);
const shrunk = new Map<string, Shrunk>();
for (let i = 0; i < shrinkable.length; i += JOBS)
    await Promise.all(shrinkable.slice(i, i + JOBS).map(async (signature, j) => {
        const out = path.join(night, `shrink-${i + j}.json`);
        await runWorker({ FUZZ_WORKER: "shrink", FUZZ_SEEDS: String(Math.min(...groups.get(signature)!.seeds)), FUZZ_SIGNATURE: signature, FUZZ_OUT: out },
            path.join(night, `shrink-${i + j}.log`), GAMES === undefined ? Math.max(60_000, Math.min(SHRINK_MS, deadline - Date.now())) : SHRINK_MS);
        if (fs.existsSync(out)) shrunk.set(signature, JSON.parse(fs.readFileSync(out, "utf8")) as Shrunk);
    }));

// The report.
const today = new Date().toISOString().slice(0, 10);
const replay = (seed: number, without: readonly string[] = [], variant = 0) =>
    `FUZZ_WORKER=play FUZZ_SEEDS=${seed}${without.length ? ` FUZZ_WITHOUT=${without.join(",")}` : ""}${variant ? ` FUZZ_VARIANT=${variant}` : ""} FUZZ_PRINT=1 bun test ${WORKER}`;
const seedList = (s: number[]) => [...s].sort((a, b) => a - b).slice(0, 8).join(", ") + (s.length > 8 ? ", …" : "");
/**
 * The corpus section: regressions (committed entries with a problem), open entries still failing, or passing now, and the
 * loops apart.
 */
function corpusReport(): string[] {
    if (corpusLines.length === 0) return [];
    const byEntry = new Map<string, CorpusLine[]>();
    for (const l of corpusLines) byEntry.set(l.corpus, [...(byEntry.get(l.corpus) ?? []), l]);
    const unknown = (l: CorpusLine) => l.problems.filter(p => !isKnown(problemSignature(p)));
    // A game whose only problem is a big stack: a loop, in the design of its cards most often (focus games give each player
    // a copy of every custom item), not the entry's bug. Listed apart, to look at by hand.
    const real = (l: CorpusLine) => unknown(l).filter(p => !isBigStack(p));
    const failing = (ls: CorpusLine[]) => ls.filter(l => real(l).length > 0);
    const looping = (ls: CorpusLine[]) => ls.filter(l => real(l).length === 0 && unknown(l).length > 0);
    const out: string[] = ["## Corpus", ""];
    const regressed = [...byEntry].filter(([name, ls]) => committedNames.has(name) && failing(ls).length > 0);
    const open = [...byEntry].filter(([name]) => !committedNames.has(name));
    const loops = [...byEntry].filter(([, ls]) => looping(ls).length > 0);
    out.push(`${byEntry.size} entries, ${corpusLines.length} games: ${regressed.length} regressed, ${open.filter(([, ls]) => failing(ls).length > 0).length} open still failing, ${open.filter(([, ls]) => failing(ls).length === 0).length} open passing, ${loops.length} with a loop.`, "");
    const example = (ls: CorpusLine[], games: (ls: CorpusLine[]) => CorpusLine[], problems: (l: CorpusLine) => string[]) => {
        const f = games(ls);
        return `${f.length}/${ls.length} games, e.g. variant ${f[0]!.variant}: ${problems(f[0]!)[0]!.slice(0, 400)}`;
    };
    if (regressed.length > 0) {
        out.push("### REGRESSED (fixed bugs: src/tests/fuzzCorpus/)", "");
        for (const [name, ls] of regressed) out.push(`- ${name}: ${example(ls, failing, real)}`);
        out.push("");
    }
    const stillFailing = open.filter(([, ls]) => failing(ls).length > 0);
    if (stillFailing.length > 0) {
        out.push("### Open, still failing", "");
        for (const [name, ls] of stillFailing) out.push(`- ${name}: ${example(ls, failing, real)}`);
        out.push("");
    }
    const passing = open.filter(([, ls]) => failing(ls).length === 0);
    if (passing.length > 0) out.push("### Open, all games passed (fixed? move them to src/tests/fuzzCorpus/ with the fix)", "", ...passing.map(([name]) => `- ${name}`), "");
    if (loops.length > 0) {
        out.push("### Loops (a big stack and nothing else: a card's design most often, look at them by hand)", "");
        for (const [name, ls] of loops) out.push(`- ${name}${committedNames.has(name) ? " (committed)" : ""}: ${example(ls, looping, unknown)}`);
        out.push("");
    }
    return out;
}
const minutes = Math.round((Date.now() - started) / 60_000);
const lines: string[] = [
    `# Fuzz night ${today}`,
    "",
    ...corpusReport(),
    `Sets ${from}–${nextSeed - 1}: ${games.length} games in ${minutes} min, ${failedGames} with a problem (${(100 * failedGames / Math.max(games.length, 1)).toFixed(3)}%).`,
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
if (bigStacks.length > 0) {
    lines.push("## Big stacks (check by hand: a loop in a card's design, or in the engine?)", "");
    for (const s of bigStacks) lines.push(`- ${groups.get(s)!.example.slice(0, 500)}: ${groups.get(s)!.seeds.length} game(s), replay with \`${replay(Math.min(...groups.get(s)!.seeds))}\``);
    lines.push("");
}
const again = [...groups.keys()].filter(s => !fresh.includes(s) && !isBigStack(s));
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
// Each game with a problem not known adds its set to the open corpus (2 a signature a night at most, the shrunk set's
// cards left out when it was shrunk): played again at the start of each night, in focus games.
const savedCorpus: string[] = [];
for (const [signature, group] of groups) {
    if (/^(NO RESULT|SLOW GAME|WORKER FAILED|INVALID SET)/.test(signature) || isBigStack(signature)) continue;
    const s = shrunk.get(signature);
    for (const seed of [...group.seeds].sort((a, b) => a - b).slice(0, 2)) {
        const game = games.find(g => g.seed === seed);
        if (game?.manifest === undefined) continue;
        const name = `${today}-${seed}`;
        if (committedNames.has(name) || fs.existsSync(path.join(OPEN, `${name}.json`))) continue;
        const signatures = [...new Set(game.problems.map(problemSignature))];
        const shrunkHere = s?.reproduced === true && s.seed === seed;
        const without = shrunkHere ? s.without : game.without?.length ? game.without : undefined;
        // The shrunk set's game that showed it (another game of the set, at times): the corpus plays that one first.
        const variant = shrunkHere && s.variant !== 0 ? s.variant : undefined;
        // The bots' limit its game had (fuzzCorpus.ts: an entry without it replays its game with none). Infinity is no JSON.
        const limit = game.sameAbilityUses !== undefined && Number.isFinite(game.sameAbilityUses) ? { sameAbilityUses: game.sameAbilityUses } : {};
        fs.writeFileSync(path.join(OPEN, `${name}.json`), JSON.stringify({ seed, signatures, found: today, manifest: game.manifest, ...(without ? { without } : {}), ...(variant !== undefined ? { variant } : {}), ...limit }) + "\n");
        savedCorpus.push(name);
    }
}
if (savedCorpus.length > 0) lines.push("## Added to the open corpus", "", `${savedCorpus.length} set(s) in ${OPEN}: ${savedCorpus.join(", ")}`, "");
const report = lines.join("\n");
fs.writeFileSync(path.join(night, "report.md"), report);
fs.writeFileSync(path.join(DIR, "latest.md"), report);

// What is reported once isn't reported as new again.
for (const [signature, group] of groups) {
    const seen = state.signatures[signature];
    if (seen) Object.assign(seen, { lastSeen: today, games: seen.games + group.seeds.length, seeds: [...seen.seeds, ...group.seeds].slice(0, 20) });
    else state.signatures[signature] = { firstSeen: today, lastSeen: today, games: group.seeds.length, seeds: group.seeds.slice(0, 20), example: group.example.slice(0, 700), shrunk: shrunk.get(signature) };
}
if (option("from", "") === "") state.nextSeed = nextSeed;
fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
console.log(`[fuzz night] ${games.length} games, ${failedGames} with a problem, ${fresh.length} new: ${path.join(DIR, "latest.md")}`);
