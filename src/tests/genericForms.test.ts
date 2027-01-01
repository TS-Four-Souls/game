import { describe, expect, it } from "bun:test";
import { createCardFromJson, ItemCard, LootCard, MonsterCard, type Card } from "@/models/cards";
import { customCardToEngineJson } from "@/models/customSets";
import type { Player } from "@/models/entities/player";
import type { Game } from "@/models/game";
import type { CustomCard } from "@/shared/customCards";
import { eachText, renderAbility, validateAbility, type AbilityNode, type CardKind, type EffectNode } from "@/shared/effectCatalogue";
import { makeWorld, type World } from "../../scripts/effectAuditWorld";
import { TargetBuilder } from "@/models/targetBuilder";
import { EffectData } from "@/models/cards";
import { whileConditionEffect } from "@/models/effects/passiveEffect";
import { targetGetCoinRollEffect } from "@/models/effects/activeEffect";

// The generic forms of the catalogue (CUSTOM_CARDS_PLAN.md §4): "each other player …", "if you have 5¢ or more, …
// otherwise, …", "while …, <static>", "repeat N times: …", the triggers on events the engine fires, and the costs.

let count = 0;

function makeCard(game: Game, type: "item" | "loot" | "monster", effectOutcome: string[]): Card {
    const base = { id: `g${++count}`, effectOutcome, boxes: {}, i18n: { en: { name: `Generic ${count}` } }, count: 1, minimumPlayers: 1 };
    const custom = (type === "item" ? { ...base, type: "treasure", subtype: "ptreasure" }
        : type === "loot" ? { ...base, type: "loot" }
        : { ...base, type: "monster", subtype: "bmonster", stats: { healthPoints: 4, attackPoints: 1, evasionPoints: 3 }, rewards: { coin: 1 } }) as CustomCard;
    const card = game.cardHandler.copyCard(createCardFromJson(-1, -1, customCardToEngineJson("gen", custom) as never));
    game.cardHandler.ensureEffectsAttached(card);
    return card;
}

/** The ability's text as the card maker writes it, checked by the validator. */
function text(kind: "item" | "loot", node: AbilityNode): string {
    expect(validateAbility(node, kind)).toEqual([]);
    const s = renderAbility(node);
    return s[0]!.toUpperCase() + s.slice(1);
}

async function drain(game: Game): Promise<void> {
    for (let i = 0; i < 60 && !game.stack.isEmpty(); i++)
        await game.actions.resolveStack();
}

async function play(w: World, player: Player, line: string): Promise<void> {
    const loot = makeCard(w.game, "loot", [line]) as LootCard;
    w.game.cardHandler.addCardToHand(player, loot);
    w.game.entityHandler.addLootPlay(player, 1);
    await w.game.actions.playCard(player, player.hand.cards.indexOf(loot), []);
    await drain(w.game);
}

const coins = (w: World) => [w.p1.coins, w.p2.coins, w.p3.coins];

describe("Each player", () => {
    it("each other player loses 1¢", async () => {
        const w = await makeWorld();
        const line = text("loot", { kind: "play", effect: { kind: "each", who: "eachOtherPlayer", effect: { kind: "leaf", id: "lose-xc", n: [1] } } });
        expect(line).toBe("Each other player loses 1¢.");
        const before = coins(w);
        await play(w, w.p1, line);
        expect(coins(w)).toEqual([before[0]!, before[1]! - 1, before[2]! - 1]);
    });

    it("each player gains 2¢, and the player to your left loots 1", async () => {
        const w = await makeWorld();
        const before = coins(w);
        await play(w, w.p1, "Each player gains 2¢.");
        expect(coins(w)).toEqual(before.map(c => c + 2));
        const left = w.game.turnHandler.getPlayerTo(w.p1, "left");
        const hand = left.hand.cards.length;
        await play(w, w.p1, "The player to your left loots 1.");
        expect(left.hand.cards.length).toBe(hand + 1);
    });

    it("each player with the most ¢ loses 3¢ (ties included)", async () => {
        const w = await makeWorld();
        w.game.gainCoins(w.p2, 4, "debug");
        w.game.gainCoins(w.p3, 4, "debug");
        const before = coins(w);
        await play(w, w.p1, "Each player with the most ¢ loses 3¢.");
        expect(coins(w)).toEqual([before[0]!, before[1]! - 3, before[2]! - 3]);
    });
});

