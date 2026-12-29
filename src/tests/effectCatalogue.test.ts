import { describe, expect, it } from "bun:test";
import { createCardFromJson, EffectData, ItemCard, LootCard, MonsterCard, RoomCard, type Card } from "@/models/cards";
import { customCardToEngineJson } from "@/models/customSets";
import { Monster } from "@/models/entities/monster";
import { Player } from "@/models/entities/player";
import type { Game } from "@/models/game";
import { DiceRoll, EffectOnStack } from "@/models/stackElement";
import type { CustomCard } from "@/shared/customCards";
import {
    abilityKind, CARD_ABILITIES, CARD_FAMILY, cardKind, ALL_LEAVES, CHOICE_LEAVES, COSTS, getLeaf, NOT_OFFERED, REFERS_BACK, getTrigger, LEAVES, ONLY_AFTER, renderAbility, renderEffect, TRIGGERS, validateAbility, validateCard,
    type AbilityNode, type CardKind, type Chosen, type EffectNode, type Leaf, type Referent,
} from "@/shared/effectCatalogue";
import { LEFT_OUT } from "@/shared/effectCatalogueLeaves";
import { catalogueLabels } from "../../scripts/effectAudit";
import { chooseTargets, makeWorld, runEffect, VARIANTS, type RunResult, type Variant, type World } from "../../scripts/effectAuditWorld";
import { playUntilTurnOf } from "./testHelpers";
import { REBUILT } from "./catalogueRebuilt";
import { layoutFree } from "../../scripts/effectCatalogueText";
import { BASE_CARDS } from "@/models/handlers/cardHandler";

// The effect catalogue (CUSTOM_CARDS_PLAN.md §4, src/shared/effectCatalogue.ts): what the card maker offers must parse
// and run. The leaves themselves were run from each kind of card by scripts/effectCatalogue.ts (audit); here, the
// catalogue is checked against the parser, triggers are fired, costs paid and random abilities built and played.

/* Cards */

let cardCount = 0;

/** `soul`: a monster that gives a soul (for "while you control this soul, …"). */
function customCard(kind: CardKind, effectOutcome: string[], soul = false): CustomCard {
    const base = { id: `c${++cardCount}`, effectOutcome, boxes: {}, i18n: { en: { name: `Catalogue ${cardCount}` } }, count: 1, minimumPlayers: 1 };
    switch (kind) {
        case "item": return { ...base, type: "treasure", subtype: "ptreasure" } as CustomCard;
        case "trinket": return { ...base, type: "loot", trinket: true } as CustomCard;
        case "loot": return { ...base, type: "loot" } as CustomCard;
        case "room": return { ...base, type: "room" } as CustomCard;
        case "monster": return { ...base, type: "monster", subtype: "bmonster", stats: { healthPoints: 4, attackPoints: 1, evasionPoints: 3 }, rewards: soul ? { soul: 1 } : { coin: 1 } } as CustomCard;
        case "event": return { ...base, type: "monster", subtype: "gevent" } as CustomCard;
        case "curse": return { ...base, type: "monster", subtype: "curse" } as CustomCard;
    }
}

/** Parses the abilities as the custom set validation does (strict). Returns the error, if any. */
function parseError(game: Game, kind: CardKind, effectOutcome: string[]): string | undefined {
    try {
        const card = createCardFromJson(-1, -1, customCardToEngineJson("cat", customCard(kind, effectOutcome)) as never);
        game.cardHandler.attachEffectsToCard(card, true, true);
        return undefined;
    } catch (e) {
        return (e as Error).message;
    }
}

function makeCard(game: Game, kind: CardKind, effectOutcome: string[], soul = false): Card {
    const card = game.cardHandler.copyCard(createCardFromJson(-1, -1, customCardToEngineJson("cat", customCard(kind, effectOutcome, soul)) as never));
    game.cardHandler.ensureEffectsAttached(card);
    return card;
}

function quiet<T>(f: () => T): T {
    const log = console.log;
    console.log = () => {};
    try {
        return f();
    } finally {
        console.log = log;
    }
}

/* Running */

interface Trace {
    /** Abilities of the card that went on the stack, with what they were given ("them", "it") as they resolved. */
    resolved: { targets: string[]; error?: string }[];
    /** ¢ gained from the card, by player. */
    gained: Map<Player, number>;
}

const kindOf = (t: unknown): string =>
    t instanceof Player ? "player" : t instanceof Monster ? "monster" : t instanceof DiceRoll ? "dice" : typeof t === "number" ? "number" : typeof t === "string" ? "text" : t === undefined ? "none" : (t as object).constructor?.name ?? typeof t;

/** Follows what `card` does: its abilities resolving, and the ¢ it gives. */
function trace(game: Game, card: Card): Trace {
    const t: Trace = { resolved: [], gained: new Map() };
    const gain = game.gainCoins.bind(game);
    game.gainCoins = ((player: Player, coins: number, source: Card | "gift" | "debug") => {
        if (source === card) t.gained.set(player, (t.gained.get(player) ?? 0) + coins);
        return gain(player, coins, source);
    }) as Game["gainCoins"];
    const resolve = game.actions.resolveStack.bind(game.actions);
    game.actions.resolveStack = async () => {
        const top = game.stack.elements.at(-1);
        const ours = top instanceof EffectOnStack && (top as unknown as { data: EffectData }).data.it === card;
        const targets = ours ? (top as unknown as { data: EffectData }).data.targets.map(kindOf) : [];
        try {
            await resolve();
            if (ours) t.resolved.push({ targets });
        } catch (e) {
            if (ours) t.resolved.push({ targets, error: (e as Error).message });
            throw e;
        }
    };
    return t;
}

async function drain(game: Game): Promise<void> {
    for (let i = 0; i < 60 && !game.stack.isEmpty(); i++)
        await game.actions.resolveStack();
}

function rolls(game: Game, value: number): void {
    game.random = () => (value - 0.5) / 6;
}

async function attack(w: World, target: Monster, roll: number): Promise<void> {
    const { game, p1 } = w;
    game.actions.declareAttack(p1);
    await game.actions.declareAttackOnEntity(p1, target);
    await drain(game);
    rolls(game, roll);
    game.actions.attackRoll(p1);
    await drain(game);
}

const src = (p: Player) => ({ card: p.character, visualEffectBox: undefined });

/* Triggers: how to make each one happen. `card` is the card with the trigger: an item p1 controls, or a monster in slot 0. */

interface Scene { w: World; card: Card; monster: Monster; other: Monster }
type Fire = (s: Scene) => Promise<void>;

