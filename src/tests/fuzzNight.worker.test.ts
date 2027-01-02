import { expect, it } from "bun:test";
import fs from "fs";
import { customFuzzSet, DEFAULT_OPTIONS, playCustomSetGame, replayCustomSetGame } from "./customSetFuzz";
import { playCorpusEntry, readCorpus } from "./fuzzCorpus";
import { problemSignature } from "./fuzzSignature";
import { CARD_IDS } from "./randomCustomSet";

/**
 * The worker of scripts/fuzzNight.ts, skipped unless FUZZ_WORKER is set (run as a test: the engine's test setup).
 * - FUZZ_WORKER=play FUZZ_SEEDS=from-to (or a,b,c) FUZZ_OUT=file: one JSON line per game.
 * - FUZZ_WORKER=shrink FUZZ_SEEDS=seed FUZZ_SIGNATURE=… FUZZ_OUT=file: leaves out each card of the set (not the character
 *   or its eternal card) while the game still has a problem with that signature; writes the cards left out and kept.
 *   A card stays left out if one of FUZZ_VARIANTS games (4 by default) of the smaller set still shows it: leaving a card
 *   out changes the game, and the bug may need another one to show again.
 * Every FUZZ_REPLAYS-th set (5 by default, 0: none) also plays a game as the server does, saved and loaded from its log
 * now and then and with requests rolled back (replayCustomSetGame); its problems are prefixed "REPLAY ".
 * - FUZZ_WORKER=corpus FUZZ_CORPUS=dir1:dir2 FUZZ_ENTRIES=name1,name2 FUZZ_VARIANTS=n FUZZ_OUT=file: plays n games of each of
 *   those corpus entries (fuzzCorpus.ts: variant 0, then focus games), one JSON line per game.
 * A game with a problem has its set in its line (`manifest`, the cards left out in `without`): the corpus entry.
 * FUZZ_WITHOUT=c1,c2 leaves those cards out, FUZZ_VARIANT=n plays another game of the set; FUZZ_PRINT=1 prints each
 * game's cards and problems (to replay one).
 */
const mode = process.env.FUZZ_WORKER;

function seeds(): number[] {
    const spec = process.env.FUZZ_SEEDS ?? "";
    const range = /^(\d+)-(\d+)$/.exec(spec);
    if (range) return Array.from({ length: Number(range[2]) - Number(range[1]) + 1 }, (_, i) => Number(range[1]) + i);
    return spec.split(",").filter(Boolean).map(Number);
}

/** FUZZ_SAME_ABILITY_USES=Infinity plays a night's game from before the bots' limit on the uses of an ability (CustomFuzzOptions). */
const sameAbilityUses = process.env.FUZZ_SAME_ABILITY_USES === undefined ? DEFAULT_OPTIONS.sameAbilityUses : Number(process.env.FUZZ_SAME_ABILITY_USES);

async function play(seed: number, without: readonly string[], variant = 0) {
    const started = Date.now();
    try {
        const r = await playCustomSetGame(seed, { ...DEFAULT_OPTIONS, without, variant, sameAbilityUses });
        const ms = Date.now() - started; // the game's own (judged slow by its steps)
        const replays = Number(process.env.FUZZ_REPLAYS ?? 5);
        // (Not with cards left out: the replay plays the whole set.)
        const replayed = replays > 0 && seed % replays === 0 && without.length === 0 && variant === 0
            ? (await replayCustomSetGame(seed)).map(p => `REPLAY ${p}`) : [];
        const problems = [...r.problems, ...replayed];
        return { seed, problems, steps: r.steps, ms, ...(problems.length > 0 ? { manifest: customFuzzSet(seed).manifest, without, sameAbilityUses } : {}) };
    } catch (e) {
        return { seed, problems: [`TEST THREW ${(e as Error).message} <- ${(e as Error).stack?.split("\n").filter(l => /^\s+at /.test(l)).slice(0, 5).join(" <- ")}`], steps: 0, ms: Date.now() - started };
    }
}

const cardsOf = (seed: number, without: readonly string[]) =>
    customFuzzSet(seed, without).manifest.cards.map(c => ({ id: c.id, type: c.type, subtype: (c as { subtype?: string }).subtype, abilities: c.effectOutcome }));

it.skipIf(mode === undefined)("fuzz night worker", async () => {
    const out = process.env.FUZZ_OUT;
    const without = (process.env.FUZZ_WITHOUT ?? "").split(",").filter(Boolean);
    const variant = Number(process.env.FUZZ_VARIANT ?? 0);
    if (mode === "play") {
        if (out) fs.writeFileSync(out, "");
        for (const seed of seeds()) {
            const line = await play(seed, without, variant);
            if (out) fs.appendFileSync(out, JSON.stringify(line) + "\n");
            if (process.env.FUZZ_PRINT) {
                for (const c of cardsOf(seed, without)) console.log(seed, c.id, c.type, c.subtype ?? "", JSON.stringify(c.abilities));
                console.log(`set ${seed}: ${line.steps} steps, ${line.ms} ms`, line.problems);
            }
        }
    } else if (mode === "shrink") {
        const seed = seeds()[0]!;
        const signature = process.env.FUZZ_SIGNATURE!;
        const variants = Number(process.env.FUZZ_VARIANTS ?? 4);
        // The game that shows it, the one that did last first.
        let shown = 0;
        const fails = async (left: readonly string[]) => {
            for (const v of [shown, ...Array.from({ length: variants }, (_, i) => i).filter(i => i !== shown)])
                if ((await play(seed, left, v)).problems.some(p => problemSignature(p) === signature)) { shown = v; return true; }
            return false;
        };
        const kept = [CARD_IDS.character, CARD_IDS.eternal];
        const leftOut: string[] = [];
        const reproduced = await fails(leftOut);
        if (reproduced)
            for (const card of customFuzzSet(seed).manifest.cards.map(c => c.id).filter(id => !kept.includes(id)))
                if (await fails([...leftOut, card])) leftOut.push(card);
        // The game that showed it with the cards finally left out.
        if (reproduced) await fails(leftOut);
        const result = { seed, signature, reproduced, without: leftOut, variant: shown, cards: cardsOf(seed, leftOut) };
        if (out) fs.writeFileSync(out, JSON.stringify(result));
        else console.log(JSON.stringify(result, null, 2));
    } else if (mode === "corpus") {
        const names = new Set((process.env.FUZZ_ENTRIES ?? "").split(",").filter(Boolean));
        const entries = readCorpus((process.env.FUZZ_CORPUS ?? "").split(":").filter(Boolean)).filter(e => names.size === 0 || names.has(e.name));
        if (out) fs.writeFileSync(out, "");
        for (const entry of entries)
            for (let variant = 0; variant < Number(process.env.FUZZ_VARIANTS ?? 10); variant++) {
                const started = Date.now();
                let line;
                try { line = { corpus: entry.name, seed: entry.seed, variant, ...await playCorpusEntry(entry, variant), ms: Date.now() - started }; }
                catch (e) { line = { corpus: entry.name, seed: entry.seed, variant, problems: [`TEST THREW ${(e as Error).message}`], steps: 0, ms: Date.now() - started }; }
                if (out) fs.appendFileSync(out, JSON.stringify(line) + "\n");
                if (process.env.FUZZ_PRINT) console.log(entry.name, variant, line.problems);
            }
    } else throw new Error(`FUZZ_WORKER is play, shrink or corpus, not ${mode}`);
    expect(true).toBe(true);
}, 24 * 3600_000);
