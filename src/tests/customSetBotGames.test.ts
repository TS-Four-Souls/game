import { describe, expect, it } from "bun:test";
import { ActionType, Bot, type PlayLootAction, type PurchaseAction, type UseItemAction } from "@/models/bots";
import type { Card, ItemCard, LootCard } from "@/models/cards";
import { customCardToEngineJson, validateCustomSet } from "@/models/customSets";
import type { Game } from "@/models/game";
import { GameError } from "@/models/GameError";
import { DiceRoll } from "@/models/stackElement";
import { TargetBuilder } from "@/models/targetBuilder";
import { CUSTOM_SLUG_PREFIX, customSetManifestSchema, ONE_TAP_ABILITY, zodIssueMessage, type CustomCard } from "@/shared/customCards";
import { validateAbility, validateCard, type AbilityNode, type EffectNode } from "@/shared/effectCatalogue";
import { strictEnglish } from "@/utils/englishMessages";
import { withNumberBoxes } from "./customSetFixtures";
import { box, randomCustomSet } from "./randomCustomSet";
import { allZones, duplicates } from "./regressions/zones";
import { randomSelect, randomSelectMultiple, setupTestGame } from "./testHelpers";

/**
 * Random custom sets in bot games (CUSTOM_CARDS_PLAN.md, M9). Each game has a set of its own: loot cards, trinkets,
 * items, monsters, an event and a curse, with abilities built at random from the effect catalogue (randomCustomSet.ts),
 * validated as an upload is. The bots play them as players would (they use the players' actions): the game must not
 * crash, stall, or put a card in two places. The catalogue test runs each ability alone; this plays them together.
 * CUSTOM_FUZZ_GAMES=n plays more games, CUSTOM_FUZZ_SEED=n other ones, CUSTOM_FUZZ_PRINT=1 prints each set.
 */

const GAMES = Number(process.env.CUSTOM_FUZZ_GAMES ?? 8);
const MAX_STEPS = 1500;
const MAX_ROUNDS = 12;