/** The value given to each trigger's number, and how to make it happen. */
const FIRES: Record<string, { n?: number[]; fire: Fire; who?: (s: Scene) => Player }> = {
    "start-of-your-turn": { fire: async ({ w }) => { await playUntilTurnOf(w.game, w.p2); await playUntilTurnOf(w.game, w.p1); } },
    "as-your-turn-starts": { fire: async ({ w }) => { await playUntilTurnOf(w.game, w.p2); await playUntilTurnOf(w.game, w.p1); } },
    "end-of-your-turn": { fire: async ({ w }) => playUntilTurnOf(w.game, w.p2) },
    "as-your-turn-ends": { fire: async ({ w }) => playUntilTurnOf(w.game, w.p2) },
    "start-of-each-turn": { fire: async ({ w }) => playUntilTurnOf(w.game, w.p2) },
    "end-of-each-turn": { fire: async ({ w }) => playUntilTurnOf(w.game, w.p2) },
    "end-of-the-turn": { fire: async ({ w }) => playUntilTurnOf(w.game, w.p2) },
    "you-take-damage": { fire: async ({ w }) => { w.game.entityHandler.dealDamage(w.p2, w.p1, src(w.p2), 1); await drain(w.game); } },
    "you-deal-damage": { fire: async ({ w, other }) => { w.game.entityHandler.dealDamage(w.p1, other, src(w.p1), 1); await drain(w.game); } },
    "you-would-deal-damage": { fire: async ({ w, other }) => { w.game.entityHandler.dealDamage(w.p1, other, src(w.p1), 1); await drain(w.game); } },
    "you-deal-combat-damage": { fire: async ({ w, other }) => attack(w, other, 6) },
    "you-deal-combat-damage-to-monster": { fire: async ({ w, other }) => attack(w, other, 6) },
    "you-deal-combat-damage-on-roll": { n: [6], fire: async ({ w, other }) => attack(w, other, 6) },
    "you-take-combat-damage-on-roll": { n: [1], fire: async ({ w, other }) => attack(w, other, 1) },
    "a-monster-takes-damage": { fire: async ({ w, other }) => { w.game.entityHandler.dealDamage(w.p1, other, src(w.p1), 1); await drain(w.game); } },
    "this-takes-damage": { fire: async ({ w, monster }) => { w.game.entityHandler.dealDamage(w.p1, monster, src(w.p1), 1); await drain(w.game); } },
    "this-takes-combat-damage": { fire: async ({ w, monster }) => attack(w, monster, 6) },
    "this-takes-combat-damage-on-roll": { n: [6], fire: async ({ w, monster }) => attack(w, monster, 6) },
    "this-deals-damage": { fire: async ({ w, monster }) => attack(w, monster, 1) },
    "this-deals-combat-damage": { fire: async ({ w, monster }) => attack(w, monster, 1) },
    "this-deals-combat-damage-to-a-player": { fire: async ({ w, monster }) => attack(w, monster, 1), who: ({ w }) => w.p1 },
    "this-deals-damage-to-a-player": { fire: async ({ w, monster }) => attack(w, monster, 1), who: ({ w }) => w.p1 },
    "this-would-take-damage": { fire: async ({ w, monster }) => { w.game.entityHandler.dealDamage(w.p1, monster, src(w.p1), 1); await drain(w.game); }, who: ({ w }) => w.p1 },
    "you-die": { fire: async ({ w }) => { w.game.entityHandler.kill(w.p2, w.p1, src(w.p2)); await drain(w.game); } },
    "you-die-after-penalties": { fire: async ({ w }) => { w.game.entityHandler.kill(w.p2, w.p1, src(w.p2)); await drain(w.game); } },
    "you-die-before-penalties": { fire: async ({ w }) => { w.game.entityHandler.kill(w.p2, w.p1, src(w.p2)); await drain(w.game); } },
    "when-you-die-before-penalties": { fire: async ({ w }) => { w.game.entityHandler.kill(w.p2, w.p1, src(w.p2)); await drain(w.game); } },
    "when-you-die": { fire: async ({ w }) => { w.game.entityHandler.kill(w.p2, w.p1, src(w.p2)); await drain(w.game); } },
    "when-you-would-die": { fire: async ({ w }) => { w.game.entityHandler.kill(w.p2, w.p1, src(w.p2)); await drain(w.game); } },
    "each-time-you-would-die": { fire: async ({ w }) => { w.game.entityHandler.kill(w.p2, w.p1, src(w.p2)); await drain(w.game); } },
    "you-would-die-on-your-turn": { fire: async ({ w }) => { w.game.entityHandler.kill(w.p2, w.p1, src(w.p2)); await drain(w.game); } },
    "a-monster-or-player-dies": { fire: async ({ w, other }) => { w.game.entityHandler.kill(w.p2, other, src(w.p2)); await drain(w.game); } },
    "you-kill-a-monster": { fire: async ({ w, other }) => { w.game.entityHandler.kill(w.p1, other, src(w.p1)); await drain(w.game); } },
    "you-kill-a-player": { fire: async ({ w }) => { w.game.entityHandler.kill(w.p1, w.p2, src(w.p1)); await drain(w.game); } },
    "you-kill-a-monster-or-player": { fire: async ({ w, other }) => { w.game.entityHandler.kill(w.p1, other, src(w.p1)); await drain(w.game); } },
    "first-kill-on-your-turn": { fire: async ({ w, other }) => { w.game.entityHandler.kill(w.p1, other, src(w.p1)); await drain(w.game); } },
    "a-monster-dies": { fire: async ({ w, other }) => { w.game.entityHandler.kill(w.p2, other, src(w.p2)); await drain(w.game); } },
    "another-player-dies": { fire: async ({ w }) => { w.game.entityHandler.kill(w.p3, w.p2, src(w.p3)); await drain(w.game); } },
    "a-player-is-killed-by-another": { fire: async ({ w }) => { w.game.entityHandler.kill(w.p3, w.p2, src(w.p3)); await drain(w.game); } },
    "this-dies": { fire: async ({ w, monster }) => { w.game.entityHandler.kill(w.p1, monster, src(w.p1)); await drain(w.game); } },
    "this-dies-after-rewards": { fire: async ({ w, monster }) => { w.game.entityHandler.kill(w.p1, monster, src(w.p1)); await drain(w.game); } },
    "this-dies-on-roll": { n: [6], fire: async ({ w, monster }) => { monster.setCurrentHealthPoints(1); await attack(w, monster, 6); } },
    "this-kills-a-player": { fire: async ({ w, monster }) => { w.game.entityHandler.dealDamage(monster, w.p2, { card: monster.card, visualEffectBox: undefined }, 99); await drain(w.game); } },
    "you-declare-an-attack": { fire: async ({ w }) => { w.game.actions.declareAttack(w.p1); await drain(w.game); } },
    "you-declare-an-attack-before-choosing": { fire: async ({ w }) => { w.game.actions.declareAttack(w.p1); await drain(w.game); } },
    "you-miss-an-attack-roll": { fire: async ({ w, other }) => attack(w, other, 1) },
    "you-roll-an-attack-roll-of": { n: [2], fire: async ({ w, other }) => attack(w, other, 2) },
    "attack-declared-on-this": { fire: async ({ w, monster }) => { w.game.actions.declareAttack(w.p1); await w.game.actions.declareAttackOnEntity(w.p1, monster); await drain(w.game); } },
    "attacking-player-misses": { fire: async ({ w, monster }) => attack(w, monster, 1) },
    "when-attacking-player-misses": { fire: async ({ w, monster }) => attack(w, monster, 1), who: ({ w }) => w.p1 },
    "when-attacking-player-rolls": { n: [2], fire: async ({ w, monster }) => attack(w, monster, 2), who: ({ w }) => w.p1 },
    "attacking-player-activates-an-item": { fire: async ({ w, monster }) => {
        w.game.actions.declareAttack(w.p1); await w.game.actions.declareAttackOnEntity(w.p1, monster); await drain(w.game); await activate(w, w.p1);
    }, who: ({ w }) => w.p1 },
    "attacking-player-rolls": { n: [2], fire: async ({ w, monster }) => attack(w, monster, 2), who: ({ w }) => w.p1 },
    "attacking-player-rolls-of": { n: [2], fire: async ({ w, monster }) => attack(w, monster, 2), who: ({ w }) => w.p1 },
    "a-player-rolls": { n: [4], fire: async ({ w }) => { rolls(w.game, 4); w.game.rollDice(w.p2, w.p2.character); await drain(w.game); } },
    "a-player-rolls-they": { n: [4], fire: async ({ w }) => { rolls(w.game, 4); w.game.rollDice(w.p2, w.p2.character); await drain(w.game); }, who: ({ w }) => w.p2 },
    "the-active-player-rolls": { n: [4], fire: async ({ w }) => { rolls(w.game, 4); w.game.rollDice(w.p1, w.p1.character); await drain(w.game); } },
    "a-player-would-roll": { n: [4], fire: async ({ w }) => { rolls(w.game, 4); w.game.rollDice(w.p2, w.p2.character); await drain(w.game); } },
    "you-roll-the-same-twice": { fire: async ({ w }) => { rolls(w.game, 3); for (let i = 0; i < 2; i++) { w.game.rollDice(w.p1, w.p1.character); await drain(w.game); } } },
    "a-player-rolls-the-same-twice": { fire: async ({ w }) => { rolls(w.game, 3); for (let i = 0; i < 2; i++) { w.game.rollDice(w.p1, w.p1.character); await drain(w.game); } } },
    "you-activate-an-item": { fire: async ({ w }) => activate(w, w.p1) },
    "a-player-activates-an-item": { fire: async ({ w }) => activate(w, w.p2), who: ({ w }) => w.p2 },
    "you-purchase": { fire: async ({ w }) => { w.game.gainCoins(w.p1, 20, "debug"); w.game.actions.declarePurchase(w.p1); w.game.actions.purchase(w.p1, 0); await drain(w.game); } },
    "you-declare-a-purchase-before-choosing": { fire: async ({ w }) => { w.game.gainCoins(w.p1, 20, "debug"); w.game.actions.declarePurchase(w.p1); await drain(w.game); } },
    "first-coin-gain-on-your-turn": { fire: async ({ w }) => { w.game.gainCoins(w.p1, 3, "debug"); await drain(w.game); } },
    "you-gain-a-soul": { fire: async ({ w }) => { const soul = w.game.decks.monster.getCard((c: MonsterCard) => !c.isEvent && c.soul > 0)!; w.game.cardHandler.addSoul(w.p1, soul); await drain(w.game); } },
    "you-gain-or-purchase-this": { fire: async ({ w, card }) => { w.game.decks.treasure.addTopPosition(card as never); w.game.gainTreasure(w.p1, 1); await drain(w.game); } },
    "enters-play": { fire: async ({ w }) => drain(w.game) },
    "this-reaches-hp": { n: [2], fire: async ({ w, monster }) => { w.game.entityHandler.dealDamage(w.p1, monster, src(w.p1), 2); await drain(w.game); } },
    "nth-counter": { n: [3], fire: async ({ w, card }) => { w.game.cardHandler.addToCounter(w.p1, card, "normal", 3); await drain(w.game); } },
};

async function activate(w: World, player: Player): Promise<void> {
    const item = makeCard(w.game, "item", ["[Tap Effect] Loot 1."]) as ItemCard;
    w.game.cardHandler.addInPlay(player, item);
    await w.game.actions.activateItemAtIndex(player, player.inPlay.indexOf(item));
    await drain(w.game);
}

/**
 * Puts a card with `ability` where its trigger can happen: an item p1 controls, or a monster in slot 0.
 * @param inPlay false: the card stays out of play (the test has it gained).
 */
async function scene(on: "p" | "m", ability: string, inPlay = true): Promise<Scene & { t: Trace }> {
    const w = await makeWorld();
    const kind = on === "p" ? "item" : "monster";
    w.p1.setCurrentHealthPoints(w.p1.healthPoints); // not killed by a monster's combat damage by chance
    const card = makeCard(w.game, kind, [ability]);
    const t = trace(w.game, card);
    if (!inPlay) { /* gained by the test */ }
    else if (on === "p") w.game.cardHandler.addInPlay(w.p1, card as ItemCard);
    else w.game.encounters.forceSetMonsterAtSlot(0, card as MonsterCard);
    await drain(w.game);
    const monster = w.game.monsters.find(m => m.card === card) ?? w.game.monsters[0]!;
    const other = w.game.monsters.find(m => m.card !== card)!;
    return { w, card, monster, other, t };
}

/* Tests */

describe("The catalogue and the parser", () => {
    it("has every text of the parser, or says why not", () => {
        const masked = (text: string) => text.replace(/\{\d+\}/g, "x").replace(/X/g, "x");
        const leaves = new Set(LEAVES.map(l => masked(l.text)));
        const missing = catalogueLabels().map(c => c.label).filter(l => !leaves.has(l) && LEFT_OUT[l] === undefined);
        expect(missing).toEqual([]);
        // ... and nothing the parser doesn't have.
        const labels = new Set(catalogueLabels().map(c => c.label));
        expect(LEAVES.map(l => masked(l.text)).filter(l => !labels.has(l))).toEqual([]);
        expect(new Set(LEAVES.map(l => l.id)).size).toBe(LEAVES.length);
    });

    it("parses every leaf where it says it works", async () => {
        const { game } = await makeWorld();
        const failures: string[] = [];
        const n = (leaf: Leaf) => leaf.slots?.map(([min, max]) => Math.min(max, Math.max(min, 2))) ?? [];
        for (const leaf of ALL_LEAVES) {
            const works = leaf.works.split(" ");
            const tries: [CardKind, AbilityNode][] = [];
            if (leaf.kind === "static") {
                for (const kind of ["item", "monster", "room"] as const)
                    if (works.some(w => w[0] === (kind === "room" ? "o" : CARD_FAMILY[kind]))) tries.push([kind, { kind: "static", id: leaf.id, n: n(leaf) }]);
            } else {
                // "Then, …" continues the effect before it.
                const self: EffectNode = { kind: "leaf", id: leaf.id, n: n(leaf) };
                const after = (first: string, n: number[] = [1]): EffectNode => /^then\b/.test(leaf.text)
                    ? { kind: "sequence", link: "period", parts: [{ kind: "leaf", id: first, n }, self] } : self;
                const effect = after("gain-xc");
                if (works.includes("ps")) tries.push(["item", { kind: "tap", effect }]);
                if (works.includes("pr")) tries.push(["item", { kind: "trigger", id: "end-of-your-turn", effect }], ["item", { kind: "trigger", id: "enters-play", effect }]);
                if (works.includes("ls")) tries.push(["loot", { kind: "play", effect }]);
                if (works.includes("er")) tries.push(["event", { kind: "event", effect }]);
                if (works.includes("mr")) tries.push(["monster", { kind: "trigger", id: "this-dies", effect: after("put-a-counter-on-this", []) }]);
                if (works.includes("tr")) tries.push(["trinket", { kind: "trigger", id: "end-of-your-turn", effect }]);
                // What the effect before it gave ("Flip an eternal item you control if able, then recharge it.").
                for (const first of ONLY_AFTER[leaf.id] ?? []) {
                    const pair: EffectNode = { kind: "sequence", link: "then", parts: [{ kind: "leaf", id: first, n: n(getLeaf(first)!) }, self] };
                    tries.push(["item", { kind: "tap", effect: pair }], ["item", { kind: "tap", effect: { kind: "choose", who: "anotherPlayer", link: "period", effect: pair } }]);
                }
                // A roll's result ("roll again"), an effect that reads its cost ("if 3+ counters were removed").
                tries.push(["item", { kind: "tap", effect: { kind: "roll", results: [{ from: 1, to: 3, effect: self }, { from: 4, to: 6, effect: { kind: "leaf", id: "gain-xc", n: [1] } }] } }]);
                for (const cost of COSTS.filter(c => c.only?.includes(leaf.id)))
                    tries.push(["item", { kind: "tap", cost: { id: cost.id, n: cost.slots?.map(([min]) => min) }, effect: self }]);
                if (works.includes("os")) tries.push(["room", { kind: "paid", cost: { id: "pay-coins", n: [3] }, effect }]);
                if (works.includes("or")) tries.push(["room", { kind: "trigger", id: "start-of-each-turn", effect }]);
            }
            if (CHOICE_LEAVES.has(leaf.id) || NOT_OFFERED[leaf.id]) continue; // the "choose" node: see "Choosing a player"
            // About "them": after a choice (a trigger's referent: see "Triggers").
            if (leaf.needs || REFERS_BACK[leaf.id] === "them") {
                const effect: EffectNode = { kind: "choose", who: "player", link: "then", effect: { kind: "leaf", id: leaf.id, n: n(leaf) } };
                const other: EffectNode = { kind: "choose", who: "playerOrMonster", link: "then", effect: { kind: "leaf", id: leaf.id, n: n(leaf) } };
                for (const e of [effect, other])
                    tries.push(["item", { kind: "tap", effect: e }], ["monster", { kind: "trigger", id: "this-dies", effect: e }]);
                // Under a trigger that gives what it is about: a dice roll, the ¢ being gained, the damage being dealt.
                for (const t of TRIGGERS.filter(t => t.gives && t.on.includes("p") && !t.cards && leaf.needs?.split(" ").includes(`p${t.gives}`)))
                    tries.push(["item", { kind: "trigger", id: t.id, n: t.slots?.map(([min]) => Math.max(min, 4)), effect: { kind: "leaf", id: leaf.id, n: n(leaf) } }]);
            }
            const valid = tries.filter(([kind, ability]) => validateAbility(ability, kind).length === 0);
            if (valid.length === 0) failures.push(`${leaf.id}: no ability accepts it`);
            for (const [kind, ability] of valid) {
                const text = renderAbility(ability);
                const error = quiet(() => parseError(game, kind, [text]));
                if (error) failures.push(`${kind} ${JSON.stringify(text)}: ${error.slice(0, 100)}`);
            }
        }
        expect(failures).toEqual([]);
    });
});

