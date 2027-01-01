import fs from "fs";
import path from "path";
import type { CustomSetManifest } from "@/shared/customCards";
import { type CustomFuzzOptions, DEFAULT_OPTIONS, playCustomSetGame, replayCustomSetGame } from "./customSetFuzz";

/**
 * The fuzz corpus: the sets of the games that had a problem, kept as they were (a set doesn't depend on the generator
 * then: a change to the catalogue or to randomCustomSet.ts changes every seed's set). scripts/fuzzNight.ts adds one for
 * each game with a new problem to ~/.fos-fuzz/corpus; once the bug is fixed, the entry is moved to src/tests/fuzzCorpus/
 * (committed, played by fuzzCorpus.test.ts). Each fuzz night starts by playing every entry's focus games.
 *
 * Focus games (playCorpusEntry): the entry's cards kept in play from the start (each player has a copy of every custom
 * item, eternal in one game out of two: nothing takes it away), each game another of the set (variant) — an engine fix
 * changes the game a seed plays, so the game that failed isn't played again as such, its cards are, in many games.
 */
export interface CorpusEntry {
    /** The file's name, without ".json". */
    name: string;
    seed: number;
    /** The problems' signatures (fuzzSignature.ts) the game had. */
    signatures: string[];
    /** The date it was found. */
    found: string;
    manifest: CustomSetManifest;
    /** Cards left out (the shrunk set, when it was shrunk: the fewest cards that still showed it). */
    without?: string[];
    /** What the fix was, once fixed (commit or note). */
    fixed?: string;
}

/** The entries of these folders (missing folders are empty). */
export function readCorpus(dirs: readonly string[]): CorpusEntry[] {
    return dirs.flatMap(dir => fs.existsSync(dir)
        ? fs.readdirSync(dir).filter(f => f.endsWith(".json")).sort().map(f => ({ ...JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")), name: f.slice(0, -5) } as CorpusEntry))
        : []);
}

/** The committed corpus: the sets of fixed bugs. */
export const COMMITTED_CORPUS = path.join(import.meta.dir, "fuzzCorpus");

/** Whether the entry's problem showed in a server-like game (saved, loaded, rolled back): it is played that way. */
export const isReplayEntry = (entry: CorpusEntry) => entry.signatures.some(s => s.startsWith("REPLAY "));

/**
 * One of the entry's games, its problems. Variant 0: the game it was found in (with the engine of then; another since a
 * fix, most often); then focus games, eternal items in odd ones. A server-like entry plays server-like games (another seed
 * of the same player count for each variant) of its whole set.
 */
export async function playCorpusEntry(entry: CorpusEntry, variant: number, options: Partial<CustomFuzzOptions> = {}): Promise<{ problems: string[]; steps: number }> {
    if (isReplayEntry(entry)) {
        const seed = entry.seed + 3 * variant; // same player count (playerCountOf)
        return { problems: (await replayCustomSetGame(seed, 400, 40, 0.005, entry.manifest)).map(p => `REPLAY ${p}`), steps: 0 };
    }
    const focus = variant === 0 ? undefined : { eternal: variant % 2 === 1 };
    const r = await playCustomSetGame(entry.seed, { ...DEFAULT_OPTIONS, ...options, manifest: entry.manifest, without: entry.without ?? [], variant, focus });
    return { problems: r.problems, steps: r.steps };
}
