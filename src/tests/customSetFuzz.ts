import { ActionType, Bot, type PlayLootAction, type PurchaseAction, type UseItemAction } from "@/models/bots";
import type { Card } from "@/models/cards";
import { applyCustomSetRecords, customManifestHash, validateCustomSet } from "@/models/customSets";
import type { Player } from "@/models/entities/player";
import { Game } from "@/models/game";
import { GameError } from "@/models/GameError";
import { GameParameters } from "@/models/gameParameters";
import { TargetBuilder } from "@/models/targetBuilder";
import { detailedStateSchema } from "@/shared/api";
import { CUSTOM_SLUG_PREFIX, type CustomSetManifest } from "@/shared/customCards";
import { shuffle } from "@/utils/auxiliary";
import { strictEnglish } from "@/utils/englishMessages";
import * as helper from "@/utils/gameRequestHelpers";
import { loadGameFromLogs } from "@/utils/loadGameFromLogs";
import { jsonLosses, throughJson } from "./loadGame/jsonLoss";
import { sendRandomRequest } from "./loadGame/simulationHelpers";
import { CARD_IDS, randomCustomSet } from "./randomCustomSet";
import { random } from "./randomAbilities";
import {
    alwaysChecks, cheatAction, extraAction, quiescentChecks, roundTripChecks, tagListenerCards, temporaryEffectsNow, turnChangeChecks, zonesFingerprint,
    type Extra, type RoundTripCounts,
} from "./regressions/fuzzChecks";
import { allZones } from "./regressions/zones";
import { zoneConflicts } from "@/models/zones";
import { randomSelect, randomSelectMultiple, setupTestGame } from "./testHelpers";

/**
 * Lets what a request left running go on (simulationHelpers' idle, with setImmediate: the engine waits with it, see
 * Game.waitUntilSettled, and a timer of 0 ms takes 1 ms in Bun, which made most of a replay's time).
 */
const idle = async () => { for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve)); };

/**
 * Games with a random custom set (randomCustomSet.ts), for the custom set bot games (customSetBotGames.test.ts,
 * CUSTOM_CARDS_PLAN.md §9). Each seed gives its set and its game, whatever ran before in the process.
 *
 * playCustomSetGame: 2 to 4 bots play with every kind of custom card in the decks (a player has the custom character),
 * rooms and bonus souls, as players would, plus requests the bots never make and cheats. After each step: every player's
 * state is built and serialized, the stats hold, a refused request changed nothing; whenever nothing is pending: no card
 * is in two places or lost, no dead monster or player is left; once a turn changed: no card in a deck or a discard pile
 * still listens, nothing "till end of turn" is left; at the end, every item makes round trips.
 *
 * replayCustomSetGame: a game started and played as the server does (requests and prompts), saved now and then and
 * loaded from its log with its custom set: each player's view and the decks must be the same.
 */

/** See CustomFuzzOptions.maxStack. */
export const MAX_STACK = 400;

/** "BIG STACK …" with the cards of the effects on top (what loops), or null while the stack is under the limit. */
export function bigStack(game: Game, max: number): string | null {
    const elements = game.stack.elements;
    if (elements.length <= max) return null;
    const cards = new Map<string, number>();
    for (const e of elements.slice(-100)) {
        const card = (e as unknown as { data?: { it?: Card } }).data?.it?.slug ?? e.debugLogs.split(" ").slice(0, 3).join(" ");
        cards.set(card, (cards.get(card) ?? 0) + 1);
    }
    return `BIG STACK over ${max} effects (a loop? look at it by hand): the last 100 from ${[...cards].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([c, n]) => `${c} x${n}`).join(", ")}`;
}