describe("Triggers", () => {
    it("each one has a way to happen in the test", () => {
        expect(TRIGGERS.map(t => t.id).filter(id => FIRES[id] === undefined)).toEqual([]);
    });

    for (const trigger of TRIGGERS) {
        // On an item (the cards a player controls) and on a monster, where the trigger may be. Rooms: see the parse test.
        for (const on of (trigger.on.split("") as ("p" | "m")[]).filter(on => !trigger.cards || trigger.cards.includes(on === "p" ? "item" : "monster"))) {
            it(`${trigger.id} on a ${on === "p" ? "player's card" : "monster"} fires, and gives ${trigger.gives ?? "nothing"}`, async () => {
                const f = FIRES[trigger.id]!;
                // The probe: "gain 1¢" for a player (who may be the one it is about: "they"), else the active player gains it.
                const asPlayer = (trigger.as ?? on) === "p";
                const probe: EffectNode = asPlayer ? { kind: "leaf", id: "gain-xc", n: [1] } : { kind: "leaf", id: "the-active-player-gains-xc", n: [1] };
                const ability: AbilityNode = { kind: "trigger", id: trigger.id, n: f.n, effect: probe };
                expect(validateAbility(ability, on === "p" ? "item" : "monster")).toEqual([]);
                const s = await scene(on, renderAbility(ability), trigger.id !== "you-gain-or-purchase-this");
                s.t.resolved.length = 0; // "when this enters play" already happened
                if (trigger.id === "enters-play") {
                    const s2 = await scene(on, renderAbility(ability));
                    expect(s2.t.resolved.length).toBeGreaterThan(0);
                    expect(s2.t.gained.get(s2.w.p1)).toBe(1);
                    return;
                }
                await f.fire(s);
                expect(s.t.resolved.map(r => r.error).filter(Boolean)).toEqual([]);
                // On the stack, or done at once ("as your turn starts": a replacement effect).
                const total = [...s.t.gained.values()].reduce((a, b) => a + b, 0);
                expect(s.t.resolved.length + total).toBeGreaterThan(0);
                // The controller gains it, or the player the trigger is about ("they"); from a monster, the active player.
                const who = f.who?.(s) ?? (asPlayer && !trigger.as ? s.w.p1 : undefined);
                if (who) expect(s.t.gained.get(who) ?? 0).toBeGreaterThanOrEqual(1);
                else expect(total).toBeGreaterThanOrEqual(1);
                // What it gives its effect, as "them" / "it".
                // "They" is the player it is about (read by parseTheyEffect), not a referent. A replacement ("each time you would deal
                // damage") is done at once, not on the stack: what it gives is checked by the leaves that need it (audit, item+damage).
                const given = new Set(s.t.resolved.flatMap(r => r.targets).filter(k => ["player", "monster", "dice", "Array"].includes(k) && !(trigger.they && k === "player")));
                // The ¢ being gained, the damage being dealt: as [n].
                const expected: Record<Referent, string> = { p: "player", m: "monster", d: "dice", c: "Array", i: "Array" };
                if (s.t.resolved.length > 0) expect([...given]).toEqual(trigger.gives ? [expected[trigger.gives]] : []);
            });
        }
    }
});

/* Souls: "while you control this soul, …" (Delirium). The monster is killed by p1, who gains its soul and the ability. */

/** A monster whose soul has `abilities`, killed by p1: p1 controls its soul. */
async function soulScene(abilities: string[]): Promise<Scene & { t: Trace }> {
    const w = await makeWorld();
    w.p1.setCurrentHealthPoints(w.p1.healthPoints);
    const card = makeCard(w.game, "monster", abilities, true) as MonsterCard;
    const t = trace(w.game, card);
    w.game.encounters.forceSetMonsterAtSlot(0, card);
    await drain(w.game);
    const monster = w.game.monsters.find(m => m.card === card)!;
    w.game.entityHandler.kill(w.p1, monster, src(w.p1));
    await drain(w.game);
    const other = w.game.monsters.find(m => m.card !== card)!;
    return { w, card, monster: other, other, t };
}

/** What p1's state shows, souls aside. */
function playerState(w: World): string {
    const { game, p1 } = w;
    return JSON.stringify({
        atk: game.entityHandler.getAttack(p1), hp: [p1.currentHealthPoints, p1.healthPoints], coins: p1.coins, hand: p1.hand.cards.length,
        loots: p1.remainingLootPlay, temp: p1.temporaryEffects.length, inPlay: p1.inPlay.map(c => [c.slug, c.charged]),
    });
}

describe("Souls", () => {
    const probe: EffectNode = { kind: "leaf", id: "gain-xc", n: [1] };
    const soulOf = (ability: Extract<AbilityNode, { kind: "static" | "trigger" }>): AbilityNode => ({ kind: "soul", ability });

    for (const trigger of TRIGGERS) {
        const ability = soulOf({ kind: "trigger", id: trigger.id, n: FIRES[trigger.id]?.n, effect: probe });
        if (validateAbility(ability, "monster").length > 0) continue;
        it(`"${trigger.id}" from a soul fires for its controller until the soul is lost`, async () => {
            const f = FIRES[trigger.id]!;
            const s = await soulScene([renderAbility(ability)]);
            expect(s.w.p1.souls).toContain(s.card as MonsterCard);
            s.t.resolved.length = 0;
            s.t.gained.clear();
            await f.fire(s);
            expect(s.t.resolved.map(r => r.error).filter(Boolean)).toEqual([]);
            const total = () => [...s.t.gained.values()].reduce((a, b) => a + b, 0);
            const who = f.who?.(s) ?? (trigger.as ? undefined : s.w.p1);
            if (who) expect(s.t.gained.get(who) ?? 0).toBeGreaterThanOrEqual(1);
            else expect(total()).toBeGreaterThanOrEqual(1);
            // Lost before it happens: it doesn't fire (another game: an attack or a purchase is made once a turn).
            const lost = await soulScene([renderAbility(ability)]);
            lost.w.game.cardHandler.removeSoul(lost.w.p1, lost.card as MonsterCard);
            await drain(lost.w.game);
            lost.t.gained.clear();
            await f.fire(lost);
            expect([...lost.t.gained.values()].reduce((a, b) => a + b, 0)).toBe(0);
        });
    }

    it("each lasting ability from a soul is its controller's, and is undone when the soul is lost", async () => {
        const failures: string[] = [];
        let accepted = 0;
        for (const leaf of ALL_LEAVES.filter(l => l.kind === "static")) {
            const ability = soulOf({ kind: "static", id: leaf.id, n: leaf.slots?.map(([min, max]) => Math.min(max, Math.max(min, 2))) });
            if (validateAbility(ability, "monster").length > 0) continue;
            accepted++;
            const text = renderAbility(ability);
            try {
                // The same monster without the ability, killed the same way: what p1 shows without it.
                const control = await soulScene([]);
                const s = await soulScene([text]);
                const card = s.card as MonsterCard;
                if (!s.w.p1.souls.includes(card)) { failures.push(`${text}: the soul wasn't gained`); continue; }
                const errors = s.t.resolved.map(r => r.error).filter(Boolean);
                if (errors.length > 0) { failures.push(`${text}: ${errors[0]}`); continue; }
                const held = card.cleaners.length;
                s.w.game.cardHandler.removeSoul(s.w.p1, card);
                await drain(s.w.game);
                // What it set up is undone, and p1 shows what they would without it.
                if (card.cleaners.length >= held) failures.push(`${text}: nothing was undone as the soul was lost`);
                if (playerState(s.w) !== playerState(control.w)) failures.push(`${text}: p1 isn't back to how they'd be without it`);
            } catch (e) {
                failures.push(`${text}: ${(e as Error).message.slice(0, 120)}`);
            }
        }
        expect(failures).toEqual([]);
        expect(accepted).toBeGreaterThan(100);
    }, 300_000);
});

describe("Costs", () => {
    for (const cost of COSTS) {
        it(`"${cost.text}" is paid before the effect`, async () => {
            const n = cost.slots?.map(([min]) => min);
            const ability: AbilityNode = { kind: "paid", cost: { id: cost.id, n }, effect: { kind: "leaf", id: "gain-xc", n: [1] } };
            expect(validateAbility(ability, "item")).toEqual([]);
            const w = await makeWorld();
            const card = makeCard(w.game, "item", [renderAbility(ability)]) as ItemCard;
            w.game.cardHandler.addInPlay(w.p1, card);
            w.game.cardHandler.addToCounter(w.p1, card, "normal", 10);
            w.game.gainCoins(w.p1, 20, "debug");
            const t = trace(w.game, card);
            const id = card.activeEffectList.find(e => e.index !== "tap")!.index;
            const selectors = card.getEffectTarget(id as number);
            const targets = chooseTargets(selectors, w.p1, card)!;
            await w.game.actions.activateItemAtIndex(w.p1, w.p1.inPlay.indexOf(card), targets, id);
            await drain(w.game);
            expect(t.gained.get(w.p1)).toBe(1);
        });
    }
});

/* Running an ability's effect in the audit's game (scripts/effectAuditWorld.ts): from a player's card, a loot card, an
   event or a monster, its targets chosen as it is activated or as it resolves, with what a trigger gives ("them"). */

function effectText(effect: EffectNode): string {
    const t = renderEffect(effect);
    return /[.)\-:]$/.test(t) ? t : `${t}.`;
}

/** How the ability's effect runs, or null when it isn't run here (a lasting ability; "they …", run by the trigger tests). */
function runnerOf(kind: CardKind, ability: AbilityNode): { text: string; mode: "select" | "resolve"; variant: Variant } | null {
    const named = (name: string): Variant => VARIANTS.find(v => v.name === name)!;
    switch (ability.kind) {
        case "tap":
        case "paid": return { text: effectText(ability.effect), mode: "select", variant: named(kind === "loot" ? "loot" : kind === "room" ? "room" : "item") };
        case "play": return { text: effectText(ability.effect), mode: "select", variant: named("loot") };
        case "event": return { text: effectText(ability.effect), mode: "resolve", variant: named("event") };
        case "static":
        case "entersAsItem":
        case "soul": return null; // see "Souls"
        case "level": return runnerOf(kind, ability.ability);
        case "trigger": {
            const t = getTrigger(ability.id)!;
            if (t.they) return null;
            // From the card it is on (a room, a trinket, a monster), given what the trigger gives ("them", "it").
            const source = (t.as ?? CARD_FAMILY[kind]) === "m" ? "monster" : kind === "room" ? "room" : kind === "trinket" ? "trinket" : "item";
            const referent = t.gives ? ({ p: "player", m: "monster", d: "dice", c: "coins", i: "damage" } as const)[t.gives] : undefined;
            return { text: effectText(ability.effect), mode: "resolve", variant: { name: referent ? `${source}+${referent}` : source, source, referent } };
        }
    }
}