describe("Conditions", () => {
    const node = (n: number): AbilityNode => ({ kind: "play", effect: {
        kind: "condition", id: "you-have-coins", n: [n], effect: { kind: "leaf", id: "gain-xc", n: [3] }, otherwise: { kind: "leaf", id: "lose-xc", n: [1] },
    } });

    it("does the effect when it holds, and what follows \"otherwise\" when it doesn't", async () => {
        const w = await makeWorld();
        const line = text("loot", node(5));
        expect(line).toBe("If you have 5¢ or more, gain 3¢. Otherwise, lose 1¢.");
        const c = w.p1.coins;
        expect(c).toBeGreaterThanOrEqual(5);
        await play(w, w.p1, line);
        expect(w.p1.coins).toBe(c + 3);
        await play(w, w.p1, text("loot", node(30)));
        expect(w.p1.coins).toBe(c + 2);
    });

    it("does nothing when it doesn't hold and has no otherwise", async () => {
        const w = await makeWorld();
        const c = w.p1.coins;
        await play(w, w.p1, "If you have no loot cards in your hand, gain 3¢.");
        expect(w.p1.coins).toBe(c);
    });
});

describe("While", () => {
    it("turns a static ability on and off with its condition", async () => {
        const w = await makeWorld();
        const line = text("item", { kind: "static", id: "x-atk", n: [1], while: { id: "you-have-coins", n: [10] } });
        expect(line.toLowerCase()).toMatch(/^while you have 10¢ or more, /);
        const item = makeCard(w.game, "item", [line]) as ItemCard;
        const atk = w.p1.attackPoints;
        w.game.cardHandler.addInPlay(w.p1, item);
        await drain(w.game);
        expect(w.p1.coins).toBeLessThan(10);
        expect(w.p1.attackPoints).toBe(atk);
        w.game.gainCoins(w.p1, 10, "debug");
        expect(w.p1.attackPoints).toBe(atk + 1);
        w.game.gainCoins(w.p1, 10, "debug");
        expect(w.p1.attackPoints).toBe(atk + 1); // not twice
        w.game.loseCoins(w.p1, w.p1.coins, true);
        expect(w.p1.attackPoints).toBe(atk);
        // Leaving play takes it off for good.
        w.game.gainCoins(w.p1, 10, "debug");
        expect(w.p1.attackPoints).toBe(atk + 1);
        await w.game.cardHandler.destroyAndGetDestroyed([item]);
        await drain(w.game);
        expect(w.p1.attackPoints).toBe(atk);
        w.game.gainCoins(w.p1, 1, "debug");
        expect(w.p1.attackPoints).toBe(atk);
    });
});

describe("Repeat", () => {
    it("repeats the effect", async () => {
        const w = await makeWorld();
        const line = text("loot", { kind: "play", effect: { kind: "repeat", times: 3, effect: { kind: "leaf", id: "gain-xc", n: [2] } } });
        expect(line).toBe("Repeat 3 times: Gain 2¢.");
        const c = w.p1.coins;
        await play(w, w.p1, line);
        expect(w.p1.coins).toBe(c + 6);
    });
});