export interface CustomFuzzOptions {
    steps: number;
    rounds: number;
    /** Probability per step of a request the bots never make (fuzzChecks extraAction). */
    extra: number;
    /** Probability per step of a cheat request. */
    cheats: number;
    /** Each player's state serialized after every step (else every 10 steps). */
    serializeEach: boolean;
    /** The items' round trips once the game is over. */
    roundTrips: boolean;
    /** Each action taken, in the result. */
    trace: boolean;
    /**
     * A stack of more than this many effects stops the game, reported as "BIG STACK" (most often a loop in a card's design:
     * a game then spends minutes on it, each step slower than the last): to look at by hand.
     */
    maxStack?: number;
    /** Ids of the set's cards left out (fuzzNight's shrinking). Never the character or its eternal card. */
    without?: readonly string[];
    /** Another game of the same set (fuzzNight's shrinking): 0, the default, is the seed's own game. */
    variant?: number;
    /** This set instead of the seed's (a corpus entry, fuzzCorpus.ts): the seed still gives the players and the game. */
    manifest?: CustomSetManifest;
    /**
     * The set's cards in play from the start, as much as possible (a corpus entry's focus games): each player has a copy of
     * every custom item in play (eternal with `eternal`: nothing takes it away) and its custom loot cards in hand.
     */
    focus?: { eternal: boolean };
    /**
     * Uses of one ability of one item a bot makes in a turn, at most (Bot.MAX_SAME_ABILITY_USES_PER_TURN by default).
     * Infinity: none, as the bots played before it (a corpus entry found then replays its game).
     */
    sameAbilityUses?: number;
}

export const DEFAULT_OPTIONS: CustomFuzzOptions = { steps: 1500, rounds: 12, extra: 0.05, cheats: 0.02, serializeEach: true, roundTrips: true, trace: false, maxStack: MAX_STACK,
    sameAbilityUses: Bot.MAX_SAME_ABILITY_USES_PER_TURN };

export interface CustomFuzzResult {
    problems: string[];
    steps: number;
    round: number;
    /** Custom cards that left their deck, and all of them. */
    used: number;
    total: number;
    won: boolean;
    trace: string[];
}

const OFFICIAL_CHARACTERS = ["b2-isaac", "b2-maggy", "b2-cain", "b2-judas", "b2-blue_baby", "b2-eve", "b2-samson", "b2-lazarus", "b2-lilith", "b2-the_forgotten"];

/** The set of that seed (or the one given), checked as an upload is: its engine cards, or why it is refused. */
export function customFuzzSet(seed: number, without: readonly string[] = [], given?: CustomSetManifest, focus?: CustomFuzzOptions["focus"]): { manifest: CustomSetManifest; cards: ReturnType<typeof validateCustomSet> } {
    const full = given ?? randomCustomSet(seed);
    let manifest = without.length === 0 ? full : { ...full, cards: full.cards.filter(c => !without.includes(c.id)) };
    if (focus) manifest = focusManifest(manifest, playerCountOf(seed), focus.eternal);
    return { manifest, cards: validateCustomSet(manifest) };
}

/** A copy of every treasure item for each player (eternal with `eternal`), and 2 of every loot card. */
export function focusManifest(manifest: CustomSetManifest, players: number, eternal: boolean): CustomSetManifest {
    return {
        ...manifest,
        cards: manifest.cards.map(c => c.type === "treasure" ? { ...c, count: Math.max(c.count, players), ...(eternal ? { eternal: true } : {}) }
            : c.type === "loot" ? { ...c, count: Math.max(c.count, 2) } : c) as CustomSetManifest["cards"],
    };
}

export const playerCountOf = (seed: number) => 2 + (seed % 3);

/** The characters of that seed: one player has the custom character, the others official ones. */
export function charactersOf(seed: number, manifest: CustomSetManifest): string[] {
    const r = random(seed * 7 + 3);
    const pool = [...OFFICIAL_CHARACTERS];
    const count = playerCountOf(seed);
    const characters = Array.from({ length: count }, () => pool.splice(Math.floor(r() * pool.length), 1)[0]!);
    characters[seed % count] = `${CUSTOM_SLUG_PREFIX}${manifest.id}-${CARD_IDS.character}`;
    return characters;
}

/**
 * A deck empty even with its discard shuffled in ends the game (Deck.drawCardAt throws as it ends it), and what still
 * resolved is refused then ("Game is over"): not a problem.
 */
function endedByAnEmptyDeck(game: { isGameOver: boolean }, logged: string): boolean {
    return game.isGameOver && (logged.includes("Cannot draw card at position") || logged.includes("Game is over"));
}