async function runAbility(kind: CardKind, ability: AbilityNode): Promise<RunResult | null> {
    const runner = runnerOf(kind, ability);
    if (!runner) return null;
    return quietAsync(() => runEffect(runner.text, runner.mode, undefined, runner.variant, "last"));
}

async function quietAsync<T>(f: () => Promise<T>): Promise<T> {
    const log = console.log;
    console.log = () => {};
    try {
        return await f();
    } finally {
        console.log = log;
    }
}

const failed = (r: RunResult): string | undefined =>
    !r.parsed ? `not parsed: ${r.error}` : r.error ? `error: ${r.error}` : r.timeout ? "timeout" : r.noTargets ? undefined : !r.ran ? "didn't run" : undefined;

/** Where an effect can be, on each kind of card that runs one. */
const PLACES: [CardKind, (effect: EffectNode) => AbilityNode][] = [
    ["item", effect => ({ kind: "tap", effect })],
    ["item", effect => ({ kind: "trigger", id: "end-of-your-turn", effect })],
    ["loot", effect => ({ kind: "play", effect })],
    ["event", effect => ({ kind: "event", effect })],
    ["monster", effect => ({ kind: "trigger", id: "this-dies", effect })],
];

describe("Choosing a player", () => {
    // Not the leaves about what the effect before them gave (ONLY_AFTER): see "Validation".
    const about = LEAVES.filter(l => (/\b[pm]p\b/.test(l.needs ?? "") || REFERS_BACK[l.id] === "them") && !ONLY_AFTER[l.id]);
    const leaf = (l: Leaf): EffectNode => ({ kind: "leaf", id: l.id, n: l.slots?.map(([min, max]) => Math.min(max, Math.max(min, 2))) });
    const forms: [Chosen, "then" | "period"][] = [["player", "then"], ["player", "period"], ["anotherPlayer", "period"], ["playerOrMonster", "then"], ["playerOrMonster", "period"]];
    /** It changes nothing the test sees even when given a player ("they reveal their hand"): the choice can't be checked by it. */
    const silent = async (l: Leaf, kind: CardKind) => {
        const variant = VARIANTS.find(v => v.name === (kind === "monster" ? "monster+player" : "item+player"))!;
        const r = await quietAsync(() => runEffect(effectText(leaf(l)), "resolve", undefined, variant, "last"));
        return r.changed !== true;
    };
    for (const l of about) {
        it(`"${l.text}" runs after each choice that allows it`, async () => {
            const failures: string[] = [];
            let accepted = 0;
            for (const [kind, place] of PLACES) {
                const other: EffectNode = { kind: "leaf", id: kind === "monster" ? "the-active-player-gains-xc" : "gain-xc", n: [1] };
                const inners: [EffectNode, boolean][] = [
                    [leaf(l), true],
                    [{ kind: "roll", results: [{ from: 1, to: 6, effect: leaf(l) }] }, false],
                    [{ kind: "youMay", effect: leaf(l) }, false],
                    [{ kind: "chooseOne", options: [leaf(l), other] }, false],
                    [{ kind: "sequence", link: "period", parts: [leaf(l), other] }, false],
                    [{ kind: "sequence", link: "then", parts: [leaf(l), other] }, false],
                ];
                for (const [who, link] of forms)
                    for (const [effect, everyForm] of inners) {
                        if (!everyForm && !(who === "player" && link === "then") && who !== "anotherPlayer") continue;
                        const ability = place({ kind: "choose", who, link, effect });
                        if (validateAbility(ability, kind).length > 0) continue;
                        accepted++;
                        const text = renderAbility(ability);
                        const { game } = await makeWorld();
                        const error = quiet(() => parseError(game, kind, [text]));
                        if (error) { failures.push(`${kind} ${JSON.stringify(text)}: ${error.slice(0, 100)}`); continue; }
                        const r = (await runAbility(kind, ability))!;
                        const why = failed(r) ?? (r.noTargets ? "no targets" : r.changed || await silent(l, kind) ? undefined : "changed nothing");
                        if (why) failures.push(`${kind} ${JSON.stringify(text)}: ${why}`);
                    }
            }
            expect(failures).toEqual([]);
            expect(accepted).toBeGreaterThan(0);
        }, 120_000);
    }
});

describe("Random abilities", () => {
    // Abilities built at random, kept when the catalogue accepts them: each must parse on its card, and run.
    function random(seed: number): () => number {
        let s = seed >>> 0;
        return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    }
    const pick = <T,>(r: () => number, a: readonly T[]): T => a[Math.floor(r() * a.length)]!;
    const numbers = (r: () => number, slots?: readonly (readonly [number, number, string])[]) =>
        slots?.map(([min, max]) => min + Math.floor(r() * (Math.min(max, min + 3) - min + 1)));
    const actions = LEAVES.filter(l => l.kind !== "static" && !CHOICE_LEAVES.has(l.id));
    const aboutThem = actions.filter(l => /\b[pm]p\b/.test(l.needs ?? "") || REFERS_BACK[l.id] === "them");
    const statics = ALL_LEAVES.filter(l => l.kind === "static");
    const rolledByActivePlayer = actions.filter(l => l.works.split(" ").includes("ma"));
    const leafOf = (r: () => number, pool = actions): EffectNode => { const l = pick(r, pool); return { kind: "leaf", id: l.id, n: numbers(r, l.slots) }; };
    const linkOf = (r: () => number) => r() < 0.5 ? "then" as const : "period" as const;
    /** A line of "choose one-" or a roll: an effect, sometimes two or three one after the other, or this card becoming an item. */
    const lineOf = (r: () => number): EffectNode => { const x = r(); return x < 0.72 ? leafOf(r) : x < 0.97 ? sequenceOf(r) : becomesItemOf(r); };
    /** "At the end of the turn, A", "till end of turn, each time …, A", "if a non-active player died, A": all that follows. */
    function heldOf(r: () => number): EffectNode {
        const effect = r() < 0.7 ? leafOf(r) : sequenceOf(r);
        const x = r();
        if (x < 0.4) return { kind: "atEndOfTurn", ...(r() < 0.3 ? { played: true } : {}), effect };
        if (x < 0.7) { const a = 1 + Math.floor(r() * 5); return { kind: "tillEndOfTurn", n: [a, a + 1 + Math.floor(r() * (6 - a))], effect }; }
        return { kind: "condition", id: "a-non-active-player-died", effect };
    }
    /** "This becomes an item with "…"", with a lasting ability, a trigger, a ↷ or a $ ability. */
    function becomesItemOf(r: () => number): EffectNode {
        const s = pick(r, statics);
        const ability: AbilityNode = pick(r, [
            { kind: "static", id: s.id, n: numbers(r, s.slots) },
            { kind: "trigger", id: pick(r, TRIGGERS).id, effect: leafOf(r) },
            { kind: "tap", effect: leafOf(r) },
            { kind: "paid", cost: { id: "pay-coins", n: [1] }, effect: leafOf(r) },
        ] as AbilityNode[]);
        if (ability.kind === "trigger") ability.n = getTrigger(ability.id)!.slots?.map(([min]) => min);
        const card = pick(r, ["loot", "event", "monster"] as const);
        return { kind: "becomesItem", card, ability, ...(card === "monster" && r() < 0.3 ? { it: true } : {}) };
    }
    /** Effects one after the other: "A, then B", "A. B", "A and B"; the last sometimes two joined another way ("A. B, then C"). */
    function sequenceOf(r: () => number): EffectNode {
        const outer = r() < 0.2 ? "and" as const : linkOf(r);
        if (outer === "and") return { kind: "sequence", link: "and", parts: [leafOf(r), leafOf(r)] };
        const inner = r() < 0.3 ? "and" as const : outer === "then" ? "period" as const : "then" as const;
        const last: EffectNode = r() < 0.3 ? { kind: "sequence", link: inner, parts: [leafOf(r), leafOf(r)] } : r() < 0.15 ? heldOf(r) : leafOf(r);
        return { kind: "sequence", link: outer, parts: [leafOf(r), last] };
    }
    function effectOf(r: () => number): EffectNode {
        const x = r();
        if (x < 0.3) return leafOf(r);
        if (x < 0.4) return { kind: "youMay", effect: leafOf(r) };
        if (x < 0.5) return { kind: "chooseOne", options: [lineOf(r), lineOf(r)] };
        if (x < 0.6) {
            const cut = 1 + Math.floor(r() * 5);
            // Sometimes made by the active player, as a monster has it ("the active player rolls-"): single effects.
            if (r() < 0.3) return { kind: "roll", by: "activePlayer", results: [{ from: 1, to: cut, effect: leafOf(r, rolledByActivePlayer) }, { from: cut + 1, to: 6, effect: leafOf(r, rolledByActivePlayer) }] };
            // Sometimes rolled 2 or 3 times ("roll 3 times-").
            const times = r() < 0.2 ? 2 + Math.floor(r() * 2) : undefined;
            return { kind: "roll", ...(times ? { times } : {}), results: [{ from: 1, to: cut, effect: lineOf(r) }, { from: cut + 1, to: 6, effect: lineOf(r) }] };
        }
        if (x < 0.72) return sequenceOf(r);
        if (x < 0.84) {
            const second = r() < 0.7 ? leafOf(r) : sequenceOf(r);
            return r() < 0.5
                ? { kind: "conditional", link: "ifYouDo", first: leafOf(r), second }
                : { kind: "conditional", link: "otherwise", first: { kind: "youMay", effect: leafOf(r) }, second };
        }
        if (x < 0.9) return heldOf(r);
        if (x < 0.93) return becomesItemOf(r);
        const who = pick(r, ["player", "anotherPlayer", "playerOrMonster"] as const);
        const link = who === "anotherPlayer" ? "period" : pick(r, ["then", "period"] as const);
        // Sometimes done by the chosen player: "Choose another player. They gain 5¢."
        if (who !== "playerOrMonster" && r() < 0.3) return { kind: "choose", who, link, effect: leafOf(r), they: true };
        const effect: EffectNode = r() < 0.7 ? leafOf(r, aboutThem)
            : { kind: "roll", results: [{ from: 1, to: 3, effect: leafOf(r, aboutThem) }, { from: 4, to: 6, effect: leafOf(r) }] };
        return { kind: "choose", who, link, effect };
    }
    function abilityOf(r: () => number, kind: CardKind): AbilityNode {
        const cost = () => { const c = pick(r, COSTS); return { id: c.id, n: c.slots?.map(([min]) => min) }; };
        switch (pick(r, CARD_ABILITIES[kind])) {
            case "tap": return r() < 0.3 ? { kind: "tap", cost: cost(), effect: effectOf(r) } : { kind: "tap", effect: effectOf(r) };
            case "paid": return { kind: "paid", cost: cost(), effect: effectOf(r) };
            case "play": return { kind: "play", effect: effectOf(r) };
            case "event": return { kind: "event", effect: effectOf(r) };
            case "static": { const l = pick(r, statics); return { kind: "static", id: l.id, n: numbers(r, l.slots) }; }
            case "trigger": {
                const t = pick(r, TRIGGERS);
                return { kind: "trigger", id: t.id, n: t.slots?.map(([min, max]) => min + Math.floor(r() * (max - min + 1))), effect: effectOf(r) };
            }
            case "level": {
                // A lasting ability or a trigger from that level on.
                const ability = abilityOf(r, kind);
                return ability.kind === "static" || ability.kind === "trigger" ? { kind: "level", level: 1 + Math.floor(r() * 10), ability } : ability;
            }
            case "entersAsItem": return { kind: "entersAsItem" };
            case "soul": {
                // What the soul's controller has: a lasting ability or a trigger, as on an item.
                const ability = abilityOf(r, "item");
                return ability.kind === "static" || ability.kind === "trigger" ? { kind: "soul", ability } : ability;
            }
        }
    }

    const PER_KIND = 80;
    for (const kind of Object.keys(CARD_ABILITIES) as CardKind[]) {
        it(`${PER_KIND} random abilities of a ${kind} card parse and run`, async () => {
            const r = random(kind.length * 7919 + kind.charCodeAt(0) + Number(process.env.CATALOGUE_FUZZ_SEED ?? 0)); // another seed: CATALOGUE_FUZZ_SEED=n
            const { game } = await makeWorld();
            const failures: string[] = [];
            const seen = new Set<string>();
            for (let tries = 0; seen.size < PER_KIND && tries < 50_000; tries++) {
                const ability = abilityOf(r, kind);
                if (validateAbility(ability, kind).length > 0) continue;
                const text = renderAbility(ability);
                if (seen.has(text)) continue;
                seen.add(text);
                const error = quiet(() => parseError(game, kind, [text]));
                if (error) { failures.push(`${JSON.stringify(text)}: ${error.slice(0, 100)}`); continue; }
                const run = await runAbility(kind, ability);
                if (process.env.CATALOGUE_FUZZ_PRINT) console.log( // CATALOGUE_FUZZ_PRINT=1: each ability and how its run went
kind, JSON.stringify(text), run ? `ran=${run.ran} changed=${run.changed} noTargets=${run.noTargets ?? false} error=${run.error ?? ""}` : "not run");
                const why = run && failed(run);
                if (why) failures.push(`${JSON.stringify(text)}: ${why}`);
            }
            expect(failures).toEqual([]);
            expect(seen.size).toBe(PER_KIND);
        }, 300_000);
    }
});

