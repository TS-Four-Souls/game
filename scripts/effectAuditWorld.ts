/**
 * A test world for running one effect text in a game, in either selection mode (CUSTOM_CARDS_PLAN.md §4.2).
 *
 * - "select": the targets are chosen as the ability is put on the stack (an activated ability), from its target
 *   selectors (the first valid ones).
 * - "resolve": the ability goes on the stack without targets, as a triggered ability does, and must choose on resolve.
 *
 * The world has three players with ¢, loot cards, items (some deactivated), a soul and counters, monsters in the slots,
 * and cards in each discard, so that most effects have something to act on.
 */
import { EffectData, ItemCard, LootCard, MonsterCard, RoomCard, type TargetsSelector } from "@/models/cards";
import { effectParser, type ParsedEffect } from "@/models/effects/parsing/effectParser";
import { addPassiveEffectToStack } from "@/models/effects/passiveEffect";
import { EffectOnStack, LootCardEffect, type StackElement } from "@/models/stackElement";
import { isChooseOneOptions } from "@/models/targetSelector";
import type { Game } from "@/models/game";
import { Entity } from "@/models/entities/entity";
import type { Player } from "@/models/entities/player";
import { setupTestGame } from "@/tests/testHelpers";

export type Mode = "select" | "resolve";

export interface RunResult {
    parsed: boolean;
    error?: string;
    /** Target selectors returned by the parser in this mode. */
    selectors: string[];
    /** "select" mode: a selector had too few options in the world. */
    noTargets?: boolean;
    /** The effect function ran (it was resolved from the stack). */
    ran?: boolean;
    returned?: unknown;
    /** Something in the game state changed. */
    changed?: boolean;
    /** Choices asked while resolving. */
    prompts?: number;
    timeout?: boolean;
    /** It left a lasting ability on its card (a cleaner, as a static or triggered ability does). */
    persistent?: boolean;
}

export interface World {
    game: Game;
    p1: Player;
    p2: Player;
    p3: Player;
    source: ItemCard;
}

const ITEMS = ["b2-sack_of_pennies", "b2-boomerang", "b2-crystal_ball", "b2-blank_card", "b2-decoy", "b2-the_battery"];
const LOOT = ["b2-a_penny", "b2-two_cents", "b2-bomb", "b2-dice_shard", "b2-butter_bean", "b2-pills"];

function obtain(game: Game, slug: string) {
    try {
        return game.obtainCard(slug);
    } catch {
        return undefined;
    }
}

/** @param rooms rooms in play (only for the "room" variant: the other variants' worlds stay as they were audited). */
export async function makeWorld(seed = "audit", rooms = false): Promise<World> {
    const { game, players } = await setupTestGame({
        playerCount: 3,
        rooms,
        characters: ["b2-isaac", "b2-judas", "b2-samson"],
        monsters: ["b2-fatty", "b2-pooter"],
        randomSeed: seed,
    });
    const [p1, p2, p3] = players as [Player, Player, Player];
    let itemIdx = 0;
    let lootIdx = 0;
    for (const p of players) {
        game.gainCoins(p, 6, "debug");
        for (let i = 0; i < 2; i++) {
            const loot = (obtain(game, LOOT[lootIdx++ % LOOT.length]!) ?? game.decks.loot.draw()) as LootCard;
            game.cardHandler.ensureEffectsAttached(loot);
            game.cardHandler.addCardToHand(p, loot);
        }
        for (let i = 0; i < 2; i++) {
            const item = obtain(game, ITEMS[itemIdx++ % ITEMS.length]!) as ItemCard | undefined;
            if (item === undefined) continue;
            game.cardHandler.ensureEffectsAttached(item);
            game.cardHandler.addInPlay(p, item);
            item.charged = i === 0;
        }
        const soul = game.decks.monster.getCard((c: MonsterCard) => !c.isEvent && !c.indomitable && c.soul > 0);
        if (soul) game.cardHandler.addSoul(p, soul);
    }
    // The card the ability belongs to: a non-eternal item p1 controls, with counters on it.
    const source = obtain(game, "b2-spoon_bender") as ItemCard ?? obtain(game, "b2-sack_of_pennies") as ItemCard; // not eternal: "destroy this"
    game.cardHandler.ensureEffectsAttached(source);
    game.cardHandler.addInPlay(p1, source);
    game.cardHandler.addToCounter(p1, source, "normal", 3);
    p1.character.charged = false;
    p1.setCurrentHealthPoints(Math.max(1, p1.healthPoints - 1));
    // Something in each discard.
    for (const deck of ["loot", "treasure", "monster"] as const) {
        const card = deck === "monster"
            ? game.decks.monster.getCard((c: MonsterCard) => !c.isEvent && !c.indomitable)
            : game.decks[deck].draw();
        if (card) game.decks[deck].addDiscardTop(card as never);
    }
    await game.resolveEntireStack();
    return { game, p1, p2, p3, source };
}

