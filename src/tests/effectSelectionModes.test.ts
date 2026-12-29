import { beforeEach, describe, expect, it } from "bun:test";
import { createCardFromJson, ItemCard } from "@/models/cards";
import { effectParser } from "@/models/effects/parsing/effectParser";
import { Game } from "@/models/game";
import { Player } from "@/models/entities/player";
import { CardOrigin, CardType, type GenericCardType } from "@/types/cardTypes";
import { setupTestGame } from "./testHelpers";

// Selection modes (CUSTOM_CARDS_PLAN.md §4.2, scripts/effectAudit.ts): an effect's targets are chosen as its ability is
// put on the stack (an activated ability), or as it resolves (a triggered ability, an event, a roll's result, "you
// may"). Each effect must work in both.

let game: Game;
let p1: Player;
let p2: Player;
let prompts: number;

/** An item p1 controls with these abilities, made the way a custom card is. */
function item(effectOutcome: string[]): ItemCard {
    const json = {
        slug: "custom-test-item", origin: CardOrigin.Custom, type: CardType.Treasure, subtype: "ptreasure",
        name: "Test Item", effectOutcome, front: "", back: "", minimumPlayers: 1,
    } as GenericCardType;
    const card = game.cardHandler.copyCard(createCardFromJson(-1, -1, json)) as ItemCard;
    game.cardHandler.addInPlay(p1, card);
    return card;
}

async function drain(): Promise<void> {
    for (let i = 0; i < 40 && !game.stack.isEmpty(); i++)
        await game.actions.resolveStack();
}

beforeEach(async () => {
    const s = await setupTestGame({ characters: ["b2-isaac", "b2-judas"], monsters: ["b2-fatty", "b2-pooter"] });
    game = s.game;
    p1 = s.player1;
    p2 = s.player2!;
    game.gainCoins(p1, 3, "debug");
    game.gainCoins(p2, 3, "debug");
    prompts = 0;
    const select = game.select.bind(game);
    game.select = (async (...args: Parameters<Game["select"]>) => { prompts++; return select(...args); }) as Game["select"];
});

describe("Effects that read the targets chosen on activation", () => {
    it("choose them as they resolve in a triggered ability", async () => {
        // "Steal X¢ from another player" used to throw there: nothing chose the player.
        item(["Each time you take damage, steal 1¢ from another player."]);
        game.entityHandler.dealDamage(p2, p1, { card: p2.character, visualEffectBox: undefined }, 1);
        await drain();
        expect(p1.coins).toBe(4);
        expect(p2.coins).toBe(2);
        expect(prompts).toBeGreaterThan(0);
    });

    it("are parsed without target selectors when chosen on resolve", () => {
        for (const text of ["steal 1¢ from another player.", "deal 1 damage to a monster.", "recharge an item.", "kill a monster.", "destroy 1 items you control."])
            expect(effectParser(text, game, true).targetSelectors).toEqual([]);
        expect(effectParser("steal 1¢ from another player.", game, false).targetSelectors).toHaveLength(1);
    });
});

describe("Choose one", () => {
    it("chooses the targets of the chosen option as it resolves", async () => {
        item(["Each time you take damage, choose one-\nDeal 1 damage to a monster.\nGain 2¢."]);
        const monster = game.monsters[0]!;
        const hp = monster.currentHealthPoints;
        game.entityHandler.dealDamage(p2, p1, { card: p2.character, visualEffectBox: undefined }, 1);
        await drain();
        // The mocked choices take the first option, then its first target.
        expect(monster.currentHealthPoints).toBe(hp - 1);
    });

    it("has no target selector when chosen on resolve", () => {
        expect(effectParser("choose one-\ndeal 1 damage to a monster.\ngain 2¢.", game, true).targetSelectors).toEqual([]);
        expect(effectParser("choose one-\ndeal 1 damage to a monster.\ngain 2¢.", game, false).targetSelectors).toHaveLength(1);
    });
});

describe("Recharge an item", () => {
    it("recharges its own target, not those of the rest of the ability", async () => {
        const card = item(["[Tap Effect] Deal 1 damage to a monster, then recharge an item."]);
        const other = item(["[Tap Effect] Gain 1¢."]);
        other.charged = false;
        const monster = game.monsters[0]!;
        const hp = monster.currentHealthPoints;
        await game.actions.useCard("inPlay", p1, p1.inPlay.indexOf(card), [monster, other]);
        await drain();
        expect(monster.currentHealthPoints).toBe(hp - 1);
        expect(other.charged).toBe(true);
    });

    it("offers only eternal items for \"recharge an eternal item\" chosen on resolve", async () => {
        item(["Each time you take damage, recharge an eternal item."]);
        const nonEternal = item([]);
        nonEternal.charged = false;
        const eternal = p1.inPlay.find(i => i.eternal && i.hasTapEffect())!;
        eternal.charged = false;
        game.entityHandler.dealDamage(p2, p1, { card: p2.character, visualEffectBox: undefined }, 1);
        await drain();
        expect(eternal.charged).toBe(true);
        expect(nonEternal.charged).toBe(false);
    });
});

describe("You may", () => {
    it("chooses the targets of the optional effect once, as it resolves", async () => {
        const card = item(["[Tap Effect] You may deal 1 damage to a monster."]);
        expect(card.getEffectTarget("tap")).toEqual([]);
        const monster = game.monsters[0]!;
        const hp = monster.currentHealthPoints;
        await game.actions.useCard("inPlay", p1, p1.inPlay.indexOf(card), []);
        await drain();
        expect(monster.currentHealthPoints).toBe(hp - 1);
        expect(prompts).toBe(2); // "you may", then the monster
    });

    it("is a choice when no effect is written \"you may put ...\"", () => {
        expect(() => effectParser("you may put a counter on this.", game, false)).not.toThrow();
        expect(() => effectParser("you may play an additional loot card this turn.", game, false)).not.toThrow();
    });
});