describe("New triggers", () => {
    it("fire once for each event, not for what their own effect does", async () => {
        const w = await makeWorld();
        // Gaining ¢ makes you gain ¢: it fires for the first gain only.
        const item = makeCard(w.game, "item", ["Each time you gain ¢, gain 1¢."]) as ItemCard;
        w.game.cardHandler.addInPlay(w.p1, item);
        await drain(w.game);
        const c = w.p1.coins;
        w.game.gainCoins(w.p1, 2, "debug");
        await drain(w.game);
        expect(w.p1.coins).toBe(c + 3);
    });

    it("another player loots: only for the others", async () => {
        const w = await makeWorld();
        const item = makeCard(w.game, "item", ["Each time another player loots, gain 1¢."]) as ItemCard;
        w.game.cardHandler.addInPlay(w.p1, item);
        await drain(w.game);
        const c = w.p1.coins;
        await play(w, w.p1, "Loot 1.");
        expect(w.p1.coins).toBe(c);
        await play(w, w.p2, "Loot 1.");
        expect(w.p1.coins).toBe(c + 1);
    });
});

describe("New costs", () => {
    it("put a counter on this: pays and does the effect", async () => {
        const w = await makeWorld();
        const item = makeCard(w.game, "item", ["[Paid Effect] Put a counter on this: Gain 1¢."]) as ItemCard;
        w.game.cardHandler.addInPlay(w.p1, item);
        await drain(w.game);
        const c = w.p1.coins;
        await w.game.actions.activateItemAtIndex(w.p1, w.p1.inPlay.indexOf(item), [], item.activeEffectList[0]!.index);
        await drain(w.game);
        expect(item.counters.value("normal")).toBe(1);
        expect(w.p1.coins).toBe(c + 1);
    });
});

describe("Triggers about an amount", () => {
    // Fuzz set 290670: "Each time you would deal damage to a monster or player, you and that player or monster each takes
    // 1 damage" passed validation, and "that player or monster" read the damage (a number): the game stopped.
    it("don't take \"that player or monster\" for what they give", () => {
        const effect: EffectNode = { kind: "leaf", id: "you-and-that-player-or-monster-each-takes-x-damage", n: [1] };
        const issues = validateAbility({ kind: "trigger", id: "you-would-deal-damage", effect }, "item");
        expect(issues.map(i => i.message.key)).toContain("customIssues.ability.triggerGivesAnAmount");
        // What reads the amount still fits.
        expect(validateAbility({ kind: "trigger", id: "you-would-deal-damage", effect: { kind: "leaf", id: "add-x-to-that-instance-of-damage", n: [1] } }, "item")).toEqual([]);
    });
});