/** Runs f with Math.random, crypto.randomUUID and console.error the game's own, restored afterwards. */
async function isolated<T>(game: { random: () => number }, logged: string[], f: () => Promise<T>): Promise<T> {
    const originalRandom = Math.random;
    const originalUuid = crypto.randomUUID;
    const originalError = console.error;
    let uuid = 0;
    Math.random = () => game.random();
    crypto.randomUUID = (() => `fuzz-${(uuid++).toString(36)}`) as typeof crypto.randomUUID;
    console.error = (...args: unknown[]) => {
        logged.push(args.map(a => (a instanceof Error ? `${a.message} <- ${a.stack?.split("\n").filter(l => /^\s+at /.test(l)).slice(0, 5).join(" <- ")}` : String(a))).join(" ").slice(0, 800));
    };
    try { return await f(); } finally {
        Math.random = originalRandom;
        crypto.randomUUID = originalUuid;
        console.error = originalError;
    }
}

export async function playCustomSetGame(seed: number, options: CustomFuzzOptions = DEFAULT_OPTIONS): Promise<CustomFuzzResult> {
    const { manifest, cards: result } = customFuzzSet(seed, options.without, options.manifest, options.focus);
    const empty = { steps: 0, round: 0, used: 0, total: 0, won: false, trace: [] };
    // What the catalogue accepts, an upload accepts.
    if (!result.success) return { ...empty, problems: result.issues.map(i => `INVALID SET ${i.cardId} ${i.path}: ${strictEnglish(i.message)}`) };

    const prefix = `${CUSTOM_SLUG_PREFIX}${manifest.id}-`;
    const playerCount = playerCountOf(seed);
    const { game } = await setupTestGame({
        playerCount, randomSeed: `custom-fuzz-${seed}${options.variant ? `-v${options.variant}` : ""}`, customCards: result.cards, rooms: "random", bonusSouls: "random", characters: charactersOf(seed, manifest),
    });
    const problems: string[] = [];
    // Every copy is in the game. Followed as cards from then on: a card can become a copy of another, slug included.
    const placed = () => [...allZones(game).map(([, c]) => c), ...game.players.map(p => p.character)];
    const ownSlug = (c: Card) => { const parent = (c as { parentCard?: string | null }).parentCard; return c.isCopyOfAnotherCard && parent ? parent : c.slug; };
    const customCards = new Set(placed().filter(c => ownSlug(c).startsWith(prefix)));
    // The character and its eternal card: the player who has it, and its card in play (their decks keep theirs, as for
    // official characters). Every other card: its copies.
    const characterSlug = `${prefix}${CARD_IDS.character}`;
    // It can be a copy of another card as the game starts ("When this enters play, … This becomes a copy of that item till
    // end of turn.").
    const holder = game.players.find(p => p.character.slug === characterSlug) ?? game.players.find(p => p.character.isCopyOfAnotherCard);
    // Its eternal card can replace it as it enters play ("Replace your character with it and your starting item …"): the
    // character is gone, its eternal card outside the game.
    const replaced = game.cardHandler.outsideGameCards.some(c => c.slug === `${prefix}${CARD_IDS.eternal}`);
    if (holder === undefined && !replaced) problems.push(`CHARACTER ${characterSlug} has no player`);
    // A copy has the slug of what it copies: a room makes each item a D6 ("each item has … and eternal"). The eternal card
    // can be a soul ("When this enters play, this becomes a soul …"), or another player's ("When this enters play, give
    // this to another player.").
    else if (holder !== undefined && !game.players.some(p => p.inPlay.some(c => (c.slug.startsWith(prefix) && c.type === "eternal") || (p === holder && c.isCopyOfAnotherCard))
        || p.souls.some(c => c.slug.startsWith(prefix) && c.type === "eternal"))) problems.push(`ETERNAL of ${characterSlug} not in play`);
    const deckCard = (c: { type: string }) => c.type !== "character" && c.type !== "eternal";
    const expected = manifest.cards.filter(deckCard).flatMap(c => Array.from({ length: c.count }, () => `${prefix}${c.id}`)).toSorted();
    // A copy is still its own card (a room makes each item a D6): its own slug.
    const outsideDecks = new Set([`${prefix}${CARD_IDS.character}`, `${prefix}${CARD_IDS.eternal}`]);
    const found = [...customCards].map(ownSlug).filter(slug => !outsideDecks.has(slug)).toSorted();
    if (JSON.stringify(found) !== JSON.stringify(expected)) {
        const less = (a: string[], b: string[]) => { const left = [...b]; return a.filter(s => { const i = left.indexOf(s); if (i < 0) return true; left.splice(i, 1); return false; }); };
        problems.push(`COPIES missing ${less(expected, found).join(", ") || "none"}; extra ${less(found, expected).join(", ") || "none"}`);
    }
    const isCustom = (c: Card) => customCards.has(c);
    game.select = randomSelect;
    game.selectMultiple = randomSelectMultiple;
    const draws = { count: 0 };
    const trace: string[] = [];
    // Traced: each selection too, with what it chose, and the game's random draws so far (a game that differs from one
    // run to the next shows where).
    if (options.trace) {
        const ownRandom = game.random;
        game.random = () => { draws.count++; return ownRandom(); };
        const name = (o: unknown) => (o as { slug?: string; id?: string } | null)?.slug ?? (o as { id?: string } | null)?.id ?? String(o).slice(0, 30);
        game.select = (async (...args: Parameters<typeof randomSelect>) => {
            const before = draws.count;
            const result = await randomSelect(...args);
            trace.push(`  select ${args[0]?.id} ${args[1]}-${args[2]} of [${args[3].map(name).join(",")}] -> [${result.selected.map(name).join(",")}] draws ${before}->${draws.count}`);
            return result;
        }) as typeof game.select;
    }

    // The custom cards come first: each player has 2 custom loot cards and a custom item, the rest is on top of the decks.
    type AnyDeck = { getCard(filter: (c: Card) => boolean): Card | undefined; addTopPosition(c: Card): void };
    const decks = game.decks as unknown as Record<string, AnyDeck | undefined>;
    for (const player of game.players) {
        for (let i = 0; i < 2; i++) { const c = decks.loot!.getCard(isCustom); if (c) game.cardHandler.addCardToHand(player, c as never); }
        // Focused: a copy of each custom item (focusManifest gives one to each player).
        const slugs = new Set<string>();
        for (let item = decks.treasure!.getCard(isCustom); item; item = options.focus ? decks.treasure!.getCard((c: Card) => isCustom(c) && !slugs.has(c.slug)) : undefined) {
            slugs.add(item.slug);
            game.cardHandler.addInPlay(player, item as never);
        }
    }
    for (const deck of [decks.loot, decks.treasure, decks.monster, decks.room]) {
        if (deck === undefined) continue;
        const custom: Card[] = [];
        let c: Card | undefined;
        while ((c = deck.getCard(isCustom))) custom.push(c);
        // A shuffle, not a sort with a random comparator: what such a sort gives is up to the JS engine, and Bun's changed once
        // its code was optimized (a seed's game then depended on the games played before it in the process).
        shuffle(game.random, custom);
        for (const card of custom) deck.addTopPosition(card);
    }
    const missing = [...customCards].filter(c => !placed().includes(c));
    if (missing.length > 0) problems.push(`LOST before the game: ${missing.map(c => c.slug).join(", ")}`);

    const logged: string[] = [];
    const listenerCard = tagListenerCards();
    const counts: RoundTripCounts = { done: 0, inconclusive: 0 };
    let step = 0;
    let lastAction = "";
    // A card put into a zone while still in another (see ZoneMarker.enter) as the game was set up.
    for (const c of zoneConflicts.splice(0)) problems.push(`${c} | before the game`);
    await isolated(game, logged, async () => {
        // A stand-in (a monster turned into an item as it died during the setup: Peeper, a monster dealt damage by a "when
        // this enters play" ability) is an object of the card it stands for: that card is what must stay in the game.
        const root = (c: Card): Card => { while (c.standsFor !== undefined) c = c.standsFor; return c; };
        const initialCards = new Set(allZones(game).map(([, c]) => root(c)));
        const bots = game.players.map(p => new Bot(game, p, options.sameAbilityUses));
        let turn = game.turnHandler.turnId;
        /** The temporary effects before the step being run: a turn change checks those only. */
        let temporaryBefore = temporaryEffectsNow(game);
        const report = (kind: string) => problems.push(`${kind} | step ${step} turn ${game.turnHandler.turnId} last=${lastAction}`);
        /** The checks after a step; false when the game must stop. */
        const check = (): boolean => {
            const big = bigStack(game, options.maxStack ?? Infinity);
            if (big !== null) { report(big); return false; }
            const found = alwaysChecks(game);
            found.push(...logged.splice(0).filter(e => !endedByAnEmptyDeck(game, e)).map(e => `LOGGED ERROR ${e}`));
            // What the server sends each player must build and serialize (a throw there stops every update).
            // Over, the game is no longer sent (a game over broadcast is): detailedStateJSON refuses it.
            // Each player's state is built (it must not throw), and every 10 steps one player's, in turn, serialized and
            // checked against the API's schema (the costly part, most of a game's time for every player: the server doesn't
            // check it, see GameStateSerializer).
            if ((options.serializeEach || step % 10 === 0) && !game.isGameOver)
                for (const [n, p] of game.players.entries()) {
                    try {
                        const state = game.detailedStateJSON(p);
                        if (step % 10 === 0 && (step / 10) % game.players.length === n) {
                            JSON.stringify(state);
                            const checked = detailedStateSchema.safeParse(state);
                            if (!checked.success)
                                found.push(`SCHEMA for ${p.id}: ${checked.error.issues.slice(0, 3).map(i => `${i.path.join(".")} ${i.code}`).join("; ")}`);
                            else for (const extra of beyondSchema(state, checked.data)) found.push(`STATE BEYOND SCHEMA ${extra}`);
                        }
                    }
                    catch (e) { found.push(`SERIALIZE for ${p.id}: ${(e as Error).message.split("\n")[0]} <- ${(e as Error).stack?.split("\n").filter(l => /^\s+at /.test(l)).slice(0, 6).join(" <- ")}`); }
                }
            // A game that ended in the middle of a death (an empty loot deck) is left as it was: no HP, death or slot check.
            if (!game.isGameOver && game.stack.isEmpty() && !game.hasPendingSelections && !game.hasCallbacks())
                found.push(...quiescentChecks(game, initialCards));
            if (game.turnHandler.turnId !== turn) {
                turn = game.turnHandler.turnId;
                found.push(...turnChangeChecks(game, { listenerCard, temporary: temporaryBefore, cleaners: true }));
            }
            for (const p of found) report(p);
            return found.length === 0;
        };
        /** Runs a request; false when the game must stop (a crash, or the game is over). */
        const send = async (label: string, run: () => unknown): Promise<boolean> => {
            lastAction = label;
            if (options.trace) trace.push(`${label} | top: ${game.stack.peek()?.debugLogs ?? "-"} | draws ${draws.count}`);
            const before = zonesFingerprint(game);
            temporaryBefore = temporaryEffectsNow(game);
            try {
                await run();
            } catch (e) {
                if (!(e instanceof GameError)) { report(`CRASH ${(e as Error).stack?.split("\n").slice(0, 7).join(" <- ")}`); return false; }
                // Refused, as a player's request can be: it changed nothing (it is not recorded, a replay would skip it).
                // Not a refusal: a deck and its discard pile ran out, which ends the game (Deck.drawCardAt).
                if (zonesFingerprint(game) !== before && !endedByAnEmptyDeck(game, e.message)) report(`REFUSED BUT CHANGED: ${e.message}`);
                logged.length = 0;
                return !/Game is over/.test(e.message);
            }
            return check();
        };
        for (; step < options.steps && game.turnHandler.round < options.rounds && !game.isGameOver && !game.won; step++) {
            const current = bots.find(b => b.me === game.currentPlayer)!;
            const bot = game.random() < 0.9 ? current : bots[Math.floor(game.random() * bots.length)]!;
            const extra: Extra | null = (options.extra > 0 && game.random() < options.extra ? extraAction(game, bot.me) : null)
                ?? (options.cheats > 0 && game.random() < options.cheats ? cheatAction(game, bot.me) : null);
            if (extra !== null) {
                if (!(await send(`${bot.me.id} EXTRA ${extra.label}`, extra.run))) break;
                continue;
            }
            const action = bot.randomFeasibleAction;
            if (action === null) {
                if (bot !== current) continue;
                if (bots.every(b => b.randomFeasibleAction === null)) {
                    report(`STALL stack=${game.stack.elements.map(e => e.debugLogs).join(" | ")} pending=${game.hasPendingSelections} turnStep=${game.turnStep}`);
                    break;
                }
                continue;
            }
            if (action.type === ActionType.PURCHASE) {
                const choices = (["top", ...game.shop.cardsOnTop.map((_, i) => i)] as ("top" | number)[]).filter(i => game.actions.canPurchase(bot.me, i) === true);
                (action as PurchaseAction).index = choices.length > 0 ? choices[Math.floor(game.random() * choices.length)]! : 0;
            } else if (action.type === ActionType.USE_ITEM) {
                // An ability it may still use this turn (Bot.MAX_SAME_ABILITY_USES_PER_TURN), with its targets.
                if (!bot.chooseUse(action as UseItemAction)) continue;
            } else if (action.type === ActionType.PLAY_LOOT) {
                const a = action as PlayLootAction;
                const targets = TargetBuilder.buildRandomValidTargets(game, bot.me, bot.me.hand.playableCards[a.index]!, "hand");
                if (typeof targets === "string") continue;
                a.targets = targets.targets;
            }
            const card = action.type === ActionType.USE_ITEM ? (action as UseItemAction).item
                : action.type === ActionType.PLAY_LOOT ? bot.me.hand.playableCards[(action as PlayLootAction).index] : undefined;
            if (!(await send(`${bot.me.id} ${action.type}${card ? ` ${card.slug} ${JSON.stringify(card.effectOutcomes)}` : ""}`, () => action.execute(game)))) break;
        }
        if (options.roundTrips && problems.length === 0 && !game.isGameOver) {
            lastAction = "round trips at the end";
            for (const p of [...await roundTripChecks(game, counts), ...logged.splice(0).filter(e => !endedByAnEmptyDeck(game, e)).map(e => `LOGGED ERROR ${e}`)]) report(p);
        }
    });
    for (const c of zoneConflicts.splice(0)) problems.push(`${c} | step ${step} (after the last check)`);
    const used = allZones(game).filter(([zone, c]) => isCustom(c) && !zone.startsWith("deck:")).length;
    return { problems, steps: step, round: game.turnHandler.round, used, total: customCards.size, won: game.won, trace };
}