describe("Validation", () => {
    const leaf = (id: string, n?: number[]): EffectNode => ({ kind: "leaf", id, n });
    const issues = (a: AbilityNode, kind: CardKind = "item") => validateAbility(a, kind).map(i => i.message);

    it("accepts a simple ↷ ability and renders it as an official card would be written", () => {
        const a: AbilityNode = { kind: "tap", effect: leaf("deal-x-damage-to-a-monster", [1]) };
        expect(issues(a)).toEqual([]);
        expect(renderAbility(a)).toBe("[Tap Effect] Deal 1 damage to a monster.");
    });

    it("renders logic as the parser reads it", () => {
        const a: AbilityNode = {
            kind: "trigger", id: "a-player-rolls", n: [6], effect: {
                kind: "conditional", link: "otherwise",
                first: { kind: "youMay", effect: leaf("loot-x", [1]) },
                second: leaf("gain-xc", [2]),
            },
        };
        expect(issues(a)).toEqual([]);
        expect(renderAbility(a)).toBe("Each time a player rolls a 6, you may loot 1. Otherwise, gain 2¢.");
        const roll: AbilityNode = { kind: "tap", effect: { kind: "roll", results: [{ from: 1, to: 3, effect: leaf("gain-xc", [1]) }, { from: 4, to: 6, effect: leaf("loot-x", [1]) }] } };
        expect(renderAbility(roll)).toBe("[Tap Effect] Roll-\n1-3: Gain 1¢.\n4-6: Loot 1.");
        const paid: AbilityNode = { kind: "paid", cost: { id: "pay-coins", n: [3] }, effect: { kind: "chooseOne", options: [leaf("loot-x", [1]), leaf("gain-xc", [2])] } };
        expect(renderAbility(paid)).toBe("[Paid Effect] Pay 3¢:\nChoose one-\nLoot 1.\nGain 2¢.");
    });

    it("refuses what the engine would run wrong", () => {
        const statics = LEAVES.find(l => l.kind === "static" && l.works.includes("p"))!;
        expect(issues({ kind: "tap", effect: leaf(statics.id, statics.slots?.map(s => s[0])) })).toContain("A passive ability (always on): write it alone, without \"[Tap Effect]\", a trigger or another effect before it.");
        expect(issues({ kind: "tap", effect: leaf("steal-xc-from-them", [1]) })[0]).toContain("Needs to know who");
        expect(issues({ kind: "tap", effect: leaf("gain-xc", [99]) })).toContain("Must be between 1 and 30.");
        expect(issues({ kind: "tap", effect: { kind: "sequence", link: "then", parts: [{ kind: "youMay", effect: leaf("loot-x", [1]) }, leaf("gain-xc", [1])] } })[0]).toContain("You may");
        expect(issues({ kind: "tap", effect: { kind: "sequence", link: "then", parts: [{ kind: "roll", results: [{ from: 1, to: 6, effect: leaf("loot-x", [1]) }] }, leaf("gain-xc", [1])] } })[0]).toContain("put it last");
        expect(issues({ kind: "trigger", id: "this-dies", effect: leaf("loot-x", [1]) })).toContain("Only a monster dies: this trigger doesn't fit an item.");
        expect(issues({ kind: "tap", effect: leaf("loot-x", [1]) }, "monster")).toContain("A monster card can't have this kind of ability.");
        // Passive abilities say what "this" does, or who "you" is: on a card where it fits.
        expect(issues({ kind: "static", id: "when-this-dies-the-player-that-killed-it-discards-their-hand" }, "item")).toEqual(["Says what \"this\" does, which only fits a monster."]);
        expect(issues({ kind: "static", id: "when-this-dies-the-player-that-killed-it-discards-their-hand" }, "monster")).toEqual([]);
        expect(issues({ kind: "static", id: "you-may-attack-an-additional-time-on-your-turn" }, "monster")).toEqual(["On a monster, \"you\" would be the monster: say who it is about (\"the active player …\")."]);
        expect(issues({ kind: "trigger", id: "this-dies", effect: leaf("gain-xc", [1]) }, "monster")).toContain("On a monster, an effect says who does it (\"the active player gains 3¢\"): the monster itself doesn't.");
    });

    it("says who \"them\" is with a choice, as official cards do", () => {
        const betrayal: AbilityNode = { kind: "event", effect: { kind: "choose", who: "anotherPlayer", link: "period", effect: { kind: "roll", results: [
            { from: 1, to: 2, effect: leaf("steal-xc-from-them", [5]) },
            { from: 3, to: 6, effect: leaf("steal-a-loot-card-from-them-at-random") },
        ] } } };
        expect(issues(betrayal, "event")).toEqual([]);
        expect(renderAbility(betrayal)).toBe("Choose another player. Roll-\n1-2: Steal 5¢ from them.\n3-6: Steal a loot card from them at random.");
        const penny: AbilityNode = { kind: "tap", effect: { kind: "choose", who: "player", link: "then", effect: leaf("that-player-loses-all-c") } };
        expect(issues(penny)).toEqual([]);
        expect(renderAbility(penny)).toBe("[Tap Effect] Choose a player, then that player loses all ¢.");
        // The choice alone, a choice nothing is about, "that player" for a monster, a ", then" after a period.
        expect(issues({ kind: "tap", effect: leaf("choose-a-player") })[0]).toContain("Say what happens");
        expect(issues({ kind: "tap", effect: { kind: "choose", who: "player", link: "then", effect: leaf("gain-xc", [1]) } })).toContain("Say what happens to the chosen player (\"them\", \"that player\").");
        expect(issues({ kind: "tap", effect: { kind: "choose", who: "playerOrMonster", link: "then", effect: leaf("that-player-dies") } })).toContain("Says \"that player\": the chosen one may be a monster.");
        expect(issues({ kind: "tap", effect: { kind: "choose", who: "player", link: "period", effect: leaf("they-give-you-half-of-their-c-and-loot-cards-rounded-down-then-g") } })[0]).toContain("Says \", then\"");
        expect(issues({ kind: "tap", effect: { kind: "choose", who: "anotherPlayer", link: "then", effect: leaf("steal-xc-from-them", [1]) } })).toContain("\"Choose another player\" is followed by a new sentence.");
    });

    it("reads the chosen player next, not a count an earlier effect left (\"put a shop item into discard\")", async () => {
        const event: AbilityNode = { kind: "event", effect: { kind: "conditional", link: "ifYouDo", first: leaf("put-a-shop-item-into-discard"),
            second: leaf("choose-a-player-they-take-x-damage-put-this-in-the-monster-deck", [3, 1]) } };
        expect(issues(event, "event")).toEqual([]);
        const run = await runAbility("event", event);
        expect(run!.error).toBeUndefined();
        expect(failed(run!)).toBeFalsy();
    });

    it("has the chosen player do it, as Charmed monsters do", () => {
        const charmed: AbilityNode = { kind: "trigger", id: "this-dies-after-rewards", effect: { kind: "choose", who: "anotherPlayer", link: "period", they: true, effect: leaf("gain-xc", [5]) } };
        expect(issues(charmed, "monster")).toEqual([]);
        expect(renderAbility(charmed)).toBe("When this dies, after gaining rewards, choose another player. They gain 5¢.");
        // "They" doesn't say "you", and a monster isn't "they".
        expect(issues({ kind: "tap", effect: { kind: "choose", who: "anotherPlayer", link: "period", they: true, effect: leaf("put-a-card-from-your-hand-on-top-of-the-loot-deck") } })).toContain("Says \"you\" or \"your\": doesn't read after \"they\".");
        expect(issues({ kind: "tap", effect: { kind: "choose", who: "playerOrMonster", link: "then", they: true, effect: leaf("loot-x", [1]) } })).toContain("\"They\" is a player: choose a player.");
    });

    it("doesn't have a monster roll, decide or pick an option: the active player rolls", () => {
        const roll: EffectNode = { kind: "roll", results: [{ from: 1, to: 6, effect: leaf("the-active-player-gains-xc", [1]) }] };
        expect(issues({ kind: "trigger", id: "this-dies", effect: roll }, "monster")[0]).toContain("A monster doesn't roll");
        const rolled: AbilityNode = { kind: "trigger", id: "this-dies", effect: { kind: "roll", by: "activePlayer", results: [
            { from: 1, to: 3, effect: leaf("the-active-player-gains-xc", [1]) },
            { from: 4, to: 6, effect: leaf("the-active-player-discards-a-loot-card") },
        ] } };
        expect(issues(rolled, "monster")).toEqual([]);
        expect(renderAbility(rolled)).toBe("When this dies, the active player rolls-\n1-3: The active player gains 1¢.\n4-6: The active player discards a loot card.");
        // At the start of each turn, a monster's ability is for the active player: they roll.
        expect(issues({ kind: "trigger", id: "start-of-each-turn", effect: { kind: "roll", results: [{ from: 1, to: 6, effect: leaf("gain-xc", [1]) }] } }, "monster")).toEqual([]);
    });

    it("has the active player roll at the start of each turn, as Evis does, and it runs", async () => {
        const evis: AbilityNode = { kind: "trigger", id: "start-of-each-turn", effect: { kind: "roll", by: "activePlayer", results: [
            { from: 1, to: 2, effect: leaf("put-a-gut-counter-on-the-active-player") },
        ] } };
        expect(issues(evis, "monster")).toEqual([]);
        expect(renderAbility(evis)).toBe("At the start of each turn, the active player rolls-\n1-2: Put a gut counter on the active player.");
        // On a player's card (or a room), "you" roll.
        expect(issues(evis, "room")).toContain("On a player's card, the roll is theirs: \"roll-\".");
        const { game } = await makeWorld();
        expect(quiet(() => parseError(game, "monster", [renderAbility(evis)]))).toBeUndefined();
        const run = await quietAsync(() => runEffect(renderAbility(evis).slice("At the start of each turn, ".length), "resolve", undefined, VARIANTS.find(v => v.name === "item")!, "last"));
        expect(failed(run)).toBeFalsy();
    });

    it("puts a room into discard, as Beggar does: checked and run from a room in play", async () => {
        const beggar: AbilityNode = { kind: "paid", cost: { id: "pay-coins", n: [3] }, effect: { kind: "roll", results: [
            { from: 1, to: 5, effect: leaf("gain-xc", [2]) },
            { from: 6, to: 6, effect: { kind: "sequence", link: "period", parts: [leaf("gain-x-treasure", [1]), leaf("put-this-into-discard")] } },
        ] } };
        expect(issues(beggar, "room")).toEqual([]);
        expect(renderAbility(beggar)).toBe("[Paid Effect] Pay 3¢:\nRoll-\n1-5: Gain 2¢.\n6: Gain 1 treasure. Put this into discard.");
        // An item is destroyed, not put into discard.
        expect(issues(beggar, "item")).toContain("Doesn't work on an item.");
        const discard: AbilityNode = { kind: "paid", cost: { id: "pay-coins", n: [3] }, effect: { kind: "sequence", link: "period", parts: [leaf("gain-x-treasure", [1]), leaf("put-this-into-discard")] } };
        expect(issues(discard, "room")).toEqual([]);
        const run = await runAbility("room", discard);
        expect(run).not.toBeNull();
        expect(failed(run!)).toBeFalsy();
        expect(run!.changed).toBe(true);
    });

    it("says \"it\" only when the text says what it is", () => {
        const gains = leaf("it-gains-x-atk-till-end-of-turn", [1]);
        const dark: AbilityNode = { kind: "trigger", id: "this-takes-damage", effect: gains };
        expect(issues(dark, "monster")).toEqual([]);
        expect(renderAbility(dark)).toBe("Each time this takes damage, it gains +1 [atk] till end of turn.");
        expect(issues({ kind: "tap", effect: gains })[0]).toContain("Says \"it\"");
        expect(issues({ kind: "trigger", id: "a-monster-dies", effect: gains }, "monster")[0]).toContain("Says \"it\"");
        expect(issues({ kind: "trigger", id: "enters-play", effect: leaf("put-a-counter-on-it") })).toEqual([]);
        expect(issues({ kind: "tap", effect: leaf("you-and-that-player-each-gain-x-treasure", [1]) })[0]).toContain("choose a player first");
        expect(issues({ kind: "tap", effect: leaf("then-if-this-has-x-counters-it-becomes-a-soul-and-loses-all-abil", [6]) })[0]).toContain("Starts with \"then\"");
    });

    /** Renders, parses on its card, and runs where the audit's game can run it. */
    async function builds(kind: CardKind, ability: AbilityNode, text: string): Promise<void> {
        expect(issues(ability, kind)).toEqual([]);
        expect(renderAbility(ability)).toBe(text);
        const { game } = await makeWorld();
        expect(quiet(() => parseError(game, kind, [text]))).toBeUndefined();
        const run = await runAbility(kind, ability);
        if (run) expect(failed(run)).toBeFalsy();
    }

    it("joins two effects with \"and\" as the parser reads them (\"A if you do, B\")", async () => {
        await builds("item", { kind: "tap", effect: { kind: "sequence", link: "and", parts: [leaf("loot-x", [1]), leaf("discard-a-loot-card")] } }, "[Tap Effect] Loot 1 and discard a loot card.");
        // After "A, then": "Gain 1¢, then loot 1 and discard a loot card."
        await builds("item", { kind: "tap", effect: { kind: "sequence", link: "then", parts: [leaf("gain-xc", [1]), { kind: "sequence", link: "and", parts: [leaf("loot-x", [1]), leaf("discard-a-loot-card")] }] } },
            "[Tap Effect] Gain 1¢, then loot 1 and discard a loot card.");
        // Each side a single effect in one sentence.
        expect(issues({ kind: "tap", effect: { kind: "sequence", link: "and", parts: [leaf("loot-x", [1]), { kind: "sequence", link: "then", parts: [leaf("gain-xc", [1]), leaf("loot-x", [1])] }] } })).toContain("Joined with \"and\": a single effect.");
        expect(issues({ kind: "tap", effect: { kind: "sequence", link: "and", parts: [leaf("this-becomes-a-soul-gain-it"), leaf("loot-x", [1])] } }, "loot")).toContain("Has several sentences or lines: can't be joined with \"and\".");
    });

    it("rolls several times, as QWOP does", async () => {
        const qwop: AbilityNode = { kind: "tap", effect: { kind: "roll", times: 3, results: [{ from: 1, to: 3, effect: leaf("gain-xc", [1]) }, { from: 4, to: 6, effect: leaf("loot-x", [1]) }] } };
        await builds("item", qwop, "[Tap Effect] Roll 3 times-\n1-3: Gain 1¢.\n4-6: Loot 1.");
        expect(issues({ kind: "tap", effect: { kind: "roll", times: 4, results: [{ from: 1, to: 6, effect: leaf("gain-xc", [1]) }] } })).toContain("Rolled 2 or 3 times.");
    });

    it("has abilities from a level on, on a card that levels up", async () => {
        const level: AbilityNode = { kind: "level", level: 4, ability: { kind: "static", id: "you-have-x-hp-and-x-atk", n: [1, 1] } };
        const levelsUp: AbilityNode = { kind: "trigger", id: "you-kill-a-monster", effect: leaf("this-levels-up") };
        expect(issues(level)).toEqual([]);
        expect(renderAbility(level)).toBe("[LV4 Effect] You have +1 [hp] and +1 [atk].");
        expect(validateCard([level], "item").map(i => i.message)[0]).toContain("Has a level");
        expect(validateCard([levelsUp, level], "item")).toEqual([]);
        const { game } = await makeWorld();
        expect(quiet(() => parseError(game, "item", [renderAbility(levelsUp), renderAbility(level)]))).toBeUndefined();
        expect(issues({ kind: "level", level: 31, ability: { kind: "static", id: "you-have-x-hp-and-x-atk", n: [1, 1] } })).toContain("A level from 1 to 30.");
        expect(issues(level, "loot")).toContain("A loot card can't have this kind of ability.");
    });

    it("writes \"you\" as \"they\" after a choice's \"they\", and \"they may\" after a trigger's", async () => {
        const choose: AbilityNode = { kind: "tap", effect: { kind: "choose", who: "anotherPlayer", link: "period", they: true, effect: leaf("recharge-an-item-you-control") } };
        expect(issues(choose)).toEqual([]);
        expect(renderAbility(choose)).toBe("[Tap Effect] Choose another player. They recharge an item they control.");
        const { game } = await makeWorld();
        expect(quiet(() => parseError(game, "item", [renderAbility(choose)]))).toBeUndefined();
        const theyMay: AbilityNode = { kind: "trigger", id: "a-player-rolls-they", n: [2], effect: { kind: "youMay", effect: leaf("recharge-an-item") } };
        expect(issues(theyMay)).toEqual([]);
        expect(renderAbility(theyMay)).toBe("Each time a player rolls a 2, they may recharge an item.");
        expect(quiet(() => parseError(game, "item", [renderAbility(theyMay)]))).toBeUndefined();
        // Only where the parser reads "they may".
        expect(issues({ kind: "trigger", id: "a-player-activates-an-item", effect: { kind: "youMay", effect: leaf("recharge-an-item") } })[0]).toContain("You may");
    });

    it("has a room or item attacked only with \"This room can be attacked.\" and its stats, as Gus is", async () => {
        const attackable: AbilityNode = { kind: "static", id: "this-room-can-be-attacked" };
        const declared: AbilityNode = { kind: "trigger", id: "attack-declared-on-this", effect: leaf("gain-xc", [1]) };
        expect(issues(attackable, "room")).toEqual([]);
        expect(issues(attackable, "item")[0]).toBe("Doesn't work on an item.");
        expect(validateCard([declared], "room").map(i => i.message)[0]).toContain("This room can be attacked.");
        expect(validateCard([attackable, declared], "room")).toEqual([]);
        // With its stats, the engine makes it attackable as it enters play.
        const { game } = await makeWorld("audit", true);
        const room = (stats?: object) => game.cardHandler.copyCard(createCardFromJson(-1, -1, customCardToEngineJson("cat", {
            ...customCard("room", [renderAbility(attackable), renderAbility(declared)]), ...(stats ? { stats, rewards: { soul: 1 } } : {}),
        } as CustomCard) as never));
        const gus = room({ healthPoints: 9, attackPoints: 1, evasionPoints: 3 }) as RoomCard;
        quiet(() => game.rooms!.forceRoomAtSlot(0, gus));
        await drain(game);
        expect(game.rooms!.activeRooms).toContain(gus);
        expect((gus.entity as { attackable?: boolean } | undefined)?.attackable).toBe(true);
        // Without, it can't be (customCards.ts refuses such a card).
        const plain = room() as RoomCard;
        quiet(() => game.rooms!.forceRoomAtSlot(0, plain));
        await drain(game);
        expect(plain.entity).toBeUndefined();
    });

    it("has effects that only make sense after another one, or as a roll's result, where official cards have them", () => {
        const quote: AbilityNode = { kind: "tap", effect: { kind: "sequence", link: "then", parts: [leaf("flip-an-eternal-item-you-control-if-able"), leaf("recharge-it")] } };
        expect(issues(quote)).toEqual([]);
        expect(renderAbility(quote)).toBe("[Tap Effect] Flip an eternal item you control if able, then recharge it.");
        expect(issues({ kind: "tap", effect: leaf("recharge-it") })[0]).toContain("write it right after \"flip an eternal item you control if able\", joined with \", then\"");
        const admiration: AbilityNode = { kind: "tap", effect: { kind: "choose", who: "anotherPlayer", link: "period", effect: { kind: "sequence", link: "then", parts: [
            leaf("they-give-you-a-loot-card-reveal-it"), leaf("you-must-play-that-loot-card-if-able-this-doesn-t-use-a-loot-pla")] } } };
        expect(issues(admiration)).toEqual([]);
        expect(renderAbility(admiration)).toBe("[Tap Effect] Choose another player. They give you a loot card. Reveal it, then you must play that loot card if able. This doesn't use a loot play.");
        const water: AbilityNode = { kind: "tap", effect: { kind: "roll", results: [{ from: 1, to: 3, effect: leaf("roll-again") }, { from: 4, to: 6, effect: leaf("gain-xc", [1]) }] } };
        expect(issues(water)).toEqual([]);
        expect(issues({ kind: "tap", effect: leaf("roll-again") })).toContain("Only as a roll's result.");
        expect(issues({ kind: "tap", effect: { kind: "roll", results: [{ from: 1, to: 6, effect: leaf("roll-again") }] } })).toContain("Some face must not roll again.");
        // "Loot 1. If 3+ counters were removed, …" reads its cost.
        const jar: AbilityNode = { kind: "tap", cost: { id: "remove-counters-or-more", n: [1] }, effect: leaf("loot-x-if-x-counters-were-removed-deal-x-damage-to-a-monster-ins", [1, 3, 1]) };
        expect(issues(jar)).toEqual([]);
        expect(issues({ ...jar, cost: { id: "pay-coins", n: [1] } })[0]).toContain("Uses what its cost did");
        // "This becomes a soul" on an item: once destroyed.
        const pandora: AbilityNode = { kind: "tap", effect: { kind: "conditional", link: "ifYouDo", first: leaf("destroy-this"), second: { kind: "roll", results: [{ from: 1, to: 6, effect: leaf("this-becomes-a-soul-gain-it") }] } } };
        expect(issues(pandora)).toEqual([]);
        expect(issues({ kind: "tap", effect: leaf("this-becomes-a-soul-gain-it") })[0]).toContain("only once it is destroyed");
        // A monster's attack is cancelled whoever "you" is (Peeper); Lil Hunter's slots expand as it enters play.
        expect(issues({ kind: "trigger", id: "when-attacking-player-misses", effect: leaf("cancel-the-attack") }, "monster")).toEqual([]);
        expect(issues({ kind: "trigger", id: "enters-play", effect: leaf("expand-monster-slots-by-x", [1]) }, "monster")).toEqual([]);
    });

    /** Puts a custom item with `text` in p1's play area and activates its ↷ ability. */
    async function activated(w: World, text: string): Promise<{ item: ItemCard; t: Trace }> {
        const item = makeCard(w.game, "item", [text]) as ItemCard;
        const t = trace(w.game, item);
        w.game.cardHandler.addInPlay(w.p1, item);
        // Its targets chosen on activation: the first of each.
        await w.game.actions.activateItemAtIndex(w.p1, w.p1.inPlay.indexOf(item), chooseTargets(item.getEffectTarget("tap"), w.p1, item) ?? []);
        await drain(w.game);
        return { item, t };
    }
    const gain = (n: number) => leaf("gain-xc", [n]);

    it("has an item's ↷ ability make something happen at the end of the turn, once (Plan C)", async () => {
        const ability: AbilityNode = { kind: "tap", effect: { kind: "atEndOfTurn", effect: gain(3) } };
        expect(issues(ability)).toEqual([]);
        expect(renderAbility(ability)).toBe("[Tap Effect] At the end of the turn, gain 3¢.");
        const w = await makeWorld();
        const { t } = await activated(w, renderAbility(ability));
        expect(t.gained.get(w.p1) ?? 0).toBe(0);
        await playUntilTurnOf(w.game, w.p2);
        expect(t.gained.get(w.p1)).toBe(3);
        await playUntilTurnOf(w.game, w.p3);
        expect(t.gained.get(w.p1)).toBe(3);
    });

    it("has a loot card make something happen at the end of the turn it was played (Murder)", async () => {
        const ability: AbilityNode = { kind: "play", effect: { kind: "atEndOfTurn", played: true, effect: gain(3) } };
        expect(issues(ability, "loot")).toEqual([]);
        expect(renderAbility(ability)).toBe("At the end of the turn this was played, gain 3¢.");
        const w = await makeWorld();
        const loot = makeCard(w.game, "loot", [renderAbility(ability)]) as LootCard;
        const t = trace(w.game, loot);
        w.game.cardHandler.addCardToHand(w.p1, loot);
        await w.game.actions.playCard(w.p1, w.p1.hand.cards.indexOf(loot), []);
        await drain(w.game);
        expect(t.gained.get(w.p1) ?? 0).toBe(0);
        await playUntilTurnOf(w.game, w.p2);
        expect(t.gained.get(w.p1)).toBe(3);
    });

    it("has an effect happen each time a player rolls an attack roll of two results, till end of turn (Lemon Mishap)", async () => {
        const ability: AbilityNode = { kind: "tap", effect: { kind: "tillEndOfTurn", n: [3, 4], effect: gain(1) } };
        expect(issues(ability)).toEqual([]);
        expect(renderAbility(ability)).toBe("[Tap Effect] Till end of turn, each time a player rolls an attack roll of 3 or 4, gain 1¢.");
        const w = await makeWorld();
        const { t } = await activated(w, renderAbility(ability));
        await attack(w, w.game.monsters[0]!, 4);
        expect(t.gained.get(w.p1)).toBe(1);
        w.game.entityHandler.endCombat();
        await playUntilTurnOf(w.game, w.p2);
        await playUntilTurnOf(w.game, w.p1);
        await attack(w, w.game.monsters[0]!, 4);
        expect(t.gained.get(w.p1)).toBe(1);
    });

    it("has an effect happen only if a non-active player died (Murder)", async () => {
        const ability: AbilityNode = { kind: "tap", effect: { kind: "condition", id: "a-non-active-player-died", effect: gain(2) } };
        expect(issues(ability)).toEqual([]);
        expect(renderAbility(ability)).toBe("[Tap Effect] If a non-active player died, gain 2¢.");
        const w = await makeWorld();
        const { item, t } = await activated(w, renderAbility(ability));
        expect(t.gained.get(w.p1) ?? 0).toBe(0);
        w.game.entityHandler.kill(w.p1, w.p2, src(w.p1));
        await drain(w.game);
        item.charged = true;
        await w.game.actions.activateItemAtIndex(w.p1, w.p1.inPlay.indexOf(item));
        await drain(w.game);
        expect(t.gained.get(w.p1)).toBe(2);
    });

    it("reads \"kill …\" followed by another effect, as Plan C has it", async () => {
        const planC: AbilityNode = { kind: "tap", effect: { kind: "conditional", link: "ifYouDo", first: leaf("destroy-this"), second: { kind: "sequence", link: "period", parts: [
            leaf("kill-a-monster"), { kind: "atEndOfTurn", effect: leaf("kill-all-players") }] } } };
        await builds("item", planC, "[Tap Effect] Destroy this. If you do, kill a monster. At the end of the turn, kill all players.");
        const killThen: AbilityNode = { kind: "tap", effect: { kind: "sequence", link: "then", parts: [leaf("kill-a-monster"), gain(1)] } };
        await builds("item", killThen, "[Tap Effect] Kill a monster, then gain 1¢.");
        // Both happen: the monster dies and 1¢ is gained.
        const w = await makeWorld();
        const before = [...w.game.monsters];
        const { t } = await activated(w, renderAbility(killThen));
        expect(before.some(m => m.isDead || !w.game.monsters.includes(m))).toBe(true);
        expect(t.gained.get(w.p1)).toBe(1);
        // "Kill a monster and gain 1¢" is read as one kill.
        expect(issues({ kind: "tap", effect: { kind: "sequence", link: "and", parts: [leaf("kill-a-monster"), gain(1)] } })).toContain("Can't be followed by \"and\": join with \", then\" or a period.");
    });

    it("puts what chooses up to a number of targets last in its sentence", async () => {
        const upTo: EffectNode = { kind: "leaf", id: "deal-x-damage-to-up-to-x-monsters-or-players", n: [1, 2] };
        const message = "Its number of targets is up to you, so it would take those of what follows: put it last, or join with a period.";
        for (const link of ["then", "and"] as const)
            expect(issues({ kind: "tap", effect: { kind: "sequence", link, parts: [upTo, leaf("kill-a-monster")] } })).toContain(message);
        // After a period, what follows chooses its targets as it resolves; before it, the earlier target is read first.
        const period: AbilityNode = { kind: "tap", effect: { kind: "sequence", link: "period", parts: [upTo, leaf("kill-a-monster")] } };
        await builds("item", period, "[Tap Effect] Deal 1 damage to up to 2 monsters or players. Kill a monster.");
        const after: AbilityNode = { kind: "tap", effect: { kind: "sequence", link: "then", parts: [leaf("kill-a-monster"), upTo] } };
        await builds("item", after, "[Tap Effect] Kill a monster, then deal 1 damage to up to 2 monsters or players.");
    });

    it("leaves the targets chosen on activation to what follows an effect that chooses as it resolves", async () => {
        // "Reroll any number of items you control" took the dice roll chosen for "add 2 to a dice roll" (rerollItemEffect).
        await builds("item", { kind: "tap", effect: { kind: "sequence", link: "then", parts: [leaf("reroll-any-number-of-items-you-control"), leaf("add-x-to-a-dice-roll", [2])] } },
            "[Tap Effect] Reroll any number of items you control, then add 2 to a dice roll.");
        await builds("item", { kind: "tap", effect: { kind: "sequence", link: "and", parts: [leaf("reroll-any-number-of-items-you-control"), leaf("kill-a-monster")] } },
            "[Tap Effect] Reroll any number of items you control and kill a monster.");
    });

    it("refuses what happens later where the parser wouldn't read it", async () => {
        const later = (effect: EffectNode): EffectNode => ({ kind: "atEndOfTurn", effect });
        expect(issues({ kind: "tap", effect: { kind: "sequence", link: "period", parts: [later(gain(1)), gain(2)] } })).toContain("Takes all that follows it: put it last.");
        expect(issues({ kind: "trigger", id: "end-of-your-turn", effect: later(gain(1)) })).toContain("A delayed effect: only in an ability that is activated or played.");
        expect(issues({ kind: "event", effect: later(gain(1)) }, "event")).toContain("Only on an item or a loot card.");
        expect(issues({ kind: "tap", effect: { kind: "atEndOfTurn", played: true, effect: gain(1) } })).toContain("\"The turn this was played\": only on a loot card.");
        expect(issues({ kind: "tap", effect: { kind: "tillEndOfTurn", n: [4, 2], effect: gain(1) } })).toContain("Two results, the lower first.");
        expect(issues({ kind: "tap", effect: { kind: "youMay", effect: later(gain(1)) } })).toContain("Doesn't read after \"you may\" or \"they\".");
        expect(issues({ kind: "tap", effect: { kind: "roll", results: [{ from: 1, to: 6, effect: later(gain(1)) }] } })).toContain("Can't be an option or a roll's result.");
        // "A. At the end of the turn, B, then C": the parser splits at ", then" first, C would happen now. After ", then" or
        // "if you do", the rest is read as a text of its own.
        const thenInside = later({ kind: "sequence", link: "then", parts: [leaf("loot-x", [1]), gain(1)] });
        expect(issues({ kind: "tap", effect: { kind: "sequence", link: "period", parts: [gain(2), thenInside] } })).toContain("After a period, what happens at the end of the turn can't say \", then\": use a period.");
        await builds("item", { kind: "tap", effect: { kind: "sequence", link: "then", parts: [gain(2), thenInside] } }, "[Tap Effect] Gain 2¢, then at the end of the turn, loot 1, then gain 1¢.");
        await builds("item", { kind: "tap", effect: { kind: "conditional", link: "ifYouDo", first: leaf("destroy-this"), second: thenInside } },
            "[Tap Effect] Destroy this. If you do, at the end of the turn, loot 1, then gain 1¢.");
        // "If a non-active player died" fits a trigger too.
        await builds("item", { kind: "trigger", id: "end-of-your-turn", effect: { kind: "condition", id: "a-non-active-player-died", effect: gain(1) } },
            "At the end of your turn, if a non-active player died, gain 1¢.");
    });

    it("has a card become an item with an ability, as Pills!, Brea in Distress and Balrog do", async () => {
        const plus: AbilityNode = { kind: "static", id: "x-atk", n: [1] };
        const tap: AbilityNode = { kind: "tap", effect: gain(2) };
        const paid: AbilityNode = { kind: "paid", cost: { id: "pay-coins", n: [1] }, effect: leaf("loot-x", [1]) };
        const pills: AbilityNode = { kind: "play", effect: { kind: "becomesItem", card: "loot", ability: plus } };
        const balrog: AbilityNode = { kind: "trigger", id: "this-dies", effect: { kind: "becomesItem", card: "monster", ability: tap } };
        const brea: AbilityNode = { kind: "event", effect: { kind: "roll", results: [{ from: 1, to: 3, effect: gain(1) }, { from: 4, to: 6, effect: { kind: "becomesItem", card: "event", ability: paid } }] } };
        await builds("loot", pills, "This becomes an item with \"+1 [atk].\"\nGain it.");
        await builds("monster", balrog, "When this dies, this becomes an item with \"[Tap Effect] Gain 2¢.\" and loses all other abilities. The active player gains it.");
        await builds("event", brea, "Roll-\n1-3: Gain 1¢.\n4-6: This becomes an item with \"[Paid Effect] Pay 1¢: Loot 1.\" and loses all other abilities. Gain it.");
        const itemOf = (w: World, card: Card) => w.p1.inPlay.find(c => c.standsFor === card) as ItemCard;
        // The loot card is a trinket of the player who played it.
        {
            const w = await makeWorld();
            const card = makeCard(w.game, "loot", [renderAbility(pills)]) as LootCard;
            w.game.cardHandler.addCardToHand(w.p1, card);
            const atk = w.p1.attackPoints;
            await w.game.actions.playCard(w.p1, w.p1.hand.cards.indexOf(card), []);
            await drain(w.game);
            expect(w.p1.inPlay).toContain(card);
            expect(w.p1.attackPoints).toBe(atk + 1);
        }
        // The monster, as it dies, is an item of the active player, with its ↷ ability.
        {
            const w = await makeWorld();
            const card = makeCard(w.game, "monster", [renderAbility(balrog)]) as MonsterCard;
            w.game.encounters.forceSetMonsterAtSlot(0, card);
            w.game.entityHandler.kill(w.p1, w.game.monsters.find(m => m.card === card)!, src(w.p1));
            await drain(w.game);
            const item = itemOf(w, card);
            expect(item).toBeDefined();
            const coins = w.p1.coins;
            await w.game.actions.activateItemAtIndex(w.p1, w.p1.inPlay.indexOf(item));
            await drain(w.game);
            expect(w.p1.coins).toBe(coins + 2);
        }
        // The event, on a 4-6, is an item of the active player, with its $ ability.
        {
            const w = await makeWorld();
            const card = makeCard(w.game, "event", [renderAbility(brea)]) as MonsterCard;
            rolls(w.game, 5);
            w.game.encounters.forceSetMonsterAtSlot(0, card);
            await drain(w.game);
            const item = itemOf(w, card);
            expect(item).toBeDefined();
            const hand = w.p1.hand.cards.length;
            const id = item.activeEffectList.find(e => e.index !== "tap")!.index;
            await w.game.actions.activateItemAtIndex(w.p1, w.p1.inPlay.indexOf(item), chooseTargets(item.getEffectTarget(id as number), w.p1, item)!, id);
            await drain(w.game);
            expect(w.p1.hand.cards.length).toBe(hand + 1);
        }
        // Where it can't be, or not written so.
        expect(issues({ kind: "tap", effect: { kind: "becomesItem", card: "loot", ability: plus } })[0]).toContain("Only a loot card as it is played");
        expect(issues({ kind: "trigger", id: "this-takes-damage", effect: { kind: "becomesItem", card: "monster", ability: plus } }, "monster")[0]).toContain("as it dies");
        expect(issues({ kind: "play", effect: { kind: "becomesItem", card: "event", ability: plus } }, "loot")[0]).toContain("Written for another kind of card");
        expect(issues({ kind: "play", effect: { kind: "becomesItem", card: "loot", ability: tap } }, "loot")).toContain("A loot card becomes an item with a lasting ability or a trigger.");
        expect(issues({ kind: "event", effect: { kind: "becomesItem", card: "event", ability: { kind: "tap", cost: { id: "pay-coins", n: [1] }, effect: gain(1) } } }, "event")[0]).toContain("Written on one line");
        expect(issues({ kind: "event", effect: { kind: "becomesItem", card: "event", ability: { kind: "tap", effect: { kind: "roll", results: [{ from: 1, to: 6, effect: gain(1) }] } } } }, "event"))
            .toContain("Takes several lines: the item's ability is written on one line.");
        expect(issues({ kind: "event", effect: { kind: "sequence", link: "period", parts: [gain(1), { kind: "becomesItem", card: "event", ability: plus }] } }, "event")).toContain("The whole effect, or a roll's result.");
        // An event that becomes an item with an ability has no other: the engine runs only that one.
        expect(validateCard([{ kind: "event", effect: { kind: "becomesItem", card: "event", ability: plus } }, { kind: "event", effect: gain(1) }], "event").map(i => i.message))
            .toContain("An event that becomes an item with an ability has no other ability.");
    });

    it("has an event become an item as it enters play, with the item's abilities, as Golden Idol does", async () => {
        const idol: AbilityNode[] = [{ kind: "entersAsItem" }, { kind: "tap", effect: gain(2) }, { kind: "static", id: "x-hp", n: [1] }];
        expect(validateCard(idol, "event")).toEqual([]);
        for (const a of idol) expect(validateAbility(a, abilityKind(idol, "event", a))).toEqual([]);
        expect(abilityKind(idol, "event", idol[1]!)).toBe("item");
        expect(renderAbility(idol[0]!)).toBe("When this enters play, it becomes an item. The active player gains it.");
        const w = await makeWorld();
        const card = makeCard(w.game, "event", idol.map(renderAbility)) as MonsterCard;
        const hp = w.p1.healthPoints;
        w.game.encounters.forceSetMonsterAtSlot(0, card);
        await drain(w.game);
        const item = w.p1.inPlay.find(c => c.standsFor === card) as ItemCard;
        expect(item).toBeDefined();
        expect(w.p1.healthPoints).toBe(hp + 1);
        const coins = w.p1.coins;
        await w.game.actions.activateItemAtIndex(w.p1, w.p1.inPlay.indexOf(item));
        await drain(w.game);
        expect(w.p1.coins).toBe(coins + 2);
        // Its other abilities are an item's: not an event's effect; and it has one at least.
        const withEvent: AbilityNode[] = [{ kind: "entersAsItem" }, { kind: "event", effect: gain(1) }];
        expect(validateAbility(withEvent[1]!, abilityKind(withEvent, "event", withEvent[1]!)).map(i => i.message)).toContain("An item card can't have this kind of ability.");
        expect(validateCard([{ kind: "entersAsItem" }], "event").map(i => i.message)).toContain("Give the item it becomes an ability.");
        expect(validateCard([{ kind: "entersAsItem" }, { kind: "entersAsItem" }, idol[1]!], "event").map(i => i.message)).toContain("The card becomes an item once.");
        // A monster in a slot would stay there: only an event's.
        expect(issues({ kind: "trigger", id: "enters-play", effect: leaf("it-becomes-an-item-the-active-player-gains-it") }, "monster")[0]).toContain("Not offered");
    });

    it("gives a soul's controller a lasting ability or a trigger, as Delirium does", async () => {
        const delirium: AbilityNode = { kind: "soul", ability: { kind: "static", id: "your-death-penalty-item-is-chosen-at-random" } };
        expect(issues(delirium, "monster")).toEqual([]);
        expect(renderAbility(delirium)).toBe("While you control this soul, your death penalty item is chosen at random.");
        const loots: AbilityNode = { kind: "soul", ability: { kind: "trigger", id: "start-of-your-turn", effect: leaf("loot-x", [1]) } };
        await builds("monster", loots, "While you control this soul, at the start of your turn, loot 1.");
        // A monster's soul only, about its controller, not the card ("this"), with a trigger a player's card can have.
        expect(issues(delirium, "item")).toContain("An item card can't have this kind of ability.");
        const aboutThis = "Says \"this\": a soul's ability is about the player who controls it, not the card.";
        expect(issues({ kind: "soul", ability: { kind: "trigger", id: "start-of-your-turn", effect: leaf("put-a-counter-on-this") } }, "monster")).toContain(aboutThis);
        expect(issues({ kind: "soul", ability: { kind: "trigger", id: "this-takes-damage", effect: leaf("gain-xc", [1]) } }, "monster")).toContain("A monster's trigger: it doesn't fit a soul's ability.");
        expect(issues({ kind: "soul", ability: { kind: "static", id: "when-you-start-the-game-look-at-the-top-x-cards-of-the-treasure", n: [3] } }, "monster"))
            .toContain("Not from a soul: it happens as the game starts, before anyone has a soul.");
        // Played: the player who kills it loots at the start of their turns, until the soul is lost.
        const s = await soulScene([renderAbility(loots)]);
        const hand = () => s.w.p1.hand.cards.length;
        let before = hand();
        await playUntilTurnOf(s.w.game, s.w.p2);
        await playUntilTurnOf(s.w.game, s.w.p1);
        expect(hand()).toBeGreaterThanOrEqual(before + 2); // the turn's loot and the soul's
        s.w.game.cardHandler.removeSoul(s.w.p1, s.card as MonsterCard);
        await drain(s.w.game);
        await playUntilTurnOf(s.w.game, s.w.p2);
        before = hand();
        await playUntilTurnOf(s.w.game, s.w.p1);
        expect(hand()).toBe(before + 1); // the turn's loot only
    });

    it("every kind of card has the abilities its family allows", () => {
        for (const [kind, abilities] of Object.entries(CARD_ABILITIES))
            expect(abilities.length).toBeGreaterThan(0);
        expect(getLeaf("gain-xc")).toBeDefined();
        expect(getTrigger("this-dies")).toBeDefined();
    });
});