describe("Forms the fuzz found refused by the parser", () => {
    // Fuzz run of 2026-12-31: generated sets refused as they were uploaded (4% of them).
    it("\"while …, you may add or subtract …\" is a lasting ability, not \"you may\" in front of an effect", async () => {
        const w = await makeWorld();
        const node: AbilityNode = { kind: "static", id: "you-may-add-or-subtract-x-from-any-of-your-non-attack-rolls", n: [2], while: { id: "your-turn" } };
        const line = text("item", node);
        expect(() => makeCard(w.game, "item", [line])).not.toThrow();
    });

    it("each player doesn't say \"roll again\": each one's effect has no roll", () => {
        expect(eachText("roll again")).toBeUndefined();
        expect(eachText("put a counter on it")).toBeUndefined();
        expect(eachText("lose {0}¢")).toBe("loses {0}¢");
    });

    it("each player doesn't say a leaf with X (\"each player loots X\" is an official text of its own)", () => {
        expect(validateAbility({ kind: "play", effect: { kind: "each", who: "eachPlayer", effect: { kind: "leaf", id: "loot-x-where-x-is-equal-to-the-number-of-loot-cards-in-your-hand" } } }, "loot")).not.toEqual([]);
    });

    // Fuzz set 509062: "Choose a player. Till end of turn, if they would loot …, they loot double that number instead, then
    // if you have 2 or more loot cards in your hand, …" was refused as it was uploaded.
    it("a leaf of several sentences isn't followed by \", then\"", async () => {
        const double: EffectNode = { kind: "leaf", id: "choose-a-player-till-end-of-turn-if-they-would-loot-any-number-o" };
        const loot: EffectNode = { kind: "leaf", id: "loot-x", n: [1] };
        const keys = (link: "then" | "period", parts: EffectNode[]) =>
            validateAbility({ kind: "play", effect: { kind: "sequence", link, parts } }, "loot").map(i => i.message.key);
        expect(keys("then", [double, loot])).toContain("customIssues.ability.severalSentencesBeforeThen");
        // Last, or the other way round, it still fits.
        expect(keys("then", [loot, double])).toEqual([]);
        const w = await makeWorld();
        expect(() => makeCard(w.game, "loot", [text("loot", { kind: "play", effect: { kind: "sequence", link: "then", parts: [loot, double] } })])).not.toThrow();
    });

    // Fuzz run of 2027-01-01: the 4 slowest games were loops a bot ran on and on (stacks of 2000 effects).
    it("refuses abilities that can be used, or set themselves off, again and again", () => {
        const keys = (node: AbilityNode, kind: CardKind = "item") => validateAbility(node, kind).map(i => i.message.key);
        const leaf = (id: string, n?: number[]): EffectNode => ({ kind: "leaf", id, ...(n ? { n } : {}) });
        const recharge = leaf("recharge-this"), gain = leaf("gain-xc", [4]);
        // "[Tap Effect] Gain 4¢. Recharge this." — but on a roll's result, or once this became a copy, as official cards.
        expect(keys({ kind: "tap", effect: { kind: "sequence", link: "period", parts: [gain, recharge] } })).toContain("customIssues.ability.rechargesItself");
        expect(keys({ kind: "tap", effect: { kind: "roll", results: [{ from: 1, to: 5, effect: gain }, { from: 6, to: 6, effect: recharge }] } })).toEqual([]);
        expect(keys({ kind: "tap", effect: leaf("choose-a-shop-item-this-becomes-a-copy-of-that-item-till-the-sta") })).toEqual([]);
        // "Each time you would deal damage …, the active player deals 3 damage divided …" — but not on a roll's result.
        const deal = leaf("the-active-player-deals-x-damage-divided-as-they-choose-to-any-n", [3]);
        expect(keys({ kind: "trigger", id: "you-would-deal-damage", effect: deal })).toContain("customIssues.ability.triggersItself");
        expect(keys({ kind: "trigger", id: "you-deal-damage", effect: leaf("deal-x-damage-to-a-monster-or-player", [1]) })).toContain("customIssues.ability.triggersItself");
        expect(keys({ kind: "trigger", id: "you-deal-damage", effect: gain })).toEqual([]);
        expect(keys({ kind: "trigger", id: "you-would-deal-damage", effect: { kind: "roll", results: [{ from: 1, to: 3, effect: deal }, { from: 4, to: 6, effect: gain }] } })).toEqual([]);
        // "[Paid Effect] Discard your hand: Gain 4¢." is free with no loot card, on an item (a loot card is played once);
        // "… where X is the number of loot cards discarded" uses them.
        expect(keys({ kind: "paid", cost: { id: "discard-your-hand" }, effect: gain })).toContain("customIssues.ability.freeWithEmptyHand");
        expect(keys({ kind: "paid", cost: { id: "discard-your-hand" }, effect: gain }, "loot")).toEqual([]);
        expect(keys({ kind: "paid", cost: { id: "discard-your-hand" }, effect: leaf("deal-x-damage-divided-as-you-choose-to-any-number-of-monsters-or") }, "loot")).toEqual([]);
    });
});

