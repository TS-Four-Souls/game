import { describe, expect, it } from "bun:test";
import { COMMITTED_CORPUS, playCorpusEntry, readCorpus } from "./fuzzCorpus";

/**
 * The committed fuzz corpus (fuzzCorpus.ts): the sets of the games in which the fuzz found the bugs fixed since. Each is
 * played once here, as a short focus game (each player has a copy of every custom item, eternal); the fuzz nights play
 * many more of each.
 */
describe("The fuzz corpus", () => {
    for (const entry of readCorpus([COMMITTED_CORPUS]))
        it(`${entry.name}: ${entry.signatures[0]?.slice(0, 80)}`, async () => {
            const { problems } = await playCorpusEntry(entry, 1, { steps: 500 });
            expect(problems).toEqual([]);
        }, 60_000);
});
