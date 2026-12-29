import { describe, expect, it } from "bun:test";
import fs from "fs";
import type { Card, ItemCard, LootCard } from "@/models/cards";
import type { Player } from "@/models/entities/player";
import type { Game } from "@/models/game";
import { findEffectTextNumbers, findValidEffectTextNumberReplacements, replaceEffectTextNumber } from "@/shared/effectTextNumbers";
import { setupTestGame } from "../testHelpers";

/**
 * The parser reads numbers through NumberRobustString: an effect text whose numbers Magic Marker changed ("Change a number
 * in the effect text of a card in play or loot being played by 1 ... The number can't go below 1 or above 6") must still
 * parse. Each number of each card's effect text that Magic Marker can change is changed both ways, and the card parsed again.
 */
const MM_BY = 1, MM_MIN = 1, MM_MAX = 6;

/** Parses the card's current effect text; returns the parse failures (thrown errors, or a passive ability not parsed). */
function parseFailures(attach: (card: Card) => void, card: Card): string[] {
    const failures: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => {
        const line = args.map(String).join(" ");
        if (/Effect parsing failed|Could not parse effect/.test(line)) failures.push(line);
    };
    try {
        attach(card);
    } catch (e) {
        failures.push((e as Error).message);
    } finally {
        console.log = origLog;
    }
    return failures;
}

describe("number robustness of the parser (Magic Marker)", () => {
    it("every card's effect text still parses with any number Magic Marker can change, changed either way", async () => {
        const { game } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], monsters: ["b2-fly", "b2-fatty"] });
        const attach = (card: Card) => { card.resetEffects(); game.cardHandler.attachEffectsToCard(card, true); };
        const types = new Map<string, string>();
        const slugs = fs.readdirSync("data/cards").filter(f => f.endsWith(".json")).flatMap(f => {
            const json = JSON.parse(fs.readFileSync(`data/cards/${f}`, "utf-8")) as { type?: string; slug?: string };
            if (json.slug !== undefined) types.set(json.slug, json.type ?? "");
            return json.type !== "bsoul" && json.slug !== undefined ? [json.slug] : [];
        }).sort();
        // Each card goes back to its discard after the check: taking every card would empty the decks (an empty deck
        // and discard end the game).
        const putBack = (slug: string, card: Card) => {
            const deck = (game.decks as unknown as Record<string, { addDiscardTop(c: Card): void } | undefined>)[types.get(slug)!];
            deck?.addDiscardTop(card);
        };
        const failures: string[] = [];
        let cards = 0, variants = 0;
        const baselineFailures: string[] = [];
        for (const slug of slugs) {
            const card = game.obtainCard(slug);
            if (card === undefined) continue;
            const original = card.effectOutcomes;
            const base = parseFailures(attach, card);
            if (base.length > 0) { baselineFailures.push(`${slug}: ${base[0]}`); putBack(slug, card); continue; }
            cards++;
            for (const occurrence of findEffectTextNumbers(original)) {
                for (const value of findValidEffectTextNumberReplacements(occurrence.value, MM_BY, MM_MIN, MM_MAX)) {
                    variants++;
                    const replaced = replaceEffectTextNumber(original, occurrence.occurrenceIndex, value);
                    const f = parseFailures(c => { c.effectOutcomes = replaced; attach(c); }, card);
                    if (f.length > 0)
                        failures.push(`${slug} "${occurrence.textThroughNumber}" ${occurrence.value} -> ${value}: ${f[0]!.slice(0, 300)}`);
                }
            }
            card.effectOutcomes = original;
            attach(card);
            putBack(slug, card);
        }
        if (process.env.NR_VERBOSE) console.log(`NR cards=${cards} variants=${variants} baselineFailures=${baselineFailures.length}\n${baselineFailures.join("\n")}\nNR FAILURES:\n${failures.join("\n")}`);
        expect(cards).toBeGreaterThan(500);
        expect(failures).toEqual([]);
    }, 120_000);
});

