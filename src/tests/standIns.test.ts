import { EffectData, type ItemCard, type LootCard, type MonsterCard } from "@/models/cards";
import { putMonsterUnderThisEffect } from "@/models/effects/activeEffect";
import type { Monster } from "@/models/entities/monster";
import { setupTestGame } from "@/tests/testHelpers";
import { executeDebugPutMonsterCardInSlotRequest } from "@/utils/gameRequestHelpers";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../models/entities/player";
import { Game } from "../models/game";

// Rulebook (Discard): a loot card can't be put into the monster discard, even if it is a monster while in play.
// A card is in one zone at a time: an event that became an item is the item, it goes to the monster discard when it leaves play.
describe("Cards standing in as another type go back to their own discard", () => {
    let game: Game;
    let player: Player;

    beforeEach(async () => {
        const setup = await setupTestGame({
            characters: ["b2-samson", "b2-isaac"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
        });
        game = setup.game;
        await game.resolveEntireStack();
        player = game.currentPlayer;
    });

    const count = (cards: { slug: string }[], slug: string) => cards.filter((c) => c.slug === slug).length;
    const monsterDeckSlugs = () => game.decks.monster._order!.map((id) => game.decks.monster._set.get(id)!.slug);

    async function ambushGreedButt(): Promise<{ loot: LootCard; monster: Monster }> {
        const loot = game.obtainCard("rwz-greed_butt") as LootCard; // Ambush
        game.cardHandler.addCardToHand(player, loot);
        game.entityHandler.addLootPlay(player, 1);
        game.actions.playCard(player, player.hand.length - 1, [game.monsters[0]!.card]);
        await game.resolveEntireStack();
        const monster = game.monsters.find((m) => m.card.slug === "rwz-greed_butt")!;
        expect(monster).toBeDefined();
        return { loot, monster };
    }

    it("an ambush put into discard: its loot card goes to the loot discard", async () => {
        const { loot } = await ambushGreedButt();
        game.encounters.flush();
        await game.resolveEntireStack();
        expect(game.decks.loot.discard).toContain(loot);
        expect(count(game.decks.monster.discard, "rwz-greed_butt")).toBe(0);
    });

    it("an ambush put on the bottom of the monster deck: its loot card goes to the loot discard", async () => {
        const { loot, monster } = await ambushGreedButt();
        game.encounters.flushMonster(monster, "bottom");
        await game.resolveEntireStack();
        expect(game.decks.loot.discard).toContain(loot);
        expect(count(monsterDeckSlugs().map((slug) => ({ slug })), "rwz-greed_butt")).toBe(0);
    });

    it("an ambush killed: its loot card goes to the loot discard once", async () => {
        const { monster } = await ambushGreedButt();
        game.entityHandler.kill(player, monster, { card: monster.card, visualEffectBox: undefined } as never);
        await game.resolveEntireStack();
        expect(count(game.decks.loot.discard, "rwz-greed_butt")).toBe(1);
        expect(count(game.decks.monster.discard, "rwz-greed_butt")).toBe(0);
    });

    it("an ambush put under Friendly Ball: its loot card goes to the loot discard, nothing is under the ball", async () => {
        const { loot, monster } = await ambushGreedButt();
        const ball = game.obtainCard("r-friendly_ball") as ItemCard;
        game.cardHandler.addInPlay(player, ball);
        putMonsterUnderThisEffect(game)(new EffectData(ball, () => player, [monster]));
        expect(game.decks.loot.discard).toContain(loot);
        expect(ball.tags.underThis ?? []).toEqual([]);
        expect(game.monsters.some((m) => m.card.slug === "rwz-greed_butt")).toBe(false);
    });

    it("an event that became an item (Grubfather) is not in the monster discard while it is an item, and goes there when destroyed", async () => {
        const grubfather = game.obtainCard("rwz-grubfather") as MonsterCard; // "When this enters play, it becomes an item. The active player gains it."
        game.decks.monster.addTopPosition(grubfather);
        game.encounters.discardTop(0);
        await game.resolveEntireStack();
        const item = player.inPlay.find((c) => c.slug === "rwz-grubfather") as ItemCard;
        expect(item).toBeDefined();
        expect(game.decks.monster.discard).not.toContain(grubfather);

        // Grubfather is eternal (can't be put into discard while in play) and no effect makes it leave play: take it out of play first.
        game.cardHandler.removeInPlay(player, item);
        game.cardHandler.discard(item);
        expect(game.decks.monster.discard).toContain(grubfather);
        expect(count(game.decks.treasure.discard, "rwz-grubfather")).toBe(0);
    });

    it("the cheat putting a monster in a slot refuses an event that became an item (Grubfather), which stays in play", async () => {
        const grubfather = game.obtainCard("rwz-grubfather") as MonsterCard;
        game.decks.monster.addTopPosition(grubfather);
        game.encounters.discardTop(0);
        await game.resolveEntireStack();
        const item = player.inPlay.find((c) => c.slug === "rwz-grubfather")!;
        const toCover = game.encounters._slots[0]!.at(-1)!;

        expect(() => executeDebugPutMonsterCardInSlotRequest(game, { card: item, toCover } as never, player)).toThrow();
        expect(player.inPlay).toContain(item);
    });

    it("the cheat putting a monster in a slot refuses a monster covering itself, which stays in its slot", async () => {
        const monster = game.encounters._slots[0]!.at(-1)!;
        expect(() => executeDebugPutMonsterCardInSlotRequest(game, { card: monster, toCover: monster } as never, player)).toThrow();
        expect(game.encounters._slots[0]!.at(-1)).toBe(monster);
    });

    it("the cheat putting a monster in a slot refuses to cover or move a dying monster (it stays till its death finishes)", async () => {
        const dying = game.monsters[0]!;
        const other = game.decks.monster.cards[0]!;
        dying.die();
        expect(() => executeDebugPutMonsterCardInSlotRequest(game, { card: other, toCover: dying.card } as never, player)).toThrow();
        expect(() => executeDebugPutMonsterCardInSlotRequest(game, { card: dying.card, toCover: game.monsters[1]!.card } as never, player)).toThrow();
        expect(game.encounters._slots[0]!.at(-1)).toBe(dying.card);
    });

    it("a monster that became an item when it died (Balrog) goes to the monster discard when the item is destroyed", async () => {
        // "When this dies, this becomes an item with "[Tap Effect] Destroy this. If you do, kill a player or monster" [...]"
        const balrogCard = game.obtainCard("rwz-balrog") as MonsterCard;
        game.decks.monster.addTopPosition(balrogCard);
        game.encounters.discardTop(0);
        await game.resolveEntireStack();
        const balrog = game.monsters.find((m) => m.card === balrogCard)!;
        game.entityHandler.kill(player, balrog, { card: balrogCard, visualEffectBox: undefined } as never);
        await game.resolveEntireStack();
        const item = player.inPlay.find((c) => c.slug === "rwz-balrog") as ItemCard;
        expect(item).toBeDefined();
        expect(game.decks.monster.discard).not.toContain(balrogCard);

        game.cardHandler.destroyCardsOrSouls([item]);
        await game.resolveEntireStack();
        expect(player.inPlay).not.toContain(item);
        expect(game.decks.monster.discard).toContain(balrogCard);
        expect(count(game.decks.treasure.discard, "rwz-balrog")).toBe(0);
    });
});
