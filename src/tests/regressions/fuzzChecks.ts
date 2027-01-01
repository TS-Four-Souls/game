import type { Card } from "@/models/cards";
import type { Player } from "@/models/entities/player";
import { Game } from "@/models/game";
import { TargetBuilder } from "@/models/targetBuilder";
import { EffectInterface } from "@/models/effects/effects";
import { GameEventEmitter } from "@/models/eventEmmitter";
import { DiceRoll } from "@/models/stackElement";
import * as helper from "@/utils/gameRequestHelpers";
import { allZones, duplicates, zoneMarkerProblems } from "./zones";
import { zoneConflicts } from "@/models/zones";

/**
 * The random-play fuzzes' checks and extra requests (invariant_fuzz.test.ts, customSetBotGames.test.ts): what must hold
 * after each step, the actions the bots never take, the cheat requests, the items' round trips.
 */

/** How many round trips were made, and how many proved nothing (roundTripChecks). */
export type RoundTripCounts = { done: number; inconclusive: number };

/**
 * Tags each event listener with the card whose abilities subscribed it (installed once), so that a listener of a card
 * in a deck or a discard pile (its abilities still listening) can be reported: the map from listener to card.
 */
let listenerCard: WeakMap<object, Card> | undefined;
export function tagListenerCards(): WeakMap<object, Card> {
    if (listenerCard !== undefined) return listenerCard;
    const tags = (listenerCard = new WeakMap<object, Card>());
    const subscribing: (Card | undefined)[] = [];
    // A "while …" ability turned on as the state is checked is its own card's, not the one being subscribed (that card
    // setting up dispatched the state: "… must attack an additional time this turn" turning on another card's "while
    // you control this soul, …").
    const proto = Game.prototype as unknown as { checkState: () => void };
    const checkState = proto.checkState;
    proto.checkState = function (this: Game) {
        subscribing.push(undefined);
        try { return checkState.call(this); } finally { subscribing.pop(); }
    };
    const subscribeAll = EffectInterface.prototype.subscribeAll;
    EffectInterface.prototype.subscribeAll = function (this: EffectInterface, ...args: Parameters<typeof subscribeAll>) {
        subscribing.push((this as unknown as { it: Card }).it);
        try { return subscribeAll.apply(this, args); } finally { subscribing.pop(); }
    };
    const on = GameEventEmitter.prototype.on;
    GameEventEmitter.prototype.on = function (this: GameEventEmitter, event: never, callback: never) {
        const card = subscribing.at(-1);
        if (card !== undefined) tags.set(callback as object, card);
        return on.call(this, event, callback);
    } as typeof on;
    return tags;
}

