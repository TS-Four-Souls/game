import { describe, it } from "bun:test";
import fs from "fs";
import { ActionType, Bot, PlayLootAction, PurchaseAction, UseItemAction } from "@/models/bots";
import type { Card } from "@/models/cards";
import type { Player } from "@/models/entities/player";
import { GameError } from "@/models/GameError";
import type { Game } from "@/models/game";
import { TargetBuilder } from "@/models/targetBuilder";
import { randomSelect, randomSelectMultiple, setupTestGame } from "../testHelpers";
import { alwaysChecks, cheatAction, extraAction, listenerCallbacks, quiescentChecks, roundTripChecks, tagListenerCards, turnChangeChecks, zonesFingerprint, type RoundTripCounts } from "./fuzzChecks";
import { allZones } from "./zones";
import { shuffle } from "@/utils/auxiliary";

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
const listenerCard = process.env.FUZZ_LISTENERS === "2" ? tagListenerCards() : new WeakMap<object, Card>();
/** The round trips made (FUZZ_ROUNDTRIP), and those that proved nothing. */
const roundTripCounts: RoundTripCounts = { done: 0, inconclusive: 0 };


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
                            const shuffled = [...options];
                            shuffle(game.random, shuffled); // not a sort with a random comparator: its order is up to the JS engine (and its JIT)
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
                        problems.push(...turnChangeChecks(game, {
                            ...(process.env.FUZZ_LISTENERS === "2" ? { listenerCard } : {}),
                            temporary: Boolean(process.env.FUZZ_TEMP),
                            cleaners: Boolean(process.env.FUZZ_LEAKS),
                        }));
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
                    const problems = await roundTripChecks(game, roundTripCounts);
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
        const summary = { games: seeds.length, totalSteps, wins, roundTrips: roundTripCounts.done, roundTripsInconclusive: roundTripCounts.inconclusive, findings, refusals: Object.fromEntries([...refusals].sort((a, b) => b[1] - a[1])) };
        if (process.env.FUZZ_OUT) fs.writeFileSync(process.env.FUZZ_OUT, JSON.stringify(summary, null, 1));
        else if (findings.length > 0) console.log("FUZZ FINDINGS:\n" + findings.join("\n"));
    }, 3_600_000);
});