export function selectorKeys(selectors: readonly TargetsSelector[]): string[] {
    return selectors.map(s => `${(s.description as { key?: string })?.key ?? "?"}[${s.min}..${s.max}]`);
}

/** Rolls a dice for `player` and resolves the "dice will roll" step, if any: the roll itself is on top of the stack. */
async function putRollOnStack(world: World, player: Player): Promise<unknown> {
    const { game } = world;
    game.rollDice(player, world.source);
    const top = game.stack.elements.at(-1);
    if (top && top.constructor.name === "DiceWillRoll") await game.actions.resolveStack();
    return game.stack.elements.at(-1);
}

/**
 * Puts on the stack what the selectors need (a dice roll, a loot card or an ability being played), or sets up a combat
 * or a curse when the text is about them.
 */
export async function prepare(world: World, keys: string[], text = ""): Promise<void> {
    const { game, p1, p2 } = world;
    const has = (k: string) => keys.some(key => key.startsWith(k));
    if (has("selector.curse")) {
        const curse = game.decks.monster.getCard((c: MonsterCard) => c.subtype === "curse") as MonsterCard | undefined;
        if (curse) {
            game.cardHandler.ensureEffectsAttached(curse);
            await game.cardHandler.addCurse(p2, curse);
            await game.resolveEntireStack();
        }
    }
    if (has("selector.monsterBeingAttacked") || /\battack\b/.test(text) && /cancel|this attack|attacking/.test(text)) {
        const monster = game.monsters[0];
        if (monster) {
            monster.engageInCombat();
            game.entityHandler.addEntityInCombat(monster);
            p1.engageInCombat();
            game.entityHandler.addEntityInCombat(p1);
        }
    }
    if (has("selector.lootCardOnStack") || has("selector.itemOrLootAbility") || has("selector.cardInPlayOrLoot")) {
        const loot = (obtain(game, "b2-a_penny") ?? game.decks.loot.draw()) as LootCard;
        game.cardHandler.ensureEffectsAttached(loot);
        game.addToStack(new LootCardEffect(p2, loot, []));
    }
    if (has("selector.itemAbility") || has("selector.triggeredAbility")) {
        const item = p2.inPlay.find(i => !i.eternal) ?? p2.inPlay[0]!;
        const data = new EffectData(item, () => p2, []);
        game.addToStack(new EffectOnStack(async () => true, data, "test ability", has("selector.itemAbility") ? "active" : "passive"));
    }
    // Something to heal: the monsters are hurt, as p1 is ("this heals 2 [hp]" changes nothing at full health).
    if (/\bheals?\b/.test(text))
        for (const monster of game.monsters) if (monster && monster.healthPoints > 1) monster.setCurrentHealthPoints(monster.healthPoints - 1);
    if (has("selector.diceRoll"))
        await putRollOnStack(world, p2);
}

/** Chooses the first (or last) valid targets for the selectors, or null if one has too few options. */
export function chooseTargets(selectors: readonly TargetsSelector[], player: Player, card: ItemCard, pick: "first" | "last" = "first"): unknown[] | null {
    const targets: unknown[] = [];
    const queue = [...selectors];
    while (queue.length > 0) {
        const sel = queue.shift()!;
        const options = sel.selector(player, card);
        if (options.length < sel.min) return null;
        const n = Math.min(options.length, Math.max(sel.min, Math.min(1, sel.max)));
        for (const option of pick === "first" ? options.slice(0, n) : options.slice(options.length - n)) {
            if (isChooseOneOptions(option)) {
                targets.push(option.description);
                queue.unshift(...option.admissibleTargets);
            } else targets.push(option);
        }
    }
    return targets;
}