describe("\"Destroy a soul you control\" as a cost", () => {
    // Fuzz run of 2026-12-31: Golden Trinket used a $ ability with that cost, and a copy of a loot card with it was played,
    // by a player with no soul: the payment was refused in the middle of the effect, which stopped.
    it("can't be used without a soul", async () => {
        const w = await makeWorld();
        const loot = makeCard(w.game, "loot", ["[Paid Effect] Destroy a soul you control:\nGain 1¢."]) as LootCard;
        while (w.p1.souls.length > 0) w.game.cardHandler.destroyCardsOrSouls([w.p1.souls[0]!]);
        w.game.cardHandler.addCardToHand(w.p1, loot);
        expect(TargetBuilder.validTargetExists(w.game, w.p1, loot as never, "tap")).not.toBe(true);
        w.game.cardHandler.addSoul(w.p1, w.game.decks.monster.getCard((c: MonsterCard) => !c.isEvent && c.soul > 0)!);
        expect(TargetBuilder.validTargetExists(w.game, w.p1, loot as never, "tap")).toBe(true);
    });

    // Fuzz run of 2027-01-01: used through "? Card", the soul chosen to pay is still among the targets, first, and "that
    // player" of the roll read it.
    it("\"Choose another player. Roll- That player gains ¢ equal to the result.\" gives the ¢ to that player", async () => {
        const w = await makeWorld();
        const item = makeCard(w.game, "item", ["Gain 1¢."]) as ItemCard;
        const soul = w.game.decks.monster.getCard((c: MonsterCard) => !c.isEvent && c.soul > 0)!;
        const before = coins(w);
        expect(targetGetCoinRollEffect(w.game)[3]!(new EffectData(item, () => w.p1, [soul, w.p2]))).toBe(true);
        expect(coins(w)).toEqual([before[0]!, before[1]! + 4, before[2]!]);
    });
});