/** Where an object sits in the game's object graph (to explain a "lost" card). */
export function findPaths(root: unknown, target: unknown, maxPaths = 3): string[] {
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
export function quiescentChecks(game: Game, initialCards: Set<Card>): string[] {
    // A dying monster may briefly be in its old slot and a new one (e.g. Ballos): only check once nothing is pending.
    const zones = allZones(game);
    const out: string[] = duplicates(game, zones).map(d => `DUPLICATE ${d}`);
    const now = new Set<Card>();
    for (const [, c] of zones)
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
export function alwaysChecks(game: Game): string[] {
    const out: string[] = [];
    for (const p of game.players) {
        if (p.coins < 0) out.push(`NEGATIVE coins ${p.id}: ${p.coins}`);
        if (p.currentHealthPoints < 0 || p.currentHealthPoints > Math.max(p.healthPoints, 0))
            out.push(`HP out of range ${p.id}: ${p.currentHealthPoints}/${p.healthPoints}`);
    }
    for (const m of game.encounters.monsters)
        if (m.currentHealthPoints < 0 || m.currentHealthPoints > Math.max(m.healthPoints, 0))
            out.push(`HP out of range monster ${m.card.slug}: ${m.currentHealthPoints}/${m.healthPoints}`);
    const zones = allZones(game);
    for (const [zone, c] of zones) {
        const n = c.counters?.value("normal");
        if (typeof n === "number" && n < 0) out.push(`NEGATIVE counters ${c.slug} in ${zone}: ${n}`);
    }
    out.push(...zoneMarkerProblems(game, zones));
    out.push(...zoneConflicts.splice(0)); // a card put into a zone while still in another (see ZoneMarker.enter)
    return out;
}

/** The effects making a player attackable (card and evasion, sorted), or undefined when there is none. */
export function attackableReasons(p: Player): string | undefined {
    const reasons = (p as unknown as { _attackableHandler: { reasons: { source: { card: { slug: string } }, evasion: number }[] } })._attackableHandler.reasons;
    return reasons.length === 0 ? undefined : reasons.map(r => `${r.source.card.slug}:${r.evasion}`).sort().join(",");
}

/** The stats an item's abilities may change, for every player and monster, and the number of listeners. */
/** A player's max hand size, or the "your max hand size is X" effects on them, in any order (the latest one applies). */
function maxHandSizes(p: Game["players"][number]): number | string {
    const overrides = (p as unknown as { _maxHandSizeOverrides: { value: number }[] })._maxHandSizeOverrides;
    return overrides.length === 0 ? p.maxHandSize : overrides.map(o => o.value).sort().join("/");
}

export function statsFingerprint(game: Game): string {
    const listeners = Object.fromEntries([...(game.emitter as unknown as { listeners: Map<string, unknown[]> }).listeners.entries()].filter(([, l]) => l.length > 0).map(([e, l]) => [e, l.length]).sort());
    return JSON.stringify({
        // A "first roll each turn" bonus (Cancer) stays shown after the first roll till the next one starts; subscribed
        // again after that first roll, it isn't added: the same rolls get it either way, so it's only compared before.
        // An attackable player's evasion is the latest effect's (The Mark, The Nail): an item subscribed again is the
        // latest, so the effects themselves are compared, in any order. So are "your max hand size is X" effects.
        players: game.players.map(p => [p.id, p.attackPoints, p.healthPoints, attackableReasons(p) ?? p.evasion,
            p.attackRollThisTurn === 0 ? p.attackDiceModifier : "-", p.rollThisTurn === 0 ? p.diceModifier : "-", maxHandSizes(p),
            p.canSeeTopOfLootDeck, p.canSeeTopOfTreasureDeck, p.canPlayTopOfLootDeck, p.remainingLootPlay, p.remainingPurchaseThisTurn,
            p.canIUseLootThisTurn, p.canIActivateThisTurn, p.attackable, p.mayAttackForFree.length,
            // Names and eternal (a rename or "gains eternal" that never ends), in any order (a round trip re-adds the item last).
            p.inPlay.map(i => `${i.name}${i.eternal ? "*" : ""}`).sort().join(",")]),
        monsters: game.encounters.monsters.map(m => [m.card.slug, m.attackPoints, m.healthPoints, m.evasion, m.attackDiceModifier]),
        listeners,
    });
}

/** Each listener callback, by event. */
export function listenerCallbacks(game: Game): Map<string, unknown[]> {
    return new Map([...(game.emitter as unknown as { listeners: Map<string, { callback: unknown }[]> }).listeners.entries()].map(([e, l]) => [e, l.map(x => x.callback)]));
}

/** The listeners lost or added since `before`, with their source (to find the ability they belong to). */
export function listenerDiff(before: Map<string, unknown[]>, game: Game): string {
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
/**
 * Each check waits for the microtasks queued meanwhile: a card's cleaner may take its listener off a moment after it leaves
 * play (giveThisToAnotherPlayerInsteadOfDiscardEffect), and compared at once it looked kept.
 */
export async function roundTripChecks(game: Game, counts: RoundTripCounts): Promise<string[]> {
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
            counts.done++;
            const hadLost = (item as unknown as { _lostAbilities: unknown })._lostAbilities !== null;
            const before = statsFingerprint(game);
            const callbacksBefore = listenerCallbacks(game);
            // A soul gained on the way (Soul of Guppy: the other player controlled two Guppy items for a moment) is a real
            // gain, not undone by the way back: such a round trip proves nothing.
            const souls = () => game.players.map(x => x.souls.length).join(",");
            const soulsBefore = souls();
            // Another item's abilities that come back on the way (it was a copy made by this item, "each item has ↷ … and loses
            // all other abilities") apply for good, to this item too: such a round trip proves nothing.
            const copies = () => game.players.flatMap(x => x.inPlay.filter(c => c !== item && c.isCopyOfAnotherCard).map(c => c.globalId)).join(",");
            const copiesBefore = copies();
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
                await Promise.resolve();
                const after = statsFingerprint(game);
                if (after !== before && (dropped > 0 || souls() !== soulsBefore)) { counts.inconclusive++; return out; }
                if (after !== before) { out.push(`ROUNDTRIP control ${item.slug}#${item.globalId} of ${p.id}${hadLost ? " (had lost its abilities)" : ""}${dropped > 0 ? ` (${dropped} stack effects cancelled)` : ""}: ${before} -> ${after}${listenerDiff(callbacksBefore, game)}`); return out; }
            }
            // Swapped with an item of another player and back (Decoy, Placebo...): two changes of control at once, both
            // items leaving their controllers before either arrives (an ability counting the other item sees both moves).
            // Only non-eternal items are swapped (every swap says so).
            const swapWith = other?.inPlay[counts.done % Math.max(1, other.inPlay.length)];
            if (other !== undefined && swapWith !== undefined && !cowActive && !item.eternal && !swapWith.eternal) {
                const ok = step("swap", () => {
                    game.cardHandler.swapItems(item, swapWith);
                    game.cardHandler.swapItems(item, swapWith);
                });
                dropNew();
                if (!ok) return out;
                await Promise.resolve();
                const after = statsFingerprint(game);
                if (after !== before && (dropped > 0 || souls() !== soulsBefore)) { counts.inconclusive++; return out; }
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
                await Promise.resolve();
                const after = statsFingerprint(game);
                if (after !== before && (dropped > 0 || souls() !== soulsBefore || copies() !== copiesBefore)) { counts.inconclusive++; return out; }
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
                await Promise.resolve();
                const after = statsFingerprint(game);
                if (after !== before && (dropped > 0 || souls() !== soulsBefore)) { counts.inconclusive++; return out; }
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
            await Promise.resolve();
            const after = statsFingerprint(game);
            if (after !== before && (dropped > 0 || souls() !== soulsBefore)) { counts.inconclusive++; return out; }
                if (after !== before) { out.push(`ROUNDTRIP leave ${item.slug}#${item.globalId} of ${p.id}${hadLost ? " (had lost its abilities)" : ""}${dropped > 0 ? ` (${dropped} stack effects cancelled)` : ""}: ${before} -> ${after}${listenerDiff(callbacksBefore, game)}`); return out; }
        }
    // A loot card given to another player and given back (Hand Me Downs, Chaos...): abilities that depend on the hand
    // (Empty Vessel's 0 loot cards, "for each loot card in your hand") must be as before, and so must their listeners.
    for (const p of game.players) {
        const other = game.players.find(o => o !== p);
        const card = p.hand.cards[counts.done % Math.max(1, p.hand.cards.length)];
        if (other === undefined || card === undefined) continue;
        // 10 loot cards in hand earns a bonus soul (Soul of Greed...): a real gain, not undone by giving the card back.
        if (other.hand.cards.length + 1 >= 10) continue;
        counts.done++;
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
        await Promise.resolve();
        const after = statsFingerprint(game);
        // A bonus soul gained on the way (10 loot cards, 25¢...) is a real gain: inconclusive.
        if (after !== before && (dropped > 0 || game.players.map(x => x.souls.length).join(",") !== soulsBefore)) { counts.inconclusive++; return out; }
        if (after !== before) { out.push(`ROUNDTRIP hand ${card.slug}#${card.globalId} of ${p.id} via ${other.id}${dropped > 0 ? ` (${dropped} stack effects cancelled)` : ""}: ${before} -> ${after}${listenerDiff(callbacksBefore, game)}`); return out; }
    }
    // A character losing all its abilities and regaining them (Cow on a Trash Farm): every static bonus back once.
    for (const p of game.players) {
        const ch = p.character;
        if (ch === undefined || (ch as unknown as { _lostAbilities: unknown })._lostAbilities !== null) continue;
        counts.done++;
        const stackBefore = new Set(game.stack.elements);
        const before = statsFingerprint(game);
        const callbacksBefore = listenerCallbacks(game);
        const soulsBefore = game.players.map(x => x.souls.length).join(",");
        try { ch.loseAllAbilities()(); } catch (e) { out.push(`ROUNDTRIP character ${ch.slug} of ${p.id}: threw ${(e as Error).message}`); return out; }
        let dropped = 0;
        for (const el of game.stack.elements) if (!stackBefore.has(el)) { dropped++; game.stack.cancelElement(el); }
        await Promise.resolve();
        const after = statsFingerprint(game);
        if (after !== before && (dropped > 0 || game.players.map(x => x.souls.length).join(",") !== soulsBefore)) { counts.inconclusive++; return out; }
        if (after !== before) { out.push(`ROUNDTRIP character ${ch.slug} of ${p.id}${dropped > 0 ? ` (${dropped} stack effects cancelled)` : ""}: ${before} -> ${after}${listenerDiff(callbacksBefore, game)}`); return out; }
    }
    // Losing every ¢ and getting them back (given, no gain replacement): abilities that depend on the ¢ (Empty Vessel's
    // 0¢, "for every 5¢ you have") must be as before.
    for (const p of game.players) {
        if (p.coins === 0) continue;
        counts.done++;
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
        await Promise.resolve();
        const after = statsFingerprint(game);
        if (p.coins !== coins) continue; // some ¢ couldn't be lost, or were replaced: not a round trip
        // A bonus soul gained on the way (10 loot cards, 25¢...) is a real gain: inconclusive.
        if (after !== before && (dropped > 0 || game.players.map(x => x.souls.length).join(",") !== soulsBefore)) { counts.inconclusive++; return out; }
        if (after !== before) { out.push(`ROUNDTRIP coins ${coins}¢ of ${p.id}${dropped > 0 ? ` (${dropped} stack effects cancelled)` : ""}: ${before} -> ${after}${listenerDiff(callbacksBefore, game)}`); return out; }
    }
    return out;
}

export type Extra = { label: string; run: () => unknown };

/** A random action the bots never take, sent through the same checks as a player's request, or null when none is possible. */
export function extraAction(game: Game, me: Player): Extra | null {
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
export function cheatAction(game: Game, me: Player): Extra | null {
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
export function anyCard(game: Game): Card[] {
    return [
        ...game.players.flatMap((p) => [...p.inPlay, ...p.hand.cards, ...p.souls, ...p.curses]),
        ...game.shop.itemsInShop.filter((c) => c !== undefined),
        ...game.encounters.visible.filter((c) => c !== undefined),
        ...(game.rooms?.activeRooms ?? []),
        ...Object.values(game.decks).flatMap((d) => d === undefined ? [] : [...d.cards.slice(0, 3), ...d.discard.slice(-3)]),
    ] as Card[];
}

/** FUZZ_REFUSED: what a refused request may not change (it is not recorded, a rollback would replay without it). */
export function zonesFingerprint(game: Game): string {
    const ids = (cards: readonly (Card | undefined)[]) => cards.map((c) => c?.globalId ?? "-").join(",");
    return JSON.stringify([
        game.players.map((p) => [p.id, ids(p.inPlay), ids(p.hand.cards), ids(p.souls), ids(p.curses), p.coins, p.currentHealthPoints]),
        ids(game.shop.itemsInShop), ids(game.encounters.visible), ids(game.rooms?.activeRooms ?? []),
        Object.entries(game.decks).map(([k, d]) => d === undefined ? k : `${k}:${d.cards.length}/${d.discard.length}`),
        game.stack.elements.length, game.turnHandler.turnId,
    ]);
}

/** The first option that applies, in a random order. */
export function firstAvailable(game: Game, options: (() => Extra | null)[]): Extra | null {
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

/**
 * Checks once the turn changed: no card in a deck or a discard pile still listens to events (listenerCard, see
 * tagListenerCards) or keeps a cleaner (cleaners), and no effect shown as lasting "this turn" is left (temporary). With a
 * set for temporary, only those effects are checked: the ones there before the step that changed the turn (a "till end of
 * turn" effect given as the new turn starts is that turn's).
 */
/** The temporary effects on players and monsters now (turnChangeChecks' temporary). */
export function temporaryEffectsNow(game: Game): Set<object> {
    return new Set([...game.players, ...game.encounters.monsters].flatMap(e => e.temporaryEffects));
}

export function turnChangeChecks(game: Game, what: { listenerCard?: WeakMap<object, Card>; temporary?: boolean | ReadonlySet<object>; cleaners?: boolean }): string[] {
    const problems: string[] = [];
    if (what.listenerCard !== undefined) {
        const zoneOf = new Map(allZones(game).map(([z, c]) => [c, z] as const));
        for (const [event, entries] of (game.emitter as unknown as { listeners: Map<string, { callback: object }[]> }).listeners) {
            for (const { callback } of entries) {
                const c = what.listenerCard.get(callback);
                const zone = c === undefined ? undefined : zoneOf.get(c);
                // A monster keeps its "soul gained" listeners when it dies (the soul is gained afterwards): only one per card, see whileYouControlThisSoulEffect.
                const keptForItsSoul = c?.type === "monster" && event.startsWith("on:soul:gained");
                if (c !== undefined && zone !== undefined && (zone.startsWith("deck:") || zone.startsWith("discard:")) && !game.players.some(p => p.character === c) && !keptForItsSoul)
                    problems.push(`LISTENER LEAK ${c.slug}#${c.globalId} in ${zone} still listens to ${event}`);
            }
        }
    }
    // An effect shown as lasting "this turn" / "till end of turn" is gone once the turn changed.
    if (what.temporary)
        for (const e of [...game.players, ...game.encounters.monsters])
            for (const t of e.temporaryEffects) {
                if (what.temporary !== true && !what.temporary.has(t)) continue;
                const card = game.getCardByGlobalId(t.card.globalId);
                // The ability's own text when the effect says which one (a card may have a "till end of
                // turn" ability and another that lasts: a level's "first instance each turn" shield).
                const text = ((t.visualEffectBox as { description?: string } | undefined)?.description ?? (card?.effectOutcomes ?? []).join(" ")).toLowerCase();
                // Spelunking Pack's own effect lasts; the "this turn" texts are those of its gained abilities.
                if (t.card.slug === "rwz-spelunking_pack") continue;
                // A copied ability's effect is shown with the copier's text, whose "till end of turn" may be another
                // part's ("Choose one- Rewards are doubled till end of turn. / This copies a ↷ ability …" copying "+1 to
                // your next roll", which lasts till that roll).
                if (/\bcopies\b/.test(text)) continue;
                // "+2 to your next roll" lasts till that roll, whatever turn it is: with no box to tell them apart, a text
                // that has one too isn't checked.
                if (/till end of turn|this turn|till the end of the turn/.test(text) && !/next turn|start of your next|next (attack )?roll/.test(text))
                    problems.push(`STALE TEMPORARY EFFECT on ${e.id} from ${t.card.slug} (issuer ${t.issuer}): ${text.slice(0, 160)}`);
            }
    if (what.cleaners)
        for (const [zone, c] of allZones(game))
            if ((zone.startsWith("deck:") || zone.startsWith("discard:")) && !game.players.some(p => p.character === c)) {
                const live = c.cleaners.filter(f => f.toString().replace(/\s/g, "") !== "()=>{}");
                if (live.length > 0)
                    problems.push(`LEAK ${c.slug}#${c.globalId} in ${zone} keeps ${live.length} cleaner(s): ${live.map(f => f.toString().replace(/\s+/g, " ").slice(0, 120)).join(" || ")}`);
            }
    return problems;
}