/**
 * What the state sent has that its schema doesn't keep (zod leaves it out), paths with indices as N: a field ("extra"),
 * or an object that isn't plain data ("object", e.g. a card or a player: the server sends the state as built, see
 * GameStateSerializer).
 */
export function beyondSchema(state: unknown, kept: unknown, path = "", out = new Set<string>()): Set<string> {
    // The keys down to where the walk is; their path is only written for what is reported (most states have nothing).
    const keys: string[] = [];
    const at = () => path + keys.map(k => `.${/^\d+$/.test(k) ? "N" : k}`).join("");
    const walk = (state: unknown, kept: unknown): void => {
        if (state === null || typeof state !== "object") return;
        const proto = Object.getPrototypeOf(state);
        if (proto !== Object.prototype && proto !== Array.prototype && proto !== null) { out.add(`object ${at()} (${proto?.constructor?.name})`); return; }
        for (const k of Object.keys(state)) {
            const v = (state as Record<string, unknown>)[k];
            if (v === undefined) continue;
            keys.push(k);
            if (kept === null || typeof kept !== "object" || !(k in kept)) out.add(`extra ${at()}`);
            else walk(v, (kept as Record<string, unknown>)[k]);
            keys.pop();
        }
    };
    walk(state, kept);
    return out;
}

