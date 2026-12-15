import { EffectData, MonsterCard, MonsterType } from "@/models/cards";
import { GameError } from "@/models/GameError";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../models/entities/player";
import { Game } from "../models/game";
import { setupStandardTestGame, setupTestGame } from "./testHelpers";
import { EffectOnStack } from "@/models/stackElement";
import { toSerializedTranslation } from "@/utils/translation";

describe("Encounters", () => {
    let game: Game;
    let player1: Player;
    let player2: Player;

    function getAndAddTopMonsterCard(game: Game, slug: string): void {
        const monsterCard = game.obtainCard(slug) as MonsterCard;
        if (!monsterCard) throw new GameError(`Monster card with slug ${slug} not found.`, toSerializedTranslation("error.parsingError", {error: `Monster card with slug ${slug} not found.`}));
        game.encounters._deck.addTopPosition(monsterCard);
    };

    function verifyMonsters(game: Game): void {
        game.encounters.visible.map((c, index) => {
            expect(c).toBeInstanceOf(MonsterCard);
            if(c?.encounterType === MonsterType.EVENT)
                expect(game.encounters.monsterIn(index)).toBeUndefined();
            else
                expect(game.encounters.monsterIn(index)?.id).toBe(c.slug);
        });
    }

    beforeEach(async () => {
        const setup = await setupStandardTestGame();
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
    });

    it("Monster are created", async () => {
        verifyMonsters(game);
    });

    it("Killing monsters replaces them correctly", async () => {
        verifyMonsters(game);
        getAndAddTopMonsterCard(game, "b2-mom");
        game.entityHandler.kill(player1, game.encounters.monsterIn(0)!, {card: game.encounters.monsterIn(0)!.card, visualEffectBox: undefined});
        await game.actions.resolveStack();
        verifyMonsters(game);
        expect(game.encounters.monsterIn(0)?.id).toBe("b2-mom");
        expect(game.encounters.visible[0]?.slug).toBe("b2-mom");
    });

    it("Discarding monsters replaces them correctly", async () => {
        verifyMonsters(game);
        getAndAddTopMonsterCard(game, "b2-holy_moms_eye");
        getAndAddTopMonsterCard(game, "b2-mom");
        game.encounters.flush();
        await game.actions.resolveStack();
        verifyMonsters(game);
        expect(game.encounters.monsterIn(0)?.id).toBe("b2-mom");
        expect(game.encounters.visible[0]?.slug).toBe("b2-mom");
        expect(game.encounters.monsterIn(1)?.id).toBe("b2-holy_moms_eye");
        expect(game.encounters.visible[1]?.slug).toBe("b2-holy_moms_eye");
    });

    it("Discarding single monster replaces it correctly", async () => {
        verifyMonsters(game);
        getAndAddTopMonsterCard(game, "b2-mom");
        game.encounters.flushMonster(game.encounters.monsterIn(0)!, "discard");
        await game.actions.resolveStack();
        verifyMonsters(game);
        expect(game.encounters.monsterIn(0)?.id).toBe("b2-mom");
        expect(game.encounters.visible[0]?.slug).toBe("b2-mom");
    });

    it("Drawing monster replaces it correctly", async () => {
        verifyMonsters(game);
        const monster = game.encounters.monsterIn(0)!;
        getAndAddTopMonsterCard(game, "b2-mom");
        game.encounters.draw(0);
        verifyMonsters(game);
        expect(game.encounters.monsterIn(0)?.id).toBe("b2-mom");
        expect(game.encounters.visible[0]?.slug).toBe("b2-mom");

        game.encounters.flushMonster(game.encounters.monsterIn(0)!, "discard");
        verifyMonsters(game);
        expect(game.encounters.monsterIn(0)?.id).toBe(monster.id);
        expect(game.encounters.visible[0]?.slug).toBe(monster.card.slug);
    });

    it("Obtaining a covered monster reveals it and refreshes the active entity", async () => {
        const coveredMonster = game.encounters.monsterIn(0)!;
        getAndAddTopMonsterCard(game, "b2-mom");
        game.encounters.draw(0);
        const topCard = game.encounters.visible[0]!;
        const topMonster = game.encounters.monsterIn(0)!;

        expect(topMonster.card).toBe(topCard);

        const obtainedCard = game.encounters.obtainCard(topCard.slug, topCard.globalId);

        expect(obtainedCard).toBe(topCard);
        expect(game.encounters.visible[0]).toBe(coveredMonster.card);
        expect(game.encounters.monsterIn(0)?.card).toBe(coveredMonster.card);
        expect(game.encounters.monsterIn(0)).not.toBe(topMonster);
        verifyMonsters(game);
    });

     it("Drawing event replaces it correctly", async () => {
        verifyMonsters(game);
        const monster = game.encounters.monsterIn(0)!;
        getAndAddTopMonsterCard(game, "b2-mom");
        getAndAddTopMonsterCard(game, "b2-troll_bombs");
        game.encounters.draw(0);
        verifyMonsters(game);
        expect(game.encounters.monsterIn(0)?.id).toBeUndefined();
        expect(game.encounters.visible[0]?.slug).toBe("b2-troll_bombs");

        await game.resolveEntireStack();
        verifyMonsters(game);
        expect(game.encounters.monsterIn(0)?.id).toBe(monster.id);
        expect(game.encounters.visible[0]?.slug).toBe(monster.card.slug);
    });
    
});


