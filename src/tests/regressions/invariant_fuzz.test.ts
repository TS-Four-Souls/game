import { describe, it } from "bun:test";
import fs from "fs";
import { ActionType, Bot, PlayLootAction, PurchaseAction, UseItemAction } from "@/models/bots";
import type { Card } from "@/models/cards";
import type { Player } from "@/models/entities/player";
import { GameError } from "@/models/GameError";
import type { Game } from "@/models/game";
import { TargetBuilder } from "@/models/targetBuilder";
import { EffectInterface } from "@/models/effects/effects";
import { GameEventEmitter } from "@/models/eventEmmitter";
import { DiceRoll } from "@/models/stackElement";
import * as helper from "@/utils/gameRequestHelpers";
import { randomSelect, randomSelectMultiple, setupTestGame } from "../testHelpers";
import { allZones, duplicates } from "./zones";

/**
 * Opt-in random play with invariant checks (FUZZ_INV=<number of games>).
 * FUZZ_PLAYERS (2-4), FUZZ_ROOMS (any value: rooms and random bonus souls), FUZZ_OFFSET (seed offset),
 * FUZZ_SEED (replay one seed, e.g. inv-0-4), FUZZ_WATCH (log the zones of cards whose slug contains it), FUZZ_OUT (file to write the findings and the refused-action messages to, as JSON),
 * FUZZ_EXTRA (probability per step of an action the bots never take: character, room, top-loot and borrowed-item activations, gifts, stack reordering),
 * FUZZ_CHEATS (probability per step of a cheat request: debug loot, treasure, coins, card removal, monster placement, dice change),
 * FUZZ_STEPS and FUZZ_ROUNDS (limits of a game: 3000 steps, 25 rounds),
 * FUZZ_REFUSED (a refused request, cheat or action, must leave the zones, coins, HP and stack unchanged),
 * FUZZ_PARAMS (random game parameters), FUZZ_TEAMS (players share teams), FUZZ_CHARS (characters drawn from those whose slug starts with it), FUZZ_TRACE (player id: logs their hand and the turn step after each action).
 */
const seedrandom = require("seedrandom") as (seed: string) => () => number;

/** The slugs of the character cards whose slug starts with prefix (FUZZ_CHARS). */
let characterSlugCache: string[] | undefined;
function characterSlugs(prefix: string): string[] {
    if (characterSlugCache === undefined) {
        const fs = require("fs") as typeof import("fs");
        characterSlugCache = fs.readdirSync("data/cards").filter((f) => f.endsWith(".json")).flatMap((f) => {
            const json = JSON.parse(fs.readFileSync(`data/cards/${f}`, "utf-8")) as { type?: string; slug?: string };
            return json.type === "character" && json.slug !== undefined ? [json.slug] : [];
        });
    }
    return characterSlugCache.filter((slug) => slug.startsWith(prefix));
}
const NB_GAMES = Number(process.env.FUZZ_INV ?? 0);
const MAX_STEPS = Number(process.env.FUZZ_STEPS ?? 3000);
const MAX_ROUNDS = Number(process.env.FUZZ_ROUNDS ?? 25);

// FUZZ_LISTENERS=2: each event listener is tagged with the card whose abilities subscribed it, so that a listener
// of a card in a deck or a discard pile (its abilities still listening) is reported.
const listenerCard = new WeakMap<object, Card>();
if (process.env.FUZZ_LISTENERS === "2") {
    const subscribing: Card[] = [];
    const subscribeAll = EffectInterface.prototype.subscribeAll;
    EffectInterface.prototype.subscribeAll = function (this: EffectInterface, ...args: Parameters<typeof subscribeAll>) {
        subscribing.push((this as unknown as { it: Card }).it);
        try { return subscribeAll.apply(this, args); } finally { subscribing.pop(); }
    };
    const on = GameEventEmitter.prototype.on;
    GameEventEmitter.prototype.on = function (this: GameEventEmitter, event: never, callback: never) {
        const card = subscribing.at(-1);
        if (card !== undefined) listenerCard.set(callback as object, card);
        return on.call(this, event, callback);
    } as typeof on;
}

/** Where an object sits in the game's object graph (to explain a "lost" card). */
function findPaths(root: unknown, target: unknown, maxPaths = 3): string[] {
    const paths: string[] = [];
    const seen = new Set<unknown>();
    const queue: [unknown, string][] = [[root, "game"]];
    while (queue.length > 0 && paths.length < maxPaths) {
        const [obj, path] = queue.shift()!;
        if (obj === null || typeof obj !== "object" || seen.has(obj)) continue;
        seen.add(obj);
        const entries: [string, unknown][] = obj instanceof Map ? [...obj.entries()].map(([k, v]) => [String(k), v])
            : obj instanceof Set ? [...obj].map((v, i) => [String(i), v]) : Object.entries(obj);
        for (const [k, v] of entries) {
            if (v === target) paths.push(`${path}.${k}`);
            else if (v && typeof v === "object" && !(typeof (v as { on?: unknown }).on === "function" && k === "emitter")) queue.push([v, `${path}.${k}`]);
        }
    }
    return paths;
}

