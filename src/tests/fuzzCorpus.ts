import fs from "fs";
import path from "path";
import { validateCustomSet } from "@/models/customSets";
import type { CustomSetManifest } from "@/shared/customCards";
import { type CustomFuzzOptions, DEFAULT_OPTIONS, playCustomSetGame, replayCustomSetGame } from "./customSetFuzz";
import { random } from "./randomAbilities";
import { randomCustomSet } from "./randomCustomSet";

/**
 * The fuzz corpus: the sets of the games that had a problem, kept as they were (a set doesn't depend on the generator
 * then: a change to the catalogue or to randomCustomSet.ts changes every seed's set). scripts/fuzzNight.ts adds one for
 * each game with a new problem to ~/.fos-fuzz/corpus; once the bug is fixed, the entry is moved to src/tests/fuzzCorpus/
 * (committed, played by fuzzCorpus.test.ts). Each fuzz night starts by playing every entry's focus games.
 *
 * Focus games (playCorpusEntry): the entry's cards kept in play from the start (each player has a copy of every custom
 * item, eternal in one game out of two: nothing takes it away), each game another of the set (variant) — an engine fix
 * changes the game a seed plays, so the game that failed isn't played again as such, its cards are, in many games.
 * Mix games (every third variant): about half of the entry's cards in another random set, in place of cards of the same
 * kind: the same cards with others, for another path to the same bug.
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
    /** With `without`: the game of the shrunk set that showed it (the shrinking tries other games of the set), 0 if none. */
    variant?: number;
    /** The bots' limit on the uses of one ability in a turn its game had (CustomFuzzOptions.sameAbilityUses); none: found before it. */
    sameAbilityUses?: number;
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
 * About half of the entry's cards (those not left out), each in place of a card of the same type and subtype of the set of
 * `seed` (its id kept: the character's eternal card is found by its id), in a set named after the entry.
 */
export function mixManifest(entry: CorpusEntry, seed: number): CustomSetManifest {
    const r = random(seed * 31 + 7);
    const base = randomCustomSet(seed);
    const kindOf = (c: CustomSetManifest["cards"][number]) => `${c.type}/${(c as { subtype?: string }).subtype ?? ""}`;
    const picked = entry.manifest.cards.filter(c => !(entry.without ?? []).includes(c.id) && r() < 0.5);
    const taken = new Set<string>();
    const cards = base.cards.map(c => {
        const from = picked.find(p => !taken.has(p.id) && kindOf(p) === kindOf(c));
        if (from === undefined) return c;
        taken.add(from.id);
        return { ...from, id: c.id };
    });
    return { ...base, id: entry.manifest.id, cards: cards as CustomSetManifest["cards"] };
}

/**
 * The options of one of the entry's games (playCorpusEntry). Variant 0: the game it was found in (the shrunk set's, when it
 * was shrunk; with the engine of then: another since a fix, most often); then focus games, eternal items in odd ones,
 * every third a mix game (mixManifest).
 */
export function corpusGame(entry: CorpusEntry, variant: number): Pick<CustomFuzzOptions, "manifest" | "without" | "variant" | "focus" | "sameAbilityUses"> {
    // Its games are played by bots as they were when it was found: without a limit on the uses of an ability before it.
    const sameAbilityUses = entry.sameAbilityUses ?? Infinity;
    if (variant === 0) return { manifest: entry.manifest, without: entry.without ?? [], variant: entry.without?.length ? entry.variant ?? 0 : 0, focus: undefined, sameAbilityUses };
    const mixed = variant % 3 === 0 ? mixManifest(entry, entry.seed * 1000 + variant) : undefined;
    // A mix the card maker would refuse (two cards that can't go together): the entry's own set instead.
    const manifest = mixed !== undefined && validateCustomSet(mixed).success ? mixed : entry.manifest;
    return { manifest, without: manifest !== entry.manifest ? [] : entry.without ?? [], variant, focus: { eternal: variant % 2 === 1 }, sameAbilityUses };
}

/**
 * One of the entry's games (corpusGame), its problems. A server-like entry plays server-like games (another seed of the same
 * player count for each variant) of its whole set.
 */
export async function playCorpusEntry(entry: CorpusEntry, variant: number, options: Partial<CustomFuzzOptions> = {}): Promise<{ problems: string[]; steps: number }> {
    if (isReplayEntry(entry)) {
        const seed = entry.seed + 3 * variant; // same player count (playerCountOf)
        return { problems: (await replayCustomSetGame(seed, 400, 40, 0.005, entry.manifest)).map(p => `REPLAY ${p}`), steps: 0 };
    }
    const r = await playCustomSetGame(entry.seed, { ...DEFAULT_OPTIONS, ...options, ...corpusGame(entry, variant) });
    return { problems: r.problems, steps: r.steps };
}
