import { describe, expect, it } from "bun:test";
import { DEFAULT_OPTIONS, playCustomSetGame } from "./customSetFuzz";
import { COMMITTED_CORPUS, corpusGame, mixManifest, playCorpusEntry, readCorpus } from "./fuzzCorpus";

/**
 * The committed fuzz corpus (fuzzCorpus.ts): the sets of the games in which the fuzz found the bugs fixed since. Each is
 * played once here, as a short focus game (each player has a copy of every custom item, eternal); the fuzz nights play
 * many more of each, mix games among them.
 */
const corpus = readCorpus([COMMITTED_CORPUS]);
describe("The fuzz corpus", () => {
    for (const entry of corpus)
        it(`${entry.name}: ${entry.signatures[0]?.slice(0, 80)}`, async () => {
            const { problems } = await playCorpusEntry(entry, 1, { steps: 500 });
            expect(problems).toEqual([]);
        }, 60_000);

    it("mixes about half of an entry's cards into another set, in place of cards of the same kind", () => {
        const entry = corpus[0]!;
        const mixed = mixManifest(entry, 12345);
        const text = (c: { effectOutcome: unknown }) => JSON.stringify(c.effectOutcome);
        const fromEntry = mixed.cards.filter(c => entry.manifest.cards.some(e => text(e) === text(c) && e.type === c.type));
        expect(fromEntry.length).toBeGreaterThan(0);
        expect(fromEntry.length).toBeLessThan(entry.manifest.cards.length);
        expect(mixed.cards.map(c => c.id)).toEqual(entry.manifest.cards.map(c => c.id)); // same plan, same ids
    });

    // Set 670688 was shrunk to a game of the set without 2 of its cards (variant 3): "without c6,c7" in the seed's own game
    // showed nothing, and its fix seemed done.
    it("plays first the game an entry was found in: the shrunk set's", () => {
        const entry = { ...corpus[0]!, without: ["c6", "c7"], variant: 3 };
        expect(corpusGame(entry, 0)).toEqual({ manifest: entry.manifest, without: ["c6", "c7"], variant: 3, focus: undefined, sameAbilityUses: Infinity });
        expect(corpusGame({ ...entry, without: undefined }, 0).variant).toBe(0); // the whole set: the seed's own game
        expect(corpusGame(entry, 1)).toEqual({ manifest: entry.manifest, without: ["c6", "c7"], variant: 1, focus: { eternal: true }, sameAbilityUses: Infinity });
    });

    // The bots use one ability 3 times a turn at most since 2027-01-02 (Bot.MAX_SAME_ABILITY_USES_PER_TURN): an entry found
    // before has no limit recorded, and its games are played without one, as when it was found.
    it("plays its games with the bots' limit on the uses of an ability its game had, none if it has none", () => {
        const entry = { ...corpus[0]!, sameAbilityUses: undefined };
        expect(corpusGame(entry, 0).sameAbilityUses).toBe(Infinity);
        expect(corpusGame(entry, 2).sameAbilityUses).toBe(Infinity);
        expect(corpusGame({ ...entry, sameAbilityUses: 3 }, 0).sameAbilityUses).toBe(3);
        expect(corpusGame({ ...entry, sameAbilityUses: 3 }, 2).sameAbilityUses).toBe(3);
    });
});

// A stack that keeps growing (a loop in a card's design) stops the game, reported to look at by hand.
describe("A fuzz game", () => {
    it("stops on a stack over the limit", async () => {
        const r = await playCustomSetGame(1, { ...DEFAULT_OPTIONS, steps: 400, maxStack: 2, roundTrips: false });
        expect(r.problems.length).toBe(1);
        expect(r.problems[0]).toStartWith("BIG STACK over 2 effects");
        expect(r.steps).toBeLessThan(400);
    });
});