/** Checks that hold whenever nothing is pending (empty stack, no selection, no callback). */
function quiescentChecks(game: Game, initialCards: Set<Card>): string[] {
    // A dying monster may briefly be in its old slot and a new one (e.g. Ballos): only check once nothing is pending.
    const out: string[] = duplicates(game).map(d => `DUPLICATE ${d}`);
    const now = new Set<Card>();
    for (const [, c] of allZones(game))
        for (let x: Card | undefined = c; x !== undefined && !now.has(x); x = x.standsFor) now.add(x); // a stand-in holds the card it stands for
    const missing = [...initialCards].filter(c => !now.has(c));
    if (missing.length > 0) out.push(`LOST cards: ${missing.map(c => `${c.slug}#${c.globalId} at ${findPaths(game, c).join(" / ") || "nowhere"}`).join(", ")}`);
    // Rules, Death: an object at 0 HP has its death put on the stack, so none is left once the stack is empty.
    for (const e of [...game.players, ...game.encounters.monsters]) {
        if ((e.card as { eternal?: boolean }).eternal) continue;
        if (e.currentHealthPoints === 0 && e.healthPoints > 0 && !e.isDead) out.push(`ZERO HP but alive ${e.card.slug}`);
    }
    for (const m of game.encounters.monsters) {
        if (m.isDead) out.push(`DEAD monster still in a slot ${m.card.slug}`);
        if (m.card.entity !== m) out.push(`MONSTER ${m.card.slug}: its card's entity is another object`);
    }
    // Rules: an empty monster or shop slot is refilled right away, unless its deck and discard are both empty (rooms refill lazily).
    const exhausted = (d: { cards: unknown[]; discard: unknown[] }) => d.cards.length === 0 && d.discard.length === 0;
    game.encounters._slots.forEach((s, i) => { if (s.length === 0 && !exhausted(game.decks.monster)) out.push(`EMPTY monster slot ${i}`); });
    game.shop._slots.forEach((s, i) => { if (s.length === 0 && !exhausted(game.decks.treasure)) out.push(`EMPTY shop slot ${i} (of ${game.shop._slots.length}, treasure deck ${game.decks.treasure.cards.length}/discard ${game.decks.treasure.discard.length})`); });
    // Combat: the list of entities in combat and their own flag agree, and they are all in play.
    const inCombat = game.entitiesInCombat;
    const players = game.players as unknown[];
    for (const e of inCombat) {
        const name = (e.card as { slug?: string } | undefined)?.slug ?? "?";
        if (!e.isEngagedInCombat) out.push(`COMBAT list has ${name}, which is not engaged`);
        if (!players.includes(e) && !game.monsters.includes(e as never) && !game.animatedList.all.includes(e as never)) out.push(`COMBAT with ${name}, which is not in play`);
        if (e.isDead && !players.includes(e)) out.push(`COMBAT with dead ${name}`);
    }
    for (const e of [...game.players, ...game.monsters])
        if (e.isEngagedInCombat && !inCombat.includes(e)) out.push(`ENGAGED ${e.card.slug} is missing from the combat list`);
    // Rules: the active player dying ends their turn.
    if (game.currentPlayer.isDead) out.push(`ACTIVE PLAYER ${game.currentPlayer.id} is dead with nothing pending`);
    // An item in play is controlled by the player whose area it is in.
    for (const p of game.players)
        for (const item of p.inPlay) {
            const owner = (item as unknown as { _owner?: unknown })._owner;
            if (owner !== p) out.push(`OWNER ${item.slug} in ${p.id}'s area has owner ${(owner as { id?: string } | undefined)?.id ?? String(owner)}`);
        }
    const teams = new Map<unknown, number>();
    for (const p of game.players) teams.set(p.team, (teams.get(p.team) ?? 0) + p.totalSouls);
    for (const [team, souls] of teams)
        if (souls >= game.gameParameters.nbSoulsToWin.value && !game.won)
            out.push(`WIN MISSED team ${String(team)} has ${souls} souls (needs ${game.gameParameters.nbSoulsToWin.value})`);
    return out;
}

/** Checks that hold at any time. */
function alwaysChecks(game: Game): string[] {
    const out: string[] = [];
    for (const p of game.players) {
        if (p.coins < 0) out.push(`NEGATIVE coins ${p.id}: ${p.coins}`);
        if (p.currentHealthPoints < 0 || p.currentHealthPoints > Math.max(p.healthPoints, 0))
            out.push(`HP out of range ${p.id}: ${p.currentHealthPoints}/${p.healthPoints}`);
    }
    for (const m of game.encounters.monsters)
        if (m.currentHealthPoints < 0 || m.currentHealthPoints > Math.max(m.healthPoints, 0))
            out.push(`HP out of range monster ${m.card.slug}: ${m.currentHealthPoints}/${m.healthPoints}`);
    for (const [zone, c] of allZones(game)) {
        const n = c.counters?.value("normal");
        if (typeof n === "number" && n < 0) out.push(`NEGATIVE counters ${c.slug} in ${zone}: ${n}`);
    }
    return out;
}

/** The effects making a player attackable (card and evasion, sorted), or undefined when there is none. */
function attackableReasons(p: Player): string | undefined {
    const reasons = (p as unknown as { _attackableHandler: { reasons: { source: { card: { slug: string } }, evasion: number }[] } })._attackableHandler.reasons;
    return reasons.length === 0 ? undefined : reasons.map(r => `${r.source.card.slug}:${r.evasion}`).sort().join(",");
}

/** The stats an item's abilities may change, for every player and monster, and the number of listeners. */
function statsFingerprint(game: Game): string {
    const listeners = Object.fromEntries([...(game.emitter as unknown as { listeners: Map<string, unknown[]> }).listeners.entries()].filter(([, l]) => l.length > 0).map(([e, l]) => [e, l.length]).sort());
    return JSON.stringify({
        // A "first roll each turn" bonus (Cancer) stays shown after the first roll till the next one starts; subscribed
        // again after that first roll, it isn't added: the same rolls get it either way, so it's only compared before.
        // An attackable player's evasion is the latest effect's (The Mark, The Nail): an item subscribed again is the
        // latest, so the effects themselves are compared, in any order.
        players: game.players.map(p => [p.id, p.attackPoints, p.healthPoints, attackableReasons(p) ?? p.evasion,
            p.attackRollThisTurn === 0 ? p.attackDiceModifier : "-", p.rollThisTurn === 0 ? p.diceModifier : "-", p.maxHandSize,
            p.canSeeTopOfLootDeck, p.canSeeTopOfTreasureDeck, p.canPlayTopOfLootDeck, p.remainingLootPlay, p.remainingPurchaseThisTurn,
            p.canIUseLootThisTurn, p.canIActivateThisTurn, p.attackable, p.mayAttackForFree.length,
            // Names and eternal (a rename or "gains eternal" that never ends), in any order (a round trip re-adds the item last).
            p.inPlay.map(i => `${i.name}${i.eternal ? "*" : ""}`).sort().join(",")]),
        monsters: game.encounters.monsters.map(m => [m.card.slug, m.attackPoints, m.healthPoints, m.evasion, m.attackDiceModifier]),
        listeners,
    });
}

/** Each listener callback, by event. */
function listenerCallbacks(game: Game): Map<string, unknown[]> {
    return new Map([...(game.emitter as unknown as { listeners: Map<string, { callback: unknown }[]> }).listeners.entries()].map(([e, l]) => [e, l.map(x => x.callback)]));
}

/** The listeners lost or added since `before`, with their source (to find the ability they belong to). */
function listenerDiff(before: Map<string, unknown[]>, game: Game): string {
    const now = listenerCallbacks(game);
    const src = (f: unknown) => String(f).replace(/\s+/g, " ").slice(0, 220);
    const out: string[] = [];
    for (const e of new Set([...before.keys(), ...now.keys()])) {
        const b = before.get(e) ?? [], a = now.get(e) ?? [];
        for (const f of b) if (!a.includes(f)) out.push(`LOST ${e}: ${src(f)}`);
        for (const f of a) if (!b.includes(f)) out.push(`NEW ${e}: ${src(f)}`);
    }
    return out.length === 0 ? "" : ` || ${out.join(" || ")}`;
}

/**
 * FUZZ_ROUNDTRIP, once a game is over: each item in play changes control to another player and back, loses all its
 * abilities and regains them, then leaves play and enters it again (keeping its counters). Every stat and the number of listeners must be as before: an ability that
 * removes its bonus twice, keeps it or leaks a listener shows here. The game is not played on afterwards.
 */
let roundTrips = 0;
/** Round trips whose stats changed after stack effects they caused were cancelled (e.g. Focus LV3 applied "now" through the stack): not reported. */
let roundTripsInconclusive = 0;
function roundTripChecks(game: Game): string[] {
    const out: string[] = [];
    if (!game.stack.isEmpty() || game.hasPendingSelections || game.hasCallbacks()) return out;
    for (const p of game.players)
        for (const item of [...p.inPlay]) {
            if (!p.inPlay.includes(item)) continue;
            const other = game.players.find(o => o !== p);
            const stackBefore = new Set(game.stack.elements);
            // What the round trip put on the stack is cancelled (e.g. a level ability applied "now" through the stack, Focus):
            // a finding then says so, as it may come from that.
            let dropped = 0;
            const dropNew = () => { for (const el of game.stack.elements) if (!stackBefore.has(el)) { dropped++; game.stack.cancelElement(el); } };
            roundTrips++;
            const hadLost = (item as unknown as { _lostAbilities: unknown })._lostAbilities !== null;
            const before = statsFingerprint(game);
            const callbacksBefore = listenerCallbacks(game);
            // A soul gained on the way (Soul of Guppy: the other player controlled two Guppy items for a moment) is a real
            // gain, not undone by the way back: such a round trip proves nothing.
            const souls = () => game.players.map(x => x.souls.length).join(",");
            const soulsBefore = souls();
            // The item entering or leaving play must not trigger the other cards (e.g. a bonus soul counting the treasures
            // that enter play, Soul of Guppy): only its own abilities are checked.
            const muted = new Set(["on:enter:play", "on:enter:play:after", "on:item:removed:after"]);
            const step = (label: string, f: () => void) => {
                const emit = game.emit;
                // A change of control isn't entering or leaving play: no card may count it as one, so these events are
                // sent (Golden Trinket copies an item with a gold counter that comes back under someone's control; Cube
                // of Meat sees the other Cube of Meat come and go).
                const isMuted = (event: string, args: unknown[]) => muted.has(event) && !((event === "on:enter:play:after" || event === "on:item:removed:after") && (args[0] as { changeOfControl?: boolean } | undefined)?.changeOfControl === true);
                game.emit = ((event: string, ...args: unknown[]) => isMuted(event, args) ? undefined : (emit as (...a: unknown[]) => unknown).call(game, event, ...args)) as typeof game.emit;
                try { f(); } catch (e) { out.push(`ROUNDTRIP ${label} ${item.slug}: threw ${(e as Error).message}`); return false; }
                finally { game.emit = emit; }
                return true;
            };
            // Cow on a Trash Farm ("each item they control is named Trash and loses all abilities" till their next turn)
            // also takes the items its target gains meanwhile, for good: passing an item through that player isn't undone.
            // (Its target may be named something else on top of Cow: its listener for the items gained tells.)
            const cowActive = (listenerCallbacks(game).get("on:enter:play:after") ?? []).some(f => String(f).includes("trash(card)"));
            if (other !== undefined && !cowActive) {
                const ok = step("control", () => {
                    game.cardHandler.removeInPlay(p, item, false, true);
                    game.cardHandler.addInPlay(other, item, true);
                    game.cardHandler.removeInPlay(other, item, false, true);
                    game.cardHandler.addInPlay(p, item, true);
                });
                dropNew();
                if (!ok) return out;
                const after = statsFingerprint(game);
                if (after !== before && (dropped > 0 || souls() !== soulsBefore)) { roundTripsInconclusive++; return out; }
                if (after !== before) { out.push(`ROUNDTRIP control ${item.slug}#${item.globalId} of ${p.id}${hadLost ? " (had lost its abilities)" : ""}${dropped > 0 ? ` (${dropped} stack effects cancelled)` : ""}: ${before} -> ${after}${listenerDiff(callbacksBefore, game)}`); return out; }
            }
            // Swapped with an item of another player and back (Decoy, Placebo...): two changes of control at once, both
            // items leaving their controllers before either arrives (an ability counting the other item sees both moves).
            const swapWith = other?.inPlay[roundTrips % Math.max(1, other.inPlay.length)];
            if (other !== undefined && swapWith !== undefined && !cowActive) {
                const ok = step("swap", () => {
                    game.cardHandler.swapItems(item, swapWith);
                    game.cardHandler.swapItems(item, swapWith);
                });
                dropNew();
                if (!ok) return out;
                const after = statsFingerprint(game);
                if (after !== before && (dropped > 0 || souls() !== soulsBefore)) { roundTripsInconclusive++; return out; }
                if (after !== before) { out.push(`ROUNDTRIP swap ${item.slug}#${item.globalId} of ${p.id} with ${swapWith.slug}#${swapWith.globalId} of ${other.id}${dropped > 0 ? ` (${dropped} stack effects cancelled)` : ""}: ${before} -> ${after}${listenerDiff(callbacksBefore, game)}`); return out; }
            }
            // An item that lost its abilities (Cow on a Trash Farm) regains them by leaving play or by losing them anew.
            if (hadLost) continue;
            // An attackable item in combat (The Revenant) that loses its abilities, becomes a copy or leaves play is no
            // longer attackable: the combat ends for good (rules).
            if (item.entity?.isEngagedInCombat === true) continue;
            {
                // Losing all its abilities and regaining them (Cow on a Trash Farm) must give back every static bonus once.
                let regain: (() => void) | undefined;
                const ok = step("lose", () => { regain = item.loseAllAbilities(); regain(); });
                dropNew();
                if (!ok) return out;
                const after = statsFingerprint(game);
                if (after !== before && (dropped > 0 || souls() !== soulsBefore)) { roundTripsInconclusive++; return out; }
                if (after !== before) { out.push(`ROUNDTRIP lose ${item.slug}#${item.globalId} of ${p.id}${hadLost ? " (had lost its abilities)" : ""}${dropped > 0 ? ` (${dropped} stack effects cancelled)` : ""}: ${before} -> ${after}${listenerDiff(callbacksBefore, game)}`); return out; }
            }
            {
                // Becoming a copy of itself and back (as a copy that ends: Modeling Clay till end of turn, Magic Marker's
                // number change): every ability comes back once, subscribed for its controller.
                const ok = step("copy", () => {
                    const { restore } = item.becomesCopyOf(item, (c) => game.cardHandler.attachEffectsToCard(c, true), undefined, true);
                    item.resubscribe(() => p);
                    if (!restore()) item.resubscribe(() => p);
                });
                dropNew();
                if (!ok) return out;
                const after = statsFingerprint(game);
                if (after !== before && (dropped > 0 || souls() !== soulsBefore)) { roundTripsInconclusive++; return out; }
                if (after !== before) { out.push(`ROUNDTRIP copy ${item.slug}#${item.globalId} of ${p.id}${dropped > 0 ? ` (${dropped} stack effects cancelled)` : ""}: ${before} -> ${after}${listenerDiff(callbacksBefore, game)}`); return out; }
            }
            if (item.eternal) continue; // an eternal item never leaves play
            // Under Cow on a Trash Farm an item that enters play is made Trash again by its (muted) enter-play listener.
            if (cowActive) continue;
            // Leaving play ends a copy (Birthright) and gained abilities (Glitch): a card that changes zones is a new object.
            if (item.tags.lastCopiedRestoreOriginalStateIndex !== undefined || ((item.tags.copiedCards as unknown[] | undefined)?.length ?? 0) > 0) continue;
            const ok = step("leave", () => {
                game.cardHandler.removeInPlay(p, item, false, false);
                item.startingCountersGiven = true; // it keeps its counters
                game.cardHandler.addInPlay(p, item);
            });
            dropNew();
            if (!ok) return out;
            const after = statsFingerprint(game);
            if (after !== before && (dropped > 0 || souls() !== soulsBefore)) { roundTripsInconclusive++; return out; }
                if (after !== before) { out.push(`ROUNDTRIP leave ${item.slug}#${item.globalId} of ${p.id}${hadLost ? " (had lost its abilities)" : ""}${dropped > 0 ? ` (${dropped} stack effects cancelled)` : ""}: ${before} -> ${after}${listenerDiff(callbacksBefore, game)}`); return out; }
        }
    // A loot card given to another player and given back (Hand Me Downs, Chaos...): abilities that depend on the hand
    // (Empty Vessel's 0 loot cards, "for each loot card in your hand") must be as before, and so must their listeners.
    for (const p of game.players) {
        const other = game.players.find(o => o !== p);
        const card = p.hand.cards[roundTrips % Math.max(1, p.hand.cards.length)];
        if (other === undefined || card === undefined) continue;
        // 10 loot cards in hand earns a bonus soul (Soul of Greed...): a real gain, not undone by giving the card back.
        if (other.hand.cards.length + 1 >= 10) continue;
        roundTrips++;
        const stackBefore = new Set(game.stack.elements);
        const before = statsFingerprint(game);
        const callbacksBefore = listenerCallbacks(game);
        const soulsBefore = game.players.map(x => x.souls.length).join(",");
        try {
            game.cardHandler.giveCard(p, other, card);
            game.cardHandler.giveCard(other, p, card);
        } catch (e) { out.push(`ROUNDTRIP hand ${card.slug} of ${p.id}: threw ${(e as Error).message}`); return out; }
        let dropped = 0;
        for (const el of game.stack.elements) if (!stackBefore.has(el)) { dropped++; game.stack.cancelElement(el); }
        const after = statsFingerprint(game);
        // A bonus soul gained on the way (10 loot cards, 25¢...) is a real gain: inconclusive.
        if (after !== before && (dropped > 0 || game.players.map(x => x.souls.length).join(",") !== soulsBefore)) { roundTripsInconclusive++; return out; }
        if (after !== before) { out.push(`ROUNDTRIP hand ${card.slug}#${card.globalId} of ${p.id} via ${other.id}${dropped > 0 ? ` (${dropped} stack effects cancelled)` : ""}: ${before} -> ${after}${listenerDiff(callbacksBefore, game)}`); return out; }
    }
    // A character losing all its abilities and regaining them (Cow on a Trash Farm): every static bonus back once.
    for (const p of game.players) {
        const ch = p.character;
        if (ch === undefined || (ch as unknown as { _lostAbilities: unknown })._lostAbilities !== null) continue;
        roundTrips++;
        const stackBefore = new Set(game.stack.elements);
        const before = statsFingerprint(game);
        const callbacksBefore = listenerCallbacks(game);
        const soulsBefore = game.players.map(x => x.souls.length).join(",");
        try { ch.loseAllAbilities()(); } catch (e) { out.push(`ROUNDTRIP character ${ch.slug} of ${p.id}: threw ${(e as Error).message}`); return out; }
        let dropped = 0;
        for (const el of game.stack.elements) if (!stackBefore.has(el)) { dropped++; game.stack.cancelElement(el); }
        const after = statsFingerprint(game);
        if (after !== before && (dropped > 0 || game.players.map(x => x.souls.length).join(",") !== soulsBefore)) { roundTripsInconclusive++; return out; }
        if (after !== before) { out.push(`ROUNDTRIP character ${ch.slug} of ${p.id}${dropped > 0 ? ` (${dropped} stack effects cancelled)` : ""}: ${before} -> ${after}${listenerDiff(callbacksBefore, game)}`); return out; }
    }
    // Losing every ¢ and getting them back (given, no gain replacement): abilities that depend on the ¢ (Empty Vessel's
    // 0¢, "for every 5¢ you have") must be as before.
    for (const p of game.players) {
        if (p.coins === 0) continue;
        roundTrips++;
        const stackBefore = new Set(game.stack.elements);
        const before = statsFingerprint(game);
        const callbacksBefore = listenerCallbacks(game);
        const soulsBefore = game.players.map(x => x.souls.length).join(",");
        const coins = p.coins;
        try {
            const lost = game.loseCoins(p, coins, true);
            if (lost > 0) game.gainCoins(p, lost, "gift");
        } catch (e) { out.push(`ROUNDTRIP coins of ${p.id}: threw ${(e as Error).message}`); return out; }
        let dropped = 0;
        for (const el of game.stack.elements) if (!stackBefore.has(el)) { dropped++; game.stack.cancelElement(el); }
        const after = statsFingerprint(game);
        if (p.coins !== coins) continue; // some ¢ couldn't be lost, or were replaced: not a round trip
        // A bonus soul gained on the way (10 loot cards, 25¢...) is a real gain: inconclusive.
        if (after !== before && (dropped > 0 || game.players.map(x => x.souls.length).join(",") !== soulsBefore)) { roundTripsInconclusive++; return out; }
        if (after !== before) { out.push(`ROUNDTRIP coins ${coins}¢ of ${p.id}${dropped > 0 ? ` (${dropped} stack effects cancelled)` : ""}: ${before} -> ${after}${listenerDiff(callbacksBefore, game)}`); return out; }
    }
    return out;
}

type Extra = { label: string; run: () => unknown };

/** A random action the bots never take, sent through the same checks as a player's request, or null when none is possible. */
function extraAction(game: Game, me: Player): Extra | null {
    const pick = <T,>(a: T[]): T | undefined => a.length === 0 ? undefined : a[Math.floor(game.random() * a.length)];
    const options: (() => Extra | null)[] = [
        () => { // the character card
            const r = TargetBuilder.buildRandomValidTargets(game, me, me.character, "inPlay");
            if (typeof r === "string") return null;
            return { label: `character:${me.character.slug}:${r.index}`, run: () => game.actions.useCard("character", me, 0, r.targets, r.index) };
        },
        () => { // a room
            const rooms = game.rooms?.activeRooms ?? [];
            const i = Math.floor(game.random() * rooms.length);
            const room = rooms[i];
            if (room === undefined || room.activeEffectList.length === 0) return null;
            const r = TargetBuilder.buildRandomValidTargets(game, me, room, "inPlay");
            if (typeof r === "string") return null;
            return { label: `room:${room.slug}:${r.index}`, run: () => game.actions.useCard("room", me, i, r.targets, r.index) };
        },
        () => { // the top card of the loot deck
            const top = game.decks.loot?.cards[0];
            if (!me.canPlayTopOfLootDeck || top === undefined) return null;
            game.cardHandler.ensureEffectsAttached(top);
            const r = TargetBuilder.buildRandomValidTargets(game, me, top as never, "hand");
            if (typeof r === "string") return null;
            return { label: `topLoot:${top.slug}`, run: () => game.actions.useCard("topLootCard", me, 0, r.targets) };
        },
        () => { // an item of another player this player may activate
            const owner = pick(game.players.filter(o => o !== me && me.canActivateItemsOf(o)));
            if (owner === undefined) return null;
            const i = Math.floor(game.random() * owner.inPlay.length);
            const item = owner.inPlay[i];
            if (item === undefined || item.activeEffectList.length === 0) return null;
            const r = TargetBuilder.buildRandomValidTargets(game, me, item, "inPlay");
            if (typeof r === "string") return null;
            return { label: `borrowed:${item.slug}:${r.index}`, run: () => game.actions.useCard("inPlay", me, i, r.targets, r.index, owner) };
        },
        () => { // a gift of coins
            const to = pick(game.players.filter(o => o !== me));
            if (to === undefined || me.coins <= 0 || game.hasPendingSelections) return null;
            const n = 1 + Math.floor(game.random() * me.coins);
            return { label: `give:${n}->${to.id}`, run: () => game.giveCoins(me, to, n) };
        },
        () => { // reordering the stack
            const els = game.stack.elements;
            if (els.length < 2) return null;
            const el = pick(els)!;
            const target = game.random() < 0.3 ? "start" as const : pick(els)!.stackId;
            return { label: `insert:${el.stackId}->${target}`, run: async () => game.insertStackElementBefore(me, el.stackId, target) };
        },
    ];
    return firstAvailable(game, options);
}

/** A cheat request (allowCheatOptions is on by default), sent through the same helpers as the server's endpoints. */
function cheatAction(game: Game, me: Player): Extra | null {
    const pick = <T,>(a: readonly T[]): T | undefined => a.length === 0 ? undefined : a[Math.floor(game.random() * a.length)];
    const options: (() => Extra | null)[] = [
        () => ({ label: "cheat-lootTop:", run: () => helper.executeDebugLootTopRequest(game, me) }),
        () => ({ label: "cheat-treasureTop:", run: () => helper.executeDebugGainTreasureTopRequest(game, me) }),
        () => {
            const card = pick(game.decks.loot.cards);
            return card === undefined ? null : { label: `cheat-loot:${card.slug}`, run: () => helper.executeDebugLootRequest(game, { cards: [card.jsonAPI] } as never, me) };
        },
        () => {
            const card = pick(game.decks.treasure.cards);
            return card === undefined ? null : { label: `cheat-treasure:${card.slug}`, run: () => helper.executeDebugGainTreasureRequest(game, { cards: [card.jsonAPI] } as never, me) };
        },
        () => ({ label: "cheat-coins:", run: () => helper.executeDebugGainCoinsRequest(game, { coins: 1 + Math.floor(game.random() * 5) } as never, me) }),
        () => {
            const card = pick(game.playerCardsAndGameOwnedCards(me));
            return card === undefined ? null : { label: `cheat-remove:${card.slug}`, run: () => helper.executeDebugRemoveCardsRequest(game, { cards: [card.jsonAPI] } as never, me) };
        },
        () => {
            const card = pick(game.decks.monster.cards);
            const covers = game.encounters.nonAttackedSlots;
            if (card === undefined) return null;
            const toCover = game.random() < 0.3 || covers.length === 0 ? "top" as const : pick(covers)!.jsonAPI;
            return { label: `cheat-monster:${card.slug}`, run: () => helper.executeDebugPutMonsterCardInSlotRequest(game, { card: card.jsonAPI, toCover } as never, me) };
        },
        () => {
            const dice = pick(game.stack.elements.filter(e => e instanceof DiceRoll));
            return dice === undefined ? null : { label: "cheat-dice:", run: () => helper.executeDebugChangeDiceResultRequest(game, { dice: { id: dice.stackId }, value: 1 + Math.floor(game.random() * 6) } as never, me) };
        },
        () => {
            const room = pick(game.decks.room?.cards ?? []);
            const toCover = pick(game.rooms?.activeRooms ?? []);
            return room === undefined || toCover === undefined ? null : { label: `cheat-room:${room.slug}`, run: () => helper.executeDebugPutRoomRequest(game, { card: room.jsonAPI, toCover: toCover.jsonAPI } as never, me) };
        },
        // Any card of the game, whatever its kind and zone (a client can send one): mostly refused.
        () => {
            const card = pick(anyCard(game));
            if (card === undefined) return null;
            const cards = { cards: [card.jsonAPI] } as never;
            const kind = Math.floor(game.random() * 3);
            return kind === 0 ? { label: `cheat-anyLoot:${card.slug}`, run: () => helper.executeDebugLootRequest(game, cards, me) }
                : kind === 1 ? { label: `cheat-anyTreasure:${card.slug}`, run: () => helper.executeDebugGainTreasureRequest(game, cards, me) }
                : { label: `cheat-anyRemove:${card.slug}`, run: () => helper.executeDebugRemoveCardsRequest(game, cards, me) };
        },
    ];
    return firstAvailable(game, options);
}

/** Cards in the players' zones, the shop, the encounters, the rooms and the decks. */
function anyCard(game: Game): Card[] {
    return [
        ...game.players.flatMap((p) => [...p.inPlay, ...p.hand.cards, ...p.souls, ...p.curses]),
        ...game.shop.itemsInShop.filter((c) => c !== undefined),
        ...game.encounters.visible.filter((c) => c !== undefined),
        ...(game.rooms?.activeRooms ?? []),
        ...Object.values(game.decks).flatMap((d) => d === undefined ? [] : [...d.cards.slice(0, 3), ...d.discard.slice(-3)]),
    ] as Card[];
}

/** FUZZ_REFUSED: what a refused request may not change (it is not recorded, a rollback would replay without it). */
function zonesFingerprint(game: Game): string {
    const ids = (cards: readonly (Card | undefined)[]) => cards.map((c) => c?.globalId ?? "-").join(",");
    return JSON.stringify([
        game.players.map((p) => [p.id, ids(p.inPlay), ids(p.hand.cards), ids(p.souls), ids(p.curses), p.coins, p.currentHealthPoints]),
        ids(game.shop.itemsInShop), ids(game.encounters.visible), ids(game.rooms?.activeRooms ?? []),
        Object.entries(game.decks).map(([k, d]) => d === undefined ? k : `${k}:${d.cards.length}/${d.discard.length}`),
        game.stack.elements.length, game.turnHandler.turnId,
    ]);
}

/** The first option that applies, in a random order. */
function firstAvailable(game: Game, options: (() => Extra | null)[]): Extra | null {
    const order = [...options.keys()];
    for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(game.random() * (i + 1));
        [order[i], order[j]] = [order[j]!, order[i]!];
    }
    for (const i of order) {
        const a = options[i]!();
        if (a !== null) return a;
    }
    return null;
}

