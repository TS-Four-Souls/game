import { MonsterCard } from "@/models/cards";
import { allZones, duplicates } from "./zones";
import { describe, expect, it } from "bun:test";
import { Game } from "@/models/game";
import { setupTestGame } from "../testHelpers";
import fs from "fs";
import path from "path";

const DATA = path.resolve(process.cwd(), "data/cards");
const BASE = ["b2-", "fsp2-", "g2-", "r-"];

function baseMonsters(): any[] {
    return fs.readdirSync(DATA).filter(f => BASE.some(b => f.startsWith(b))).map(f => JSON.parse(fs.readFileSync(path.join(DATA, f), "utf8")))
        .filter(j => j.type === "monster" && j.stats && !["curse", "gevent", "bevent"].includes(j.subtype));
}

async function drain(game: Game): Promise<void> {
    for (let i = 0; i < 60 && !game.stack.isEmpty(); i++)
        await game.actions.resolveStack();
}

describe("monster kill: rewards match JSON, no card duplicated or lost", () => {
    // Monsters whose text can change their rewards/zone flow are skipped for the reward comparison only.
    const interfering = /dies|kill|reward|gain|loot|treasure|¢|soul|discard|steal|counter|enters play|deck/i;
    for (const j of baseMonsters()) {
        it(`${j.slug}`, async () => {
            const { game, player1: p1 } = await setupTestGame({ characters: ["b2-isaac", "b2-judas"], monsters: ["b2-fly", "b2-fatty"] });
            game.resetStack();
            game.resetCallbacks();
            await game.resolveEntireStack();
            // Plain monsters on top of the monster deck refill the slots: a random event drawn there (e.g. Secret Room!,
            // "discard 2 loot cards") would change the rewards counted below.
            for (const slug of ["b2-spider", "b2-pooter", "b2-clotty", "b2-pale_fatty"].filter(s => s !== j.slug)) {
                const filler = game.obtainCard(slug, undefined, "monster") as MonsterCard | undefined;
                if (filler) game.decks.monster.addTopPosition(filler);
            }
            const card = game.obtainCard(j.slug, undefined, "monster") as MonsterCard;
            if (!card) return; // outside the game (e.g. The Harbingers)
            game.encounters.forceSetMonsterAtSlot(0, card);
            game.resetStack();
            const totalBefore = allZones(game).length;
            const coins = p1.coins, hand = p1.hand.cards.length, items = p1.inPlay.length, souls = p1.souls.length;
            const monster = game.encounters.monsters.find(m => m.card === card)!;
            game.entityHandler.kill(p1, monster, { card: p1.character, visualEffectBox: undefined });
            await drain(game);
            const diag = () => console.log("DIAG", j.slug, "coins", coins, "->", p1.coins, "hand", p1.hand.cards.map(c=>c.slug), "inPlay", p1.inPlay.map(c=>c.slug), "souls", p1.souls.map(c=>c.slug), "slots", game.encounters.visible.map(c=>c?.slug), "stack", game.stack.elements.map(e=>e.json.type), "zones", allZones(game).length, totalBefore, "dups", duplicates(game));
            if (duplicates(game).length || allZones(game).length !== totalBefore) diag();
            expect(duplicates(game)).toEqual([]);
            expect(allZones(game).length).toBe(totalBefore);
            const text = (j.effectOutcome ?? []).join(" ");
            if (interfering.test(text)) return;
            const r = j.rewards ?? {};
            if ((typeof r.coin === "number" && p1.coins - coins !== r.coin) || (typeof r.loot === "number" && p1.hand.cards.length - hand !== r.loot) || (typeof r.treasure === "number" && p1.inPlay.length - items !== r.treasure)) diag();
            if (typeof r.coin === "number") expect(p1.coins - coins).toBe(r.coin);
            if (typeof r.loot === "number") expect(p1.hand.cards.length - hand).toBe(r.loot);
            if (typeof r.treasure === "number") expect(p1.inPlay.length - items).toBe(r.treasure);
            if (typeof r.soul === "number") {
                expect(p1.souls.length - souls).toBe(1);
                expect(p1.souls).toContain(card);
            }
        });
    }
});


function baseEvents(): any[] {
    return fs.readdirSync(DATA).filter(f => BASE.some(b => f.startsWith(b))).map(f => JSON.parse(fs.readFileSync(path.join(DATA, f), "utf8")))
        .filter(j => j.type === "monster" && ["curse", "gevent", "bevent"].includes(j.subtype));
}

describe("event/curse drawn into a slot: ends in exactly one zone", () => {
    for (const j of baseEvents()) {
        it("event " + j.slug, async () => {
            const { game, player1: p1 } = await setupTestGame({ characters: ["b2-isaac", "b2-judas"], monsters: ["b2-fly", "b2-fatty"] });
            game.resetStack();
            game.resetCallbacks();
            await game.resolveEntireStack();
            const card = game.obtainCard(j.slug, undefined, "monster") as MonsterCard;
            if (!card) return;
            const filler = game.obtainCard("b2-spider", undefined, "monster") as MonsterCard;
            game.decks.monster.addTopPosition(filler);
            game.decks.monster.addTopPosition(card);
            const totalBefore = allZones(game).length;
            game.encounters.discardTop(0);
            await drain(game);
            await game.resolveEntireStack();
            const where = allZones(game).filter(z => z[1] === card).map(z => z[0]);
            if (where.length !== 1 || duplicates(game).length || allZones(game).length !== totalBefore)
                console.log("DIAG", j.slug, where, duplicates(game), allZones(game).length, totalBefore, game.stack.elements.map(e => e.json.type));
            expect(duplicates(game)).toEqual([]);
            expect(allZones(game).length).toBe(totalBefore);
            expect(where.length).toBe(1);
            if (j.subtype === "curse") expect(where[0]!.startsWith("curses:")).toBe(true);
            else expect(where[0]!.startsWith("encounters")).toBe(false);
        });
    }
});
