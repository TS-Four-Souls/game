import { describe, expect, it } from "bun:test";
import { DEFAULT_OPTIONS, playCustomSetGame } from "./customSetFuzz";
import { COMMITTED_CORPUS, mixManifest, playCorpusEntry, readCorpus } from "./fuzzCorpus";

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