describe("Random-play invariant fuzz (opt-in: FUZZ_INV=n)", () => {
    it("random bot games keep the game state consistent", async () => {
        const findings: string[] = [];
        const refusals = new Map<string, number>();
        let totalSteps = 0, wins = 0;
        const extraRate = Number(process.env.FUZZ_EXTRA ?? 0);
        const cheatRate = Number(process.env.FUZZ_CHEATS ?? 0);
        // FUZZ_ROUNDTRIP=<probability per quiet step>: see roundTripChecks (1 or more: only once each game is over).
        const roundTripRate = Number(process.env.FUZZ_ROUNDTRIP ?? 0) < 1 ? Number(process.env.FUZZ_ROUNDTRIP ?? 0) : 0;
        const seeds = process.env.FUZZ_SEED ? [process.env.FUZZ_SEED] : Array.from({ length: NB_GAMES }, (_, g) => `inv-${process.env.FUZZ_OFFSET ?? 0}-${g}`);
        for (const seed of seeds) {
            let step = 0;
            let lastAction = "";
            const origRandom = Math.random;
            const origError = console.error;
            const loggedErrors: string[] = [];
            console.error = (...args: unknown[]) => { loggedErrors.push(args.map(a => a instanceof Error ? `${a.message} <- ${a.stack?.split("\n").filter(l => /^\s+at /.test(l)).slice(0, 6).join(" <- ")}` : String(a)).join(" ").slice(0, 1500)); };
            try {
                const playerCount = Number(process.env.FUZZ_PLAYERS ?? 2);
                const setupRng = seedrandom(`${seed}-setup`);
                const between = (min: number, max: number) => min + Math.floor(setupRng() * (max - min + 1));
                // FUZZ_PARAMS: random game parameters within their allowed ranges.
                const parameters = new Map<string, number>(process.env.FUZZ_PARAMS ? [
                    ["nbItemsInShop", between(0, 4)], ["nbEncounters", between(1, 4)], ["deathPenaltyCoins", between(0, 3)],
                    ["deathPenaltyItem", between(0, 2)], ["deathPenaltyLoot", between(0, 2)], ["treasuresOnStart", between(0, 2)],
                    ["lootOnStart", between(0, 5)], ["coinsOnStart", between(0, 10)], ["shopPrice", between(1, 12)],
                    ["maxHandSize", between(1, 10)], ["lootPlayPerTurn", between(1, 3)], ["nbSoulsToWin", between(1, 6)],
                ] : []);
                // FUZZ_DECKS: random card sets and player-count restriction (setupTestGame enables the Requiem cards otherwise).
                if (process.env.FUZZ_DECKS)
                    (parameters as Map<string, unknown>).set("decksConfig", {
                        useRCards: { text: "", value: setupRng() < 0.6 }, useBOXCards: { text: "", value: setupRng() < 0.6 },
                        useRWZCards: { text: "", value: setupRng() < 0.6 }, nbPlayerCardRestriction: { text: "", value: setupRng() < 0.5 },
                    });
                // FUZZ_TEAMS: players share teams (2 against 2, or 2 against 1).
                const teams = process.env.FUZZ_TEAMS && playerCount >= 3 ? (playerCount === 4 ? [1, 2, 1, 2] : [1, 1, 2]) : undefined;
                // FUZZ_CHARS=<slug prefix>: the characters are drawn from those whose slug starts with it (e.g. rwz-).
                let characters: string[] | undefined;
                if (process.env.FUZZ_CHARS) {
                    const pool = [...characterSlugs(process.env.FUZZ_CHARS)];
                    characters = [];
                    while (characters.length < playerCount && pool.length > 0)
                        characters.push(pool.splice(Math.floor(setupRng() * pool.length), 1)[0]!);
                    if (characters.length < playerCount) characters = undefined;
                }
                const { game } = await setupTestGame({ playerCount, randomSeed: seed, rooms: process.env.FUZZ_ROOMS ? "random" : false, bonusSouls: process.env.FUZZ_ROOMS ? "random" : [], parameters, teams, characters });
                game.select = randomSelect;
                game.selectMultiple = randomSelectMultiple;
                // FUZZ_SELECT=edges: half the choices take the fewest options allowed (skips, cancels), a quarter the most.
                if (process.env.FUZZ_SELECT === "edges") {
                    const edgeSelect = (async (player: Player, min: number, max: number, options: unknown[], ...rest: unknown[]) => {
                        const r = game.random();
                        if (r < 0.75 && options.length >= min) {
                            const n = r < 0.5 ? min : Math.min(max, options.length);
                            const shuffled = [...options].sort(() => game.random() - 0.5);
                            return { selected: shuffled.slice(0, n), remaining: shuffled.slice(n) };
                        }
                        return (randomSelect as (...a: unknown[]) => unknown)(player, min, max, options, ...rest);
                    }) as unknown as typeof game.select;
                    game.select = edgeSelect;
                    game.selectMultiple = (async (selections: { player: Player; min: number; max: number; options: unknown[] }[]) =>
                        Promise.all(selections.map(async s => ({ playerId: s.player.id, ...(await (edgeSelect as unknown as (...a: unknown[]) => Promise<object>)(s.player, s.min, s.max, s.options)) })))) as unknown as typeof game.selectMultiple;
                }
                Math.random = game.random;
                const chars = game.players.map(p => p.character.slug).join(",");
                const initialCards = new Set(allZones(game).map(([, c]) => c));
                const bots = game.players.map(p => new Bot(game, p));
                let watched = ""; // FUZZ_WATCH=<slug part>: logs each change of the zones of the matching cards
                if (process.env.FUZZ_WATCH) {
                    // and where a matching card becomes a soul.
                    const addSoul = game.cardHandler.addSoul.bind(game.cardHandler);
                    game.cardHandler.addSoul = ((player: Player, card: { slug: string }, ...rest: unknown[]) => {
                        if (card.slug.includes(process.env.FUZZ_WATCH!))
                            console.log(`WATCH addSoul ${card.slug} -> ${player.id}: ${new Error().stack?.split("\n").slice(2, 12).join(" <- ")}`);
                        return (addSoul as (...args: unknown[]) => unknown)(player, card, ...rest);
                    }) as typeof game.cardHandler.addSoul;
                }
                let watchedListeners = 0;
                if (process.env.FUZZ_WATCH_LISTENER) {
                    // And where each matching listener is unsubscribed.
                    const on = game.emitter.on.bind(game.emitter) as (...args: unknown[]) => () => void;
                    (game.emitter as unknown as { on: unknown }).on = (...args: unknown[]) => {
                        const off = on(...args);
                        if (!String(args[1]).includes(process.env.FUZZ_WATCH_LISTENER!)) return off;
                        return () => {
                            console.log(`WATCH_LISTENER off ${String(args[0])}: ${new Error().stack?.split("\n").slice(2, 14).map(l => l.trim()).join(" <- ")}`);
                            off();
                        };
                    };
                }
                const report = (kind: string) => findings.push(`${seed} [${chars}] step ${step} turn ${game.turnHandler.turnId}: ${kind} | last=${lastAction}`);
                const refuse = (key: string) => refusals.set(key, (refusals.get(key) ?? 0) + 1);
                /** Runs the checks after an action; returns false when the game must stop. */
                const check = (): boolean => {
                    if (process.env.FUZZ_WATCH) {
                        const where = allZones(game).filter(([, c]) => c.slug.includes(process.env.FUZZ_WATCH!)).map(([z, c]) => `${c.slug}#${c.globalId}@${z}`).join(", ");
                        if (where !== watched) console.log(`WATCH step ${step}: ${where || "(none)"} after ${lastAction}`);
                        watched = where;
                    }
                    // FUZZ_WATCH_LISTENER=<text>: logs each change of the number of listeners whose source contains it.
                    if (process.env.FUZZ_WATCH_LISTENER) {
                        const n = [...listenerCallbacks(game).values()].flat().filter(f => String(f).includes(process.env.FUZZ_WATCH_LISTENER!)).length;
                        if (n !== watchedListeners) console.log(`WATCH_LISTENER step ${step} turn ${game.turnHandler.turnId}: ${watchedListeners} -> ${n} after ${lastAction}`);
                        watchedListeners = n;
                    }
                    // FUZZ_TRACE=<player id>: logs that player's hand size and the turn step after each action.
                    if (process.env.FUZZ_TRACE) {
                        const p = game.players.find(x => x.id === process.env.FUZZ_TRACE || process.env.FUZZ_TRACE === "all");
                        if (p) console.log(`TRACE step ${step} turn ${game.turnHandler.turnId} ${game.turnStep} hand=${p.hand.length}/${p.maxHandSize} stack=${game.stack.elements.length} pending=${game.hasPendingSelections} | ${lastAction}`);
                    }
                    const problems = alwaysChecks(game);
                    // Errors the engine catches and only logs (a failed death resolution, a target check...) are bugs too.
                    problems.push(...loggedErrors.splice(0).map(e => `LOGGED ERROR ${e}`));
                    // What the server sends to each client must build and serialize.
                    if (step % 10 === 0 && !game.won && !game.isGameOver)
                        for (const p of game.players) {
                            try { JSON.stringify(game.detailedStateJSON(p)); }
                            catch (e) { problems.push(`SERIALIZE for ${p.id}: ${(e as Error).message.split("\n")[0]} <- ${(e as Error).stack?.split("\n").filter(l => /^\s+at /.test(l)).slice(0, 10).join(" <- ")}`); }
                        }
                    if (game.stack.isEmpty() && !game.hasPendingSelections && !game.hasCallbacks())
                        problems.push(...quiescentChecks(game, initialCards));
                    // Rules, end phase: the active player discards down to their max hand size before the turn passes.
                    // Cards gained after that step (e.g. a room entering play in the room step) stay in hand.
                    if (game.turnHandler.turnId !== turn.id) {
                        if (turn.player.hand.length > turn.player.maxHandSize && !handSizeChecked.has(turn.player) && !game.won)
                            problems.push(`HAND SIZE ${turn.player.id} ended turn ${turn.id} with ${turn.player.hand.length} cards (max ${turn.player.maxHandSize}) and was never asked to discard`);
                        turn = { id: game.turnHandler.turnId, player: game.currentPlayer };
                        handSizeChecked.clear();
                        // FUZZ_LEAKS: a card in a deck or a discard pile keeps no cleaner (its abilities would still listen).
                        // Removed cleaners are replaced by empty placeholders.
                        if (process.env.FUZZ_LISTENERS) {
                            const counts = [...((game.emitter as unknown as { listeners: Map<string, unknown[]> }).listeners.entries())].map(([e, l]) => [e, l.length] as const);
                            const total = counts.reduce((a, [, n]) => a + n, 0);
                            console.log(`LISTENERS ${seed} turn ${game.turnHandler.turnId} total ${total} cardsInPlay ${game.cardsInPlay.length} top ${counts.sort((a, b) => b[1] - a[1]).slice(0, 4).map(([e, n]) => `${e}=${n}`).join(" ")}`);
                        }
                        if (process.env.FUZZ_LISTENERS === "2") {
                            const zoneOf = new Map(allZones(game).map(([z, c]) => [c, z] as const));
                            for (const [event, entries] of (game.emitter as unknown as { listeners: Map<string, { callback: object }[]> }).listeners) {
                                for (const { callback } of entries) {
                                    const c = listenerCard.get(callback);
                                    const zone = c === undefined ? undefined : zoneOf.get(c);
                                    // A monster keeps its "soul gained" listeners when it dies (the soul is gained afterwards): only one per card, see whileYouControlThisSoulEffect.
                                    const keptForItsSoul = c?.type === "monster" && event.startsWith("on:soul:gained");
                                    if (c !== undefined && zone !== undefined && (zone.startsWith("deck:") || zone.startsWith("discard:")) && !game.players.some(p => p.character === c) && !keptForItsSoul)
                                        problems.push(`LISTENER LEAK ${c.slug}#${c.globalId} in ${zone} still listens to ${event}`);
                                }
                            }
                        }
                        // FUZZ_TEMP: an effect shown as lasting "this turn" / "till end of turn" is gone once the turn changed.
                        if (process.env.FUZZ_TEMP)
                            for (const e of [...game.players, ...game.encounters.monsters])
                                for (const t of e.temporaryEffects) {
                                    const card = game.getCardByGlobalId(t.card.globalId);
                                    // The ability's own text when the effect says which one (a card may have a "till end of
                                    // turn" ability and another that lasts: a level's "first instance each turn" shield).
                                    const text = ((t.visualEffectBox as { description?: string } | undefined)?.description ?? (card?.effectOutcomes ?? []).join(" ")).toLowerCase();
                                    // Spelunking Pack's own effect lasts; the "this turn" texts are those of its gained abilities.
                                    if (t.card.slug === "rwz-spelunking_pack") continue;
                                    if (/till end of turn|this turn|till the end of the turn/.test(text) && !/next turn|start of your next/.test(text))
                                        problems.push(`STALE TEMPORARY EFFECT on ${e.id} from ${t.card.slug} (issuer ${t.issuer}): ${text.slice(0, 160)}`);
                                }
                        if (process.env.FUZZ_LEAKS)
                            for (const [zone, c] of allZones(game))
                                if ((zone.startsWith("deck:") || zone.startsWith("discard:")) && !game.players.some(p => p.character === c)) {
                                    const live = c.cleaners.filter(f => f.toString().replace(/\s/g, "") !== "()=>{}");
                                    if (live.length > 0)
                                        problems.push(`LEAK ${c.slug}#${c.globalId} in ${zone} keeps ${live.length} cleaner(s): ${live.map(f => f.toString().replace(/\s+/g, " ").slice(0, 120)).join(" || ")}`);
                                }
                    }
                    for (const p of problems) { report(p); }
                    return problems.length === 0;
                };
                let turn = { id: game.turnHandler.turnId, player: game.currentPlayer };
                const handSizeChecked = new Set<Player>();
                // Nothing changes the shop's own price; "the next shop item you purchase this turn costs x" (Credit Card)
                // gives a price override that ends with its turn.
                if (process.env.FUZZ_TEMP)
                    game.emitter.on("on:turn:start", () => {
                        if (game.shop.shopPrice !== game.gameParameters.shopPrice.value)
                            report(`SHOP PRICE ${game.shop.shopPrice} as turn ${game.turnHandler.turnId} starts (normal ${game.gameParameters.shopPrice.value})`);
                        const stale = game.shop.priceOverrides.filter((o) => o.turnId < game.turnHandler.turnId);
                        if (stale.length > 0)
                            report(`STALE PRICE OVERRIDE as turn ${game.turnHandler.turnId} starts: ${stale.map((o) => `${o.player?.id ?? "anyone"}=${o.price} (turn ${o.turnId})`).join(", ")}`);
                    });
                const verifyHandSize = game.verifyHandSize.bind(game);
                game.verifyHandSize = async (player: Player) => { handSizeChecked.add(player); await verifyHandSize(player); };
                for (step = 0; step < MAX_STEPS && game.turnHandler.round < MAX_ROUNDS && !game.isGameOver && !game.won; step++) {
                    const current = bots.find(b => b.me === game.currentPlayer)!;
                    const bot = game.random() < 0.9 ? current : bots[Math.floor(game.random() * bots.length)]!;
                    const extra = (extraRate > 0 && game.random() < extraRate ? extraAction(game, bot.me) : null)
                        ?? (cheatRate > 0 && game.random() < cheatRate ? cheatAction(game, bot.me) : null);
                    if (extra !== null) {
                        lastAction = `${bot.me.id}:EXTRA:${extra.label} top=${game.stack.peek()?.debugLogs ?? ""}`;
                        const before = process.env.FUZZ_REFUSED ? zonesFingerprint(game) : "";
                        try {
                            await extra.run();
                        } catch (e) {
                            if (e instanceof GameError) {
                                if (process.env.FUZZ_REFUSED && zonesFingerprint(game) !== before)
                                    report(`REFUSED BUT CHANGED ${extra.label}: ${e.message}`);
                                const [kind, slug] = extra.label.split(":");
                                refuse(`EXTRA ${kind}${kind === "insert" || kind === "give" ? "" : `:${slug}`}: ${e.message} ${JSON.stringify(e.translation ?? "")}`);
                                if (/Game is over/.test(e.message)) break;
                                continue;
                            }
                            report(`CRASH ${(e as Error).stack?.split("\n").slice(0, 8).join(" <- ")}`);
                            break;
                        }
                        if (!check()) break;
                        continue;
                    }
                    const action = bot.randomFeasibleAction;
                    if (action === null) {
                        if (bot !== current) continue;
                        if (bots.every(b => b.randomFeasibleAction === null)) {
                            report(`SOFTLOCK stack=${game.stack.elements.map(e => e.debugLogs).join(" | ")} pending=${game.hasPendingSelections} callbacks=${game.hasCallbacks()} turnStep=${game.turnStep}`);
                            break;
                        }
                        continue;
                    }
                    if (action.type === ActionType.PURCHASE) {
                        const choices = (["top", ...game.shop.cardsOnTop.map((_, i) => i)] as ("top" | number)[]).filter(i => game.actions.canPurchase(bot.me, i) === true);
                        (action as PurchaseAction).index = choices.length > 0 ? choices[Math.floor(game.random() * choices.length)]! : 0;
                    } else if (action.type === ActionType.USE_ITEM) {
                        const a = action as UseItemAction;
                        const r = TargetBuilder.buildRandomValidTargets(game, bot.me, a.item, "inPlay");
                        if (typeof r === "string") continue;
                        a.targets = r.targets; a.index = r.index;
                    } else if (action.type === ActionType.PLAY_LOOT) {
                        const a = action as PlayLootAction;
                        const card = bot.me.hand.playableCards[a.index]!;
                        const r = TargetBuilder.buildRandomValidTargets(game, bot.me, card, "hand");
                        if (typeof r === "string") continue;
                        a.targets = r.targets;
                    }
                    lastAction = `${bot.me.id}:${action.type}:${action.type === ActionType.USE_ITEM ? (action as UseItemAction).item.slug : action.type === ActionType.PLAY_LOOT ? bot.me.hand.playableCards[(action as PlayLootAction).index]?.slug : ""} top=${game.stack.peek()?.debugLogs ?? ""}`;
                    const before = process.env.FUZZ_REFUSED ? zonesFingerprint(game) : "";
                    try {
                        await action.execute(game);
                    } catch (e) {
                        if (e instanceof GameError) {
                            if (process.env.FUZZ_REFUSED && zonesFingerprint(game) !== before)
                                report(`REFUSED BUT CHANGED ${action.type}: ${e.message}`);
                            refuse(`${action.type}: ${e.message}`);
                            if (/Game is over/.test(e.message)) break;
                            continue;
                        }
                        report(`CRASH ${(e as Error).stack?.split("\n").slice(0, 8).join(" <- ")}`);
                        break;
                    }
                    if (!check()) break;
                    // FUZZ_ROUNDTRIP: at a quiet moment, now and then, check the items' round trips and end the game there.
                    if (roundTripRate > 0 && game.random() < roundTripRate && game.stack.isEmpty() && !game.hasPendingSelections && !game.hasCallbacks()) break;
                }
                totalSteps += step;
                if (game.won) wins++;
                if (process.env.FUZZ_ROUNDTRIP) {
                    lastAction = "ROUNDTRIP at the end of the game";
                    const problems = roundTripChecks(game);
                    problems.push(...loggedErrors.splice(0).map(e => `LOGGED ERROR ${e}`));
                    for (const p of problems) report(p);
                }
            } catch (e) {
                findings.push(`${seed}: SETUP/OUTER ${(e as Error).stack?.split("\n").slice(0, 6).join(" <- ")}`);
            } finally {
                Math.random = origRandom;
                console.error = origError;
            }
        }
        const summary = { games: seeds.length, totalSteps, wins, roundTrips, roundTripsInconclusive, findings, refusals: Object.fromEntries([...refusals].sort((a, b) => b[1] - a[1])) };
        if (process.env.FUZZ_OUT) fs.writeFileSync(process.env.FUZZ_OUT, JSON.stringify(summary, null, 1));
        else if (findings.length > 0) console.log("FUZZ FINDINGS:\n" + findings.join("\n"));
    }, 3_600_000);
});