describe("Random custom sets in bot games", () => {
    const seeds = Array.from({ length: GAMES }, (_, g) => 1000 * Number(process.env.CUSTOM_FUZZ_SEED ?? 0) + g + 1);
    for (const seed of seeds) {
        it(`set ${seed}: validates, and its cards are played without a crash or a stall`, async () => {
            const manifest = randomCustomSet(seed);
            if (process.env.CUSTOM_FUZZ_PRINT)
                for (const c of manifest.cards) console.log(seed, c.type, (c as { subtype?: string }).subtype ?? "", JSON.stringify(c.effectOutcome));
            const result = validateCustomSet(manifest);
            // What the catalogue accepts, an upload accepts.
            if (!result.success) throw new Error(result.issues.map(i => `${i.cardId} ${i.path}: ${strictEnglish(i.message)}`).join("\n"));

            const prefix = `${CUSTOM_SLUG_PREFIX}${manifest.id}-`;
            const playerCount = 2 + (seed % 2);
            const { game } = await setupTestGame({ playerCount, randomSeed: `custom-fuzz-${seed}`, customCards: result.cards });
            // Every copy is in the decks. Followed as cards from then on: a card can become a copy of another, slug included.
            const customCards = new Set(allZones(game).filter(([, c]) => c.slug.startsWith(prefix)).map(([, c]) => c));
            expect([...customCards].map(c => c.slug).toSorted()).toEqual(manifest.cards.flatMap(c => Array.from({ length: c.count }, () => `${prefix}${c.id}`)).toSorted());
            const isCustom = (c: Card) => customCards.has(c);
            game.select = randomSelect;
            game.selectMultiple = randomSelectMultiple;

            // The custom cards come first: each player has 2 custom loot cards and a custom item, the rest is on top of the decks.
            const take = <T extends Card>(deck: { getCard(filter: (c: T) => boolean): T | undefined }) => deck.getCard(isCustom);
            for (const player of game.players) {
                for (let i = 0; i < 2; i++) { const c = take(game.decks.loot); if (c) game.cardHandler.addCardToHand(player, c); }
                const item = take(game.decks.treasure);
                if (item) game.cardHandler.addInPlay(player, item);
            }
            for (const deck of [game.decks.loot, game.decks.treasure, game.decks.monster] as { getCard(f: (c: Card) => boolean): Card | undefined; addTopPosition(c: Card): void }[]) {
                const custom: Card[] = [];
                let c: Card | undefined;
                while ((c = deck.getCard(isCustom))) custom.push(c);
                for (const card of custom.sort(() => game.random() - 0.5)) deck.addTopPosition(card);
            }
            const placed = new Set(allZones(game).map(([, c]) => c));
            expect([...customCards].filter(c => !placed.has(c)).map(c => c.slug)).toEqual([]);

            const originalRandom = Math.random;
            const originalError = console.error;
            const logged: string[] = [];
            console.error = (...args: unknown[]) => { logged.push(args.map(a => (a instanceof Error ? a.message : String(a))).join(" ").slice(0, 300)); };
            Math.random = game.random;
            const problems: string[] = [];
            let step = 0;
            let lastAction = "";
            try {
                const bots = game.players.map(p => new Bot(game, p));
                for (; step < MAX_STEPS && game.turnHandler.round < MAX_ROUNDS && !game.isGameOver && !game.won; step++) {
                    const current = bots.find(b => b.me === game.currentPlayer)!;
                    const bot = game.random() < 0.9 ? current : bots[Math.floor(game.random() * bots.length)]!;
                    const action = bot.randomFeasibleAction;
                    if (action === null) {
                        if (bot !== current) continue;
                        if (bots.every(b => b.randomFeasibleAction === null)) {
                            problems.push(`STALL after ${lastAction}: stack=${game.stack.elements.map(e => e.debugLogs).join(" | ")} turnStep=${game.turnStep}`);
                            break;
                        }
                        continue;
                    }
                    if (action.type === ActionType.PURCHASE) {
                        const choices = (["top", ...game.shop.cardsOnTop.map((_, i) => i)] as ("top" | number)[]).filter(i => game.actions.canPurchase(bot.me, i) === true);
                        (action as PurchaseAction).index = choices.length > 0 ? choices[Math.floor(game.random() * choices.length)]! : 0;
                    } else if (action.type === ActionType.USE_ITEM) {
                        const a = action as UseItemAction;
                        const targets = TargetBuilder.buildRandomValidTargets(game, bot.me, a.item, "inPlay");
                        if (typeof targets === "string") continue;
                        a.targets = targets.targets; a.index = targets.index;
                    } else if (action.type === ActionType.PLAY_LOOT) {
                        const a = action as PlayLootAction;
                        const targets = TargetBuilder.buildRandomValidTargets(game, bot.me, bot.me.hand.playableCards[a.index]!, "hand");
                        if (typeof targets === "string") continue;
                        a.targets = targets.targets;
                    }
                    const card = action.type === ActionType.USE_ITEM ? (action as UseItemAction).item
                        : action.type === ActionType.PLAY_LOOT ? bot.me.hand.playableCards[(action as PlayLootAction).index] : undefined;
                    lastAction = `${bot.me.id} ${action.type}${card ? ` ${card.slug} ${JSON.stringify(card.effectOutcomes)}` : ""}`;
                    try {
                        await action.execute(game);
                    } catch (e) {
                        if (e instanceof GameError) continue; // refused, as a player's request can be
                        problems.push(`CRASH on ${lastAction}: ${(e as Error).stack?.split("\n").slice(0, 6).join(" <- ")}`);
                        break;
                    }
                    const dups = duplicates(game);
                    if (dups.length > 0) { problems.push(`IN TWO PLACES after ${lastAction}: ${dups.join(", ")}`); break; }
                }
            } finally {
                Math.random = originalRandom;
                console.error = originalError;
            }
            problems.push(...logged.filter(l => l.includes(prefix)).map(l => `LOGGED ERROR ${l}`));
            const used = allZones(game).filter(([zone, c]) => isCustom(c) && !zone.startsWith("deck:")).length;
            if (process.env.CUSTOM_FUZZ_PRINT) console.log(`set ${seed}: ${step} steps, round ${game.turnHandler.round}, ${used}/${customCards.size} custom cards out of the decks`);
            expect(problems).toEqual([]);
            expect(step > 50 || game.won || game.isGameOver).toBe(true); // played, unless someone won early
            expect(used).toBeGreaterThan(0);
        }, 120_000);
    }
});

/* What the bot games found: each fix, on its own. */

/**
 * A game whose decks have a custom card of that kind with those abilities (not validated: a hand-made set's text), and
 * that card, taken from its deck. A real card: a copy (copyCard) would never be discarded.
 */