describe("changed numbers are the ones used (Magic Marker)", () => {
    /** The card's effect text with its occurrence-th number changed to value, its abilities parsed again. */
    function changeNumber(game: Game, card: Card, occurrence: number, value: number): void {
        card.effectOutcomes = replaceEffectTextNumber(card.effectOutcomes, occurrence, value);
        card.resetEffects();
        game.cardHandler.attachEffectsToCard(card, true);
    }
    const firstChoices = (game: Game) => {
        game.select = (async (_p: unknown, min: number, _max: number, options: unknown[]) =>
            ({ selected: options.slice(0, Math.max(min, 1)), remaining: options.slice(Math.max(min, 1)) })) as never;
    };

    it("r-auction_gavel 'starting at 1 or more ¢' made 2: the first bids offered start at 2", async () => {
        const { game, player1, player2, player3 } = await setupTestGame({ characters: ["b2-isaac", "b2-cain", "b2-maggy"], monsters: ["b2-fly", "b2-fatty"], playerCount: 3 });
        const gavel = game.obtainCard("r-auction_gavel") as ItemCard;
        game.cardHandler.addInPlay(player1, gavel);
        changeNumber(game, gavel, 0, 2);
        game.cardHandler.recharge(gavel);
        for (const p of [player2!, player3!]) { p.loseCoins(p.coins, true); game.gainCoins(p, 10, "debug"); }
        const offered: unknown[][] = [];
        game.select = (async (player: Player, _min: number, _max: number, options: unknown[]) => {
            if (player === player2) offered.push([...options]);
            return { selected: [0], remaining: options }; // nobody bids
        }) as never;
        await game.activateItem(player1, gavel, [game.shop.cardsOnTop[0]!], "tap");
        await game.actions.resolveStack();
        expect(offered[0]).toEqual([0, 2, 4, 6]);
    });

    it("b2-vii_the_chariot '+1 [ATK] and +1 [HP]' with the [HP] made +2: +1 [ATK] and +2 [HP], both gone at end of turn", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], monsters: ["b2-fly", "b2-fatty"] });
        const chariot = game.obtainCard("b2-vii_the_chariot") as LootCard;
        game.cardHandler.addCardToHand(player1, chariot);
        changeNumber(game, chariot, 1, 2);
        const [atk, hp] = [player1.attackPoints, player1.healthPoints];
        player1.remainingLootPlay = 5;
        game.actions.playCard(player1, player1.hand.cards.indexOf(chariot), [player1]);
        await game.resolveEntireStack();
        expect([player1.attackPoints, player1.healthPoints]).toEqual([atk + 1, hp + 2]);
        game.emit("till:turn:end", {} as never);
        expect([player1.attackPoints, player1.healthPoints]).toEqual([atk, hp]);
    });

    it("b2-iii_the_empress '+1 [ATK] and +1 to dice rolls' with the [ATK] made +2: +2 [ATK] and +1 to dice rolls", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], monsters: ["b2-fly", "b2-fatty"] });
        const empress = game.obtainCard("b2-iii_the_empress") as LootCard;
        game.cardHandler.addCardToHand(player1, empress);
        changeNumber(game, empress, 0, 2);
        const [atk, dice] = [player1.attackPoints, player1.diceModifier];
        player1.remainingLootPlay = 5;
        game.actions.playCard(player1, player1.hand.cards.indexOf(empress), [player1]);
        await game.resolveEntireStack();
        expect([player1.attackPoints, player1.diceModifier]).toEqual([atk + 2, dice + 1]);
    });

    it("b2-xi_strength '+1 [ATK] ... and may attack an additional time' made +2: +2 [ATK] and one additional attack", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], monsters: ["b2-fly", "b2-fatty"] });
        const strength = game.obtainCard("b2-xi_strength") as LootCard;
        game.cardHandler.addCardToHand(player1, strength);
        changeNumber(game, strength, 0, 2);
        const [atk, attacks] = [player1.attackPoints, player1.attackThisTurn];
        player1.remainingLootPlay = 5;
        game.actions.playCard(player1, player1.hand.cards.indexOf(strength), [player1]);
        await game.resolveEntireStack();
        expect([player1.attackPoints, player1.attackThisTurn]).toEqual([atk + 2, attacks + 1]);
    });

    it("box-edens_soul 'look at the top 7 cards of the treasure deck. Gain 2 of them' made 6 and 3: 3 treasures gained", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], monsters: ["b2-fly", "b2-fatty"] });
        const soul = game.obtainCard("box-edens_soul") as ItemCard;
        game.cardHandler.addInPlay(player1, soul);
        changeNumber(game, soul, 0, 6); // "top 7" -> 6
        changeNumber(game, soul, 1, 3); // "gain 2" -> 3
        game.cardHandler.recharge(soul);
        firstChoices(game);
        const before = player1.inPlay.filter(c => c !== soul).length;
        await game.activateItem(player1, soul, [], "tap");
        await game.resolveEntireStack();
        expect(player1.inPlay).not.toContain(soul);
        expect(player1.inPlay.length - before).toBe(3);
    });
});