describe("Official cards rebuilt with the catalogue (catalogueRebuilt.ts)", () => {
    // Their own tests run on these texts with CATALOGUE_REBUILT=1 (see catalogueRebuilt.ts).
    it("each tree is valid on its card, renders the official ability and parses", async () => {
        const { game } = await makeWorld();
        const failures: string[] = [];
        for (const { slug, abilities, typo } of REBUILT) {
            const json = BASE_CARDS.find(c => c.slug === slug) as unknown as { type: string; subtype?: string; trinket?: boolean; effectOutcome: string[] };
            const kind = cardKind({ type: (json.type === "eternal" || json.type === "character" ? "treasure" : json.type) as CustomCard["type"], subtype: json.subtype, trinket: json.trinket });
            const nodes = abilities.filter((a): a is AbilityNode => a !== null);
            for (const issue of validateCard(nodes, kind)) failures.push(`${slug}: ${issue.message}`);
            abilities.forEach((a, i) => {
                if (!a) return;
                for (const issue of validateAbility(a, abilityKind(nodes, kind, a))) failures.push(`${slug} ${i}: ${issue.message}`);
                const official = typo ? json.effectOutcome[i]!.replace(typo[0], typo[1]) : json.effectOutcome[i]!;
                if (layoutFree(renderAbility(a)) !== layoutFree(official)) failures.push(`${slug} ${i}: renders ${JSON.stringify(renderAbility(a))}`);
            });
            const error = quiet(() => parseError(game, kind, abilities.map((a, i) => a ? renderAbility(a) : json.effectOutcome[i]!)));
            if (error) failures.push(`${slug}: ${error.slice(0, 120)}`);
        }
        expect(failures).toEqual([]);
    });
});