describe("While: what the ability sets up", () => {
    // Fuzz run of 2026-12-31: "While it's your turn, you may attack an additional time on your turn." Setting it up adds an
    // attack, which dispatches the state, which checked it again: turned on twice, and only one was taken off.
    it("is set up once, even when setting it up checks the state again", async () => {
        const w = await makeWorld();
        const item = makeCard(w.game, "item", ["Gain 1¢."]) as ItemCard;
        w.game.cardHandler.addInPlay(w.p1, item);
        let on = 0;
        const ability = () => {
            on++;
            item.cleaners.push(() => { on--; });
            w.game.dispatch();
            return true;
        };
        let holds = true;
        whileConditionEffect(() => holds, [ability], w.game)(new EffectData(item, () => w.p1, []));
        expect(on).toBe(1);
        holds = false;
        w.game.dispatch();
        expect(on).toBe(0);
        holds = true;
        w.game.dispatch();
        expect(on).toBe(1);
        item.cleanup();
        expect(on).toBe(0);
        w.game.dispatch();
        expect(on).toBe(0);
    });

    it("isn't undone twice when what it undoes as it leaves play changes its condition", async () => {
        const w = await makeWorld();
        const item = makeCard(w.game, "item", ["Gain 1¢."]) as ItemCard;
        w.game.cardHandler.addInPlay(w.p1, item);
        let on = 0;
        let holds = true;
        const ability = () => {
            on++;
            item.cleaners.push(() => { on--; holds = false; w.game.dispatch(); });
            return true;
        };
        whileConditionEffect(() => holds, [ability], w.game)(new EffectData(item, () => w.p1, []));
        expect(on).toBe(1);
        item.cleanup();
        expect(on).toBe(0);
    });

    // Fuzz run of 2027-01-01: "While you have no loot cards in your hand, players have +2 [hp]." turned on while the card
    // was a copy: the copy's end took the +2 off, and turning off took it off again (a player at -1/-1 [hp]).
    it("is undone once when the end of a copy of its card already undid what it set up, and set up again if it still holds", async () => {
        const w = await makeWorld();
        const item = makeCard(w.game, "item", ["Gain 1¢."]) as ItemCard;
        w.game.cardHandler.addInPlay(w.p1, item);
        let on = 0;
        let holds = false;
        const ability = () => {
            on++;
            item.cleaners.push(() => { on--; });
            return true;
        };
        whileConditionEffect(() => holds, [ability], w.game)(new EffectData(item, () => w.p1, []));
        expect(on).toBe(0);
        const { restore } = item.becomesCopyOf(item);
        holds = true;
        w.game.dispatch();
        expect(on).toBe(1);
        restore(); // runs what was set up during the copy
        expect(on).toBe(0);
        w.game.dispatch();
        expect(on).toBe(1); // still holds: on again
        holds = false;
        w.game.dispatch();
        expect(on).toBe(0);
    });

    // Fuzz run of 2027-01-01: "While you have no loot cards in your hand, … each item … loses all other abilities." turned
    // on at a dispatch, and the other items' "while" abilities, taken off by it, were still checked in that dispatch: one
    // set up "you take no combat damage …" again on an item without it, which nothing undid.
    it("isn't checked in a dispatch once a check before it took it off", async () => {
        const w = await makeWorld();
        const [first, second] = [0, 1].map(() => makeCard(w.game, "item", ["Gain 1¢."]) as ItemCard);
        for (const item of [first!, second!]) w.game.cardHandler.addInPlay(w.p1, item);
        let holds = false;
        let on = 0;
        // The first one's ability takes the second one's off (as its card losing its abilities would).
        whileConditionEffect(() => holds, [() => { second!.unsubscribeOwnAbilities(); return true; }], w.game)(new EffectData(first!, () => w.p1, []));
        whileConditionEffect(() => holds, [() => { on++; second!.cleaners.push(() => { on--; }); return true; }], w.game)(new EffectData(second!, () => w.p1, []));
        holds = true;
        w.game.dispatch();
        expect(on).toBe(0);
    });

    // Fuzz run of 2027-01-01: a copy of the card with "While you have no loot cards in your hand, each item has "↷ …" and
    // eternal and loses all other abilities" ended; restoring the D6s emitted, and the copy's "while", checked then, set
    // up again what the end of the copy then dropped without undoing it (a listener left for good).
    it("isn't set up again while the end of a copy of its card undoes it", async () => {
        const w = await makeWorld();
        const item = makeCard(w.game, "item", ["Gain 1¢."]) as ItemCard;
        w.game.cardHandler.addInPlay(w.p1, item);
        const { restore } = item.becomesCopyOf(item);
        let holds = false;
        let on = 0;
        whileConditionEffect(() => holds, [() => { on++; item.cleaners.push(() => { on--; }); return true; }], w.game)(new EffectData(item, () => w.p1, []));
        item.cleaners.push(() => w.game.dispatch()); // a cleaner that emits, run after what the ability set up
        holds = true;
        w.game.dispatch();
        expect(on).toBe(1);
        restore();
        expect(on).toBe(0);
        w.game.dispatch();
        expect(on).toBe(0); // gone with the copy
    });
});

describe("What a trigger gives, after another effect", () => {
    // Fuzz run of 2026-12-31: "Each time a player would roll a 2, force a player to discard 2 loot card. Force that player
    // to reroll it." The discard chose a player and added the number discarded: "reroll it" read them, not the roll.
    it("isn't read after an effect with targets of its own", () => {
        const reroll: EffectNode = { kind: "leaf", id: "force-that-player-to-reroll-it" };
        const discard: EffectNode = { kind: "leaf", id: "force-a-player-to-discard-x-loot-card", n: [2] };
        const issues = validateAbility({ kind: "trigger", id: "a-player-would-roll", n: [2], effect: { kind: "sequence", link: "period", parts: [discard, reroll] } }, "item");
        expect(issues.map(i => i.message.key)).toContain("customIssues.ability.referentAfterOtherEffect");
        // First, it still fits.
        expect(validateAbility({ kind: "trigger", id: "a-player-would-roll", n: [2], effect: { kind: "sequence", link: "period", parts: [reroll, discard] } }, "item")
            .map(i => i.message.key)).not.toContain("customIssues.ability.referentAfterOtherEffect");
    });
});