describe("An event cancelled while its effect is still resolving", () => {
    it("goes to discard once (Don't Starve cancelled by Dead Weight while its damage resolves)", async () => {
        const { game } = await setupTestGame({ characters: ["b2-samson", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"] });
        await game.resolveEntireStack();
        game.select = (async (_p: unknown, min: number, _max: number, options: unknown[]) => ({ selected: options.slice(0, min), remaining: options.slice(min) })) as never; // nobody discards
        const event = game.obtainCard("rwz-dont_starve") as MonsterCard; // "Each player may discard a loot card. If they don't, they take 1 damage. Repeat [...]"
        game.encounters.forceSetMonsterAtSlot(0, event);
        await game.actions.resolveStack();
        await new Promise((resolve) => setTimeout(resolve, 0));
        const element = game.stack.elements.find((e) => e instanceof EffectOnStack && e.data.it === event)!;
        expect(element).toBeDefined(); // its damage is on the stack above it

        game.cancelStackElement(element);
        await game.resolveEntireStack();
        expect(game.decks.monster.discard.filter((c) => c === event).length).toBe(1);
    });
});

describe("A curse's ability cancelled", () => {
    it("leaves the curse with its player (Curse of the Soulless isn't given away either)", async () => {
        const { game, player1, player2 } = await setupTestGame({ characters: ["b2-samson", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"] });
        await game.resolveEntireStack();
        const pain = game.obtainCard("b2-curse_of_pain") as MonsterCard;
        const soulless = game.obtainCard("r-curse_of_the_soulless") as MonsterCard; // "If this would be put into discard, instead give it to another player."
        for (const curse of [pain, soulless]) {
            await game.cardHandler.addCurse(player2!, curse);
            game.addToStack(new EffectOnStack(() => true, new EffectData(curse, () => player2!, []), "its ability", "passive"));
        }

        game.cancelEverything();
        expect(player2!.curses).toEqual([pain, soulless]);
        expect(player1.curses.length).toBe(0);
        expect(game.decks.monster.discard.includes(pain)).toBe(false);
    });
});

describe("Cancel everything while an event resolves", () => {
    it("leaves the event revealed by its refilled slot (it comes after the cancel)", async () => {
        const { game } = await setupTestGame({ characters: ["b2-samson", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"] });
        await game.resolveEntireStack();
        const first = game.obtainCard("b2-troll_bombs") as MonsterCard;
        const next = game.obtainCard("rwz-dont_starve") as MonsterCard;
        game.encounters._deck.addTopPosition(next);
        game.encounters.forceSetMonsterAtSlot(0, first);
        expect(game.stack.elements.some((e) => e instanceof EffectOnStack && e.data.it === first)).toBe(true);

        game.cancelEverything();
        expect(game.decks.monster.discard.includes(first)).toBe(true);
        expect(game.encounters.visible[0]).toBe(next);
        expect(game.stack.elements.some((e) => e instanceof EffectOnStack && e.data.it === next)).toBe(true);
    });
});