/** What a replay must give back: each player's view (animations aside) and the order of every deck and discard pile. */
function fullState(game: Game): unknown {
    const views = Object.fromEntries(game.players.map(p => {
        const state = JSON.parse(JSON.stringify(game.detailedStateJSON(p))) as Record<string, unknown>;
        delete state.animations;
        return [p.id, state];
    }));
    const hidden = Object.fromEntries(game.deckNames.map(name => {
        const deck = (game.decks as unknown as Record<string, { cards?: Card[]; discard?: Card[] } | undefined>)[name];
        return [name, { deck: deck?.cards?.map(c => c.globalId), discard: deck?.discard?.map(c => c.globalId) }];
    }));
    return { views, hidden };
}

/** First differences between two JSON values, as paths (wall-clock timestamps aside). */
function diff(a: unknown, b: unknown, path = "", out: string[] = [], max = 5): string[] {
    if (out.length >= max || a === b) return out;
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) {
        out.push(`${path}: live=${JSON.stringify(a)?.slice(0, 150)} loaded=${JSON.stringify(b)?.slice(0, 150)}`);
        return out;
    }
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)]))
        if (!/timestamp/i.test(k)) diff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`, out, max);
    return out;
}

/**
 * A game of that seed started and played as the server does, with the seed's custom set; every `every` quiet steps its log
 * goes through JSON and is loaded into a new game, which must be the same. A bot request is undone now and then
 * (`rollbacks`: the chance, for each one; at most `ROLLBACKS.max` a game, `ROLLBACKS.gap` steps apart), and the game's
 * last request always (after `steps`, the next request that settles): once it and its prompts are settled, the game
 * loaded from the rollback log (as the server's "rollback" does) must be the game before it. Play goes on from each
 * loaded game. The problems found.
 */
export const replayCounts = { loads: 0, rollbacks: 0, finals: 0 };
export const ROLLBACKS = { max: 4, gap: 40, finalSteps: 60 };
export async function replayCustomSetGame(seed: number, steps = 400, every = 40, rollbacks = 0.005, given?: CustomSetManifest): Promise<string[]> {
    const { manifest, cards: result } = customFuzzSet(seed, [], given);
    if (!result.success) return [`INVALID SET ${result.issues.map(i => `${i.cardId} ${i.path}`).join(", ")}`];
    const rng = random(seed * 13 + 5);
    const rollbackRng = random(seed * 7 + 3); // its own: the games stay those of the seed
    const pick = <T,>(array: T[]): T => array[Math.floor(rng() * array.length)]!;
    const historyLength = (g: Game) => (g as unknown as { _historicHandler: { _history: unknown[] } })._historicHandler._history.length;
    // A request to undo once settled: the game before it, and the history length then (its entry comes next).
    let undo: { before: unknown; length: number; action: string; by: string; final: boolean } | undefined;
    let midGame = 0, lastRollback = -Infinity, finalChecked = false;
    const params = new GameParameters(() => {});
    applyCustomSetRecords(params, [{ id: manifest.id, name: manifest.name, hash: "fuzz", manifestHash: customManifestHash(manifest), manifest, enabled: true }]);
    params.setParameterByKey("playWithRooms", true);
    const characters = charactersOf(seed, manifest);
    const players = characters.map((character, index) => ({ issuer: "ABCD"[index]!, character, user: `user-${index}`, team: index + 1 }));
    let game = new Game(`custom-replay-${seed}`, params);
    const problems: string[] = [];
    const logged: string[] = [];
    // The bots' own draws (Math.random) follow the fuzz's generator, not the game's.
    await isolated({ random: rng }, logged, async () => {
        const ignoreRejection = (promise: Promise<unknown>) => void promise.catch(() => {});
        game.startOfGameSetup(players);
        game.addToHistory({ type: "Start", players, params: params.toJson() });
        ignoreRejection(game.atGameStartDecisions());
        await idle();
        let lastAction = "start";
        for (let step = 0; !game.reachedEnd && !game.isGameOver; step++) { // over: e.g. a deck ran out
            // Past `steps`, the next request is undone; a few more steps for it to settle (and be recorded).
            if (step >= steps && (finalChecked || step >= steps + ROLLBACKS.finalSteps)) break;
            const pending = [...game.pendingMultipleSelections.values()];
            if (pending.length === 0 && undo !== undefined) {
                const check = undo;
                undo = undefined;
                // Asked by another player (one can't undo their own request without the cheat options).
                const log = game.getRollbackLog(game.players.find(p => p.id !== check.by) ?? game.players[0]!);
                // Recorded (not refused) and the last request settled with no selection pending: the rollback undoes it.
                if (log.length === check.length) {
                    let loaded: Game;
                    try {
                        loaded = await loadGameFromLogs(throughJson(log));
                        await idle();
                    } catch (error) {
                        problems.push(`step ${step}: ROLLBACK FAILED ${(error as Error).stack?.split("\n").slice(0, 5).join(" <- ")} | last=${check.action}`);
                        break;
                    }
                    const differences = diff(check.before, fullState(loaded));
                    if (differences.length > 0) { problems.push(`step ${step}: ROLLBACK DIVERGED ${differences.join(" ; ")} | last=${check.action}`); break; }
                    replayCounts.rollbacks++;
                    if (check.final) { replayCounts.finals++; finalChecked = true; }
                    game = loaded;
                    continue;
                }
            }
            if (pending.length === 0 && step > 0 && step % every === 0) {
                const losses = jsonLosses(game.saveLog);
                if (losses.length > 0) { problems.push(`step ${step}: SAVE NOT JSON-SAFE ${losses.join(" ; ")} | last=${lastAction}`); break; }
                let loaded: Game;
                try {
                    loaded = await loadGameFromLogs(throughJson(game.saveLog));
                    await idle();
                } catch (error) {
                    problems.push(`step ${step}: LOAD FAILED ${(error as Error).stack?.split("\n").slice(0, 5).join(" <- ")} | last=${lastAction}`);
                    break;
                }
                if (loaded.reachedEnd !== game.reachedEnd) { problems.push(`step ${step}: reachedEnd live=${game.reachedEnd} loaded=${loaded.reachedEnd} | last=${lastAction}`); break; }
                replayCounts.loads++;
                if (!game.reachedEnd) {
                    const differences = diff(fullState(game), fullState(loaded));
                    if (differences.length > 0) { problems.push(`step ${step}: DIVERGED ${differences.join(" ; ")} | last=${lastAction}`); break; }
                }
                // Play on from the loaded game, as a reloaded room does.
                game = loaded;
            }
            if (pending.length > 0) {
                const selection = pick(pending);
                const count = selection.min + Math.floor(rng() * (Math.min(selection.max, selection.options.length) - selection.min + 1));
                const shuffled = [...selection.options];
                shuffle(rng, shuffled);
                const chosen = shuffled.slice(0, Math.max(0, count));
                lastAction = `select ${selection.playerId} ${chosen.length}/${selection.options.length}`;
                try {
                    helper.executeSubmitSelectionRequest(game, { requestId: selection.requestId, selections: TargetBuilder.convertToSelectionItems(chosen) }, game.entityHandler.getPlayerById(selection.playerId));
                } catch { /* refused */ }
                await idle();
                continue;
            }
            const me: Player = rng() < 0.85 ? game.currentPlayer : pick(game.players);
            const actions = new Bot(game, me).playableActions;
            if (actions.length === 0) { await idle(); continue; }
            const action = pick(actions) as { type: string; item?: Card; index?: number };
            lastAction = `${me.id}:${action.type}:${action.item?.slug ?? (action.index !== undefined ? me.hand.playableCards[action.index]?.slug : "") ?? ""}`;
            const final = step >= steps;
            if (undo === undefined && (final || (midGame < ROLLBACKS.max && step - lastRollback >= ROLLBACKS.gap && rollbackRng() < rollbacks))) {
                undo = { before: fullState(game), length: historyLength(game), action: lastAction, by: me.id, final };
                if (!final) { midGame++; lastRollback = step; }
            }
            try { await sendRandomRequest(game, me, action, rng, pick, false, ignoreRejection); } catch (e) {
                if (!(e instanceof GameError)) { problems.push(`step ${step}: CRASH ${(e as Error).stack?.split("\n").slice(0, 6).join(" <- ")} | last=${lastAction}`); break; }
            }
            await idle();
            const big = bigStack(game, MAX_STACK);
            if (big !== null) { problems.push(`step ${step}: ${big} | last=${lastAction}`); break; }
            const errors = logged.splice(0).filter(e => !endedByAnEmptyDeck(game, e));
            if (errors.length > 0) { problems.push(...errors.map(e => `step ${step}: LOGGED ERROR ${e} | last=${lastAction}`)); break; }
        }
    });
    for (const c of zoneConflicts.splice(0)) problems.push(`${c} | a replay`);
    return problems;
}