async function gameWith(type: "loot" | "treasure", effectOutcome: string[]) {
    const custom = { id: "found", type, ...(type === "treasure" ? { subtype: "paidtreasure" } : {}), effectOutcome, boxes: {}, i18n: { en: { name: "Found" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
    const setup = await setupTestGame({ characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("found1", custom)] });
    const deck = (type === "loot" ? setup.game.decks.loot : setup.game.decks.treasure) as unknown as { getCard(f: (c: Card) => boolean): Card | undefined };
    const card = deck.getCard(c => c.slug === "custom-found1-found")!;
    return { ...setup, card };
}

describe("Found by the custom set bot games", () => {
    const resolveAll = async (game: Game) => { for (let i = 0; i < 40 && !game.stack.isEmpty(); i++) await game.actions.resolveStack(); };

    it("a card has one [Tap Effect] ability: the engine would make two one ability doing both", () => {
        const twoTaps = { id: "x", type: "treasure", subtype: "atreasure", effectOutcome: ["[Tap Effect] Gain 1¢.", "[Tap Effect] Loot 1."], boxes: { en: [box, box] }, i18n: { en: { name: "Two taps" } } };
        const parsed = customSetManifestSchema.safeParse({ formatVersion: 1, id: "taps01", name: "Taps", languages: ["en"], cards: withNumberBoxes([twoTaps], ["en"]) });
        expect(parsed.success).toBe(false);
        expect(parsed.error?.issues.map(i => [i.path.join("."), zodIssueMessage(i.message)])).toEqual([["cards.0.effectOutcome.1", ONE_TAP_ABILITY]]);
        const tap = (id: string): AbilityNode => ({ kind: "tap", effect: { kind: "leaf", id, n: [1] } });
        expect(validateCard([tap("gain-xc"), tap("loot-x")], "item")).toEqual([{ path: [1], message: ONE_TAP_ABILITY }]);
    });

    it("\"choose one\" can't follow a cost that destroys items, nor anything follow \"recharge up to 1 items you control\" with \"then\"", () => {
        const leaf = (id: string, n?: number[]): EffectNode => ({ kind: "leaf", id, n });
        const chooseOne: EffectNode = { kind: "chooseOne", options: [leaf("gain-xc", [1]), leaf("loot-x", [1])] };
        expect(validateAbility({ kind: "paid", cost: { id: "destroy-an-item" }, effect: chooseOne }, "item").map(i => strictEnglish(i.message)))
            .toContain("\"Choose one-\" can't follow a cost that destroys items you control (they are picked first): use another cost.");
        expect(validateAbility({ kind: "paid", cost: { id: "pay-coins", n: [1] }, effect: chooseOne }, "item")).toEqual([]);
        const then: EffectNode = { kind: "sequence", link: "then", parts: [leaf("recharge-up-to-x-items-you-control", [1]), leaf("gain-xc", [1])] };
        expect(validateAbility({ kind: "play", effect: then }, "loot").map(i => strictEnglish(i.message))).toContain("Its number of targets is up to you, so it would take those of what follows: put it last, or join with a period.");
    });

    it("a loot card that becomes a soul as it is played isn't also discarded, nor once a roll says it", async () => {
        for (const text of ["This becomes a soul. Gain it.", "Roll-\n1-3: This becomes a soul. Gain it.\n4-6: Gain 1¢."]) {
            const { game, player1, card } = await gameWith("loot", [text]);
            game.random = () => 0; // rolls a 1
            game.cardHandler.addCardToHand(player1, card as LootCard);
            game.entityHandler.addLootPlay(player1, 1);
            await game.actions.playCard(player1, player1.hand.length - 1, []);
            await resolveAll(game);
            expect(player1.souls).toContain(card);
            expect(game.decks.loot.discard).not.toContain(card);
            expect(duplicates(game)).toEqual([]);
        }
    });

    it("a $ ability's cost is checked against its own text, whatever the boxes of the ↷ ability before it", async () => {
        const { game, player1, card } = await gameWith("treasure", ["[Tap Effect] Choose one-\nGain 1¢.\nLoot 1.", "[Paid Effect] Discard a loot card:\nGain 2¢."]);
        const item = card as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        const paid = () => TargetBuilder.validTargetExists(game, player1, item, 0, item.activeEffectList.find(e => e.index === 0)!.visualEffectBox.startIndex);
        expect(paid()).not.toBe(true); // no loot card to discard (it read "Loot 1.", the ↷ ability's second box)
        game.cardHandler.addCardToHand(player1, game.decks.loot.draw());
        expect(paid()).toBe(true);
    });

    it("a \"choose one\" option has its own box, even when another ability has its text", async () => {
        const { game, player1, card } = await gameWith("treasure", ["[Paid Effect] Pay 1¢:\nGain 1¢.", "[Tap Effect] Choose one-\nGain 1¢.\nLoot 1."]);
        const item = card as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        await game.gainCoins(player1, 5, item);
        expect(item.activeEffectList.map(e => [e.index, e.visualEffectBox.startIndex, TargetBuilder.validTargetExists(game, player1, item, e.index, e.visualEffectBox.startIndex)]))
            .toEqual([["tap", 1, true], ["tap", 2, true], [0, 0, true]]);
    });

    it("rolls that target each other are sent without looping (\"Roll 2 times- 1-2: Subtract 2 from a roll.\")", async () => {
        const { game, player1, card } = await gameWith("loot", ["Roll 2 times-\n1-2: Subtract 2 from a roll.\n3-6: Gain 1¢."]);
        const [a, b] = [new DiceRoll(game.random, player1, card), new DiceRoll(game.random, player1, card)];
        a.targets = [b];
        b.targets = [a];
        const json = a.json as { targets?: { type: string; payload: { targets?: unknown[] } }[] };
        expect(json.targets?.map(t => [t.type, t.payload.targets?.length])).toEqual([["stackElement", 1]]);
        expect(() => JSON.stringify(a.json)).not.toThrow();
    });
});
