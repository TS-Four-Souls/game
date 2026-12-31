import { expect, it } from "bun:test";
import fs from "fs";
import { GameStateSerializer } from "@/models/gameStateSerializer";
import { customFuzzSet, DEFAULT_OPTIONS, playCustomSetGame, replayCustomSetGame } from "./customSetFuzz";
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
 * FUZZ_WITHOUT=c1,c2 leaves those cards out, FUZZ_VARIANT=n plays another game of the set; FUZZ_PRINT=1 prints each
 * game's cards and problems (to replay one).
 */
const mode = process.env.FUZZ_WORKER;
// As on the server: the games check states against the schema themselves, every 10 steps (customSetFuzz.ts).
if (mode !== undefined) GameStateSerializer.validateRate = 0;

function seeds(): number[] {
    const spec = process.env.FUZZ_SEEDS ?? "";
    const range = /^(\d+)-(\d+)$/.exec(spec);
    if (range) return Array.from({ length: Number(range[2]) - Number(range[1]) + 1 }, (_, i) => Number(range[1]) + i);
    return spec.split(",").filter(Boolean).map(Number);
}

async function play(seed: number, without: readonly string[], variant = 0) {
    const started = Date.now();
    try {
        const r = await playCustomSetGame(seed, { ...DEFAULT_OPTIONS, without, variant });
        const ms = Date.now() - started; // the game's own (judged slow by its steps)
        const replays = Number(process.env.FUZZ_REPLAYS ?? 5);
        // (Not with cards left out: the replay plays the whole set.)
        const replayed = replays > 0 && seed % replays === 0 && without.length === 0 && variant === 0
            ? (await replayCustomSetGame(seed)).map(p => `REPLAY ${p}`) : [];
        return { seed, problems: [...r.problems, ...replayed], steps: r.steps, ms };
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
    } else throw new Error(`FUZZ_WORKER is play or shrink, not ${mode}`);
    expect(true).toBe(true);
}, 24 * 3600_000);