/** A summary of the game state, to tell whether an effect did something. */
export function digest(game: Game): string {
    return JSON.stringify({
        players: game.players.map(p => ({
            coins: p.coins,
            hp: [p.currentHealthPoints, p.healthPoints],
            dead: p.isDead,
            hand: p.hand.cards.map(c => c.globalId),
            inPlay: p.inPlay.map(i => [i.globalId, i.slug, i.charged, i.counters.value("normal"), i.name]),
            character: [p.character.charged, p.character.flipped],
            souls: p.souls.map(s => s.globalId),
            atk: game.entityHandler.getAttack(p),
            temp: p.temporaryEffects.length,
            loots: p.remainingLootPlay,
        })),
        monsters: game.monsters.map(m => [m.card.globalId, m.currentHealthPoints, m.healthPoints, game.entityHandler.getDC(m), m.card.counters.value("normal")]),
        decks: Object.entries(game.decks).map(([k, d]) => [k, d.cards.length, d.discard.length, d.cards[0]?.globalId]),
        shop: game.shop.itemsInShop.map(i => i?.globalId),
        stack: game.stack.elements.map(e => e.constructor.name),
        turn: [game.turnHandler.numberOfTurnsSinceBeginning, game.currentPlayer.id],
    });
}

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | "timeout"> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const t = new Promise<"timeout">(resolve => { timer = setTimeout(() => resolve("timeout"), ms); });
    try {
        return await Promise.race([p, t]);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Where the ability comes from, and what a trigger gives it.
 * - source "item": an item p1 controls (issuer p1); "monster": a monster in a slot (issuer: the monster); "event": an
 *   event card resolving (issuer: the active player p1); "loot": a loot card p1 plays; "room": a room in play (issuer:
 *   the active player p1).
 * - referent: the target a trigger gives the ability ("they", "it", "that player", "that roll").
 */
export interface Variant {
    name: string;
    source: "item" | "monster" | "event" | "loot" | "room";
    referent?: "player" | "monster" | "dice";
}

export const VARIANTS: Variant[] = [
    { name: "item", source: "item" },
    { name: "item+player", source: "item", referent: "player" },
    { name: "item+monster", source: "item", referent: "monster" },
    { name: "item+dice", source: "item", referent: "dice" },
    { name: "monster", source: "monster" },
    { name: "monster+player", source: "monster", referent: "player" },
    { name: "event", source: "event" },
    { name: "loot", source: "loot" },
    { name: "room", source: "room" },
];

function sourceOf(world: World, variant: Variant): { card: ItemCard | MonsterCard | LootCard | RoomCard; issuer: () => any } {
    const { game, p1 } = world;
    switch (variant.source) {
        case "item":
            return { card: world.source, issuer: () => p1 };
        case "monster": {
            const monster = game.monsters[0]!;
            return { card: monster.card, issuer: () => monster };
        }
        case "event": {
            const event = game.decks.monster.getCard((c: MonsterCard) => c.isEvent) as MonsterCard;
            game.cardHandler.ensureEffectsAttached(event);
            return { card: event, issuer: () => game.currentPlayer };
        }
        case "loot": {
            const loot = (obtain(game, "b2-two_cents") ?? game.decks.loot.draw()) as LootCard;
            game.cardHandler.ensureEffectsAttached(loot);
            return { card: loot, issuer: () => p1 };
        }
        case "room": {
            // With counters on it, as the item source has ("remove 2 counters from this").
            const room = game.rooms!.activeRooms[0]!;
            if (room.counters.getIfDefined("normal") === undefined) game.cardHandler.addToCounter(p1, room, "normal", 3);
            return { card: room, issuer: () => game.currentPlayer };
        }
    }
}

async function referentOf(world: World, variant: Variant): Promise<unknown[]> {
    const { game, p2 } = world;
    switch (variant.referent) {
        case undefined: return [];
        case "player": return [p2];
        case "monster": return [game.monsters[1] ?? game.monsters[0]];
        case "dice": return [await putRollOnStack(world, p2)];
    }
}

/**
 * Runs `text` in a fresh world in the given mode.
 * @param prepareKeys selectors whose needs are put on the stack first (by default, the select-mode selectors).
 */
export async function runEffect(text: string, mode: Mode, prepareKeys?: string[], variant: Variant = VARIANTS[0]!, pick: "first" | "last" = "first"): Promise<RunResult> {
    const world = await makeWorld("audit", variant.source === "room");
    const { game, p1 } = world;
    let parsed: ParsedEffect;
    try {
        parsed = effectParser(text, game, mode === "resolve");
    } catch (e) {
        return { parsed: false, error: (e as Error).message.slice(0, 200), selectors: [] };
    }
    const selectors = selectorKeys(parsed.targetSelectors);
    const result: RunResult = { parsed: true, selectors };
    await prepare(world, prepareKeys ?? selectors, text);
    const { card: source, issuer } = sourceOf(world, variant);
    let targets: unknown[] = await referentOf(world, variant);
    if (mode === "select") {
        const chosen = chooseTargets(parsed.targetSelectors, p1, source as ItemCard, pick);
        if (chosen === null) return { ...result, noTargets: true };
        targets = [...targets, ...chosen];
    }
    let prompts = 0;
    const select = game.select.bind(game);
    // "last": a choice of players or monsters made as it resolves takes the last one too (not yourself, the first).
    game.select = (async (...args: Parameters<Game["select"]>) => {
        prompts++;
        const [player, min, max, options, ...rest] = args;
        const reversed = pick === "last" && options.length > 0 && options.every(o => o instanceof Entity);
        return select(player, min, max, reversed ? [...options].reverse() : options, ...rest);
    }) as Game["select"];
    const selectMultiple = game.selectMultiple.bind(game);
    game.selectMultiple = (async (...args: Parameters<Game["selectMultiple"]>) => { prompts++; return selectMultiple(...args); }) as Game["selectMultiple"];

    const before = digest(game);
    const cleanersBefore = source.cleaners.length;
    const below: StackElement[] = [...game.stack.elements];
    let ran = false;
    let returned: unknown;
    const fn = async (data: EffectData) => {
        ran = true;
        returned = await parsed.effectFunction(data);
        return returned as boolean;
    };
    const data = new EffectData(source, issuer, targets);
    if (mode === "select")
        game.addToStack(new EffectOnStack(fn, data, text, "active"));
    else
        addPassiveEffectToStack(game, fn, data, text);
    const run = (async () => {
        for (let i = 0; i < 80; i++) {
            const top = game.stack.elements.at(-1);
            if (top === undefined || below.includes(top)) break;
            await game.actions.resolveStack();
        }
    })();
    try {
        const r = await withTimeout(run, 3000);
        if (r === "timeout") return { ...result, ran, timeout: true, prompts };
    } catch (e) {
        return { ...result, ran, returned, prompts, error: (e as Error).message.slice(0, 200) };
    }
    return { ...result, ran, returned, prompts, changed: digest(game) !== before, persistent: source.cleaners.length > cleanersBefore };
}

export function isOk(r: RunResult): boolean {
    return r.parsed && !r.noTargets && !r.timeout && r.error === undefined && r.ran === true && (r.changed === true || r.returned === true);
}

/** Runs `text` in each variant until one works; returns the first that works, or the base run if none does. */
export async function runEffectAnyVariant(text: string, mode: Mode, prepareKeys?: string[], variants: Variant[] = VARIANTS): Promise<RunResult & { variant: string }> {
    let first: (RunResult & { variant: string }) | undefined;
    for (const variant of variants) {
        const r = { ...await runEffect(text, mode, prepareKeys, variant), variant: variant.name };
        if (isOk(r)) return r;
        first ??= r;
        if (!r.parsed) break;
    }
    return { ...first!, variant: "none" };
}
