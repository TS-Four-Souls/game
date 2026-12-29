import { beforeEach, describe, expect, it } from "bun:test";
import { createCardFromJson, type MonsterCard } from "@/models/cards";
import { customCardToEngineJson } from "@/models/customSets";
import { selectPassiveAbilityOrMonsterAbility } from "@/models/effects/parsing/selectors";
import type { Player } from "@/models/entities/player";
import type { Game } from "@/models/game";
import { EffectOnStack } from "@/models/stackElement";
import type { CustomCard } from "@/shared/customCards";
import { setupTestGame } from "../testHelpers";

// "While you control this soul, …" is a lasting ability (rules: static abilities don't use the stack). It was put on the
// stack as the soul was gained: cancelled there ("Cancel the triggered ability of a monster or non-eternal item", Dead
// Weight), the player kept the soul without its ability until they lost and gained it again.
describe("A soul's ability (while you control this soul, …)", () => {
    let game: Game;
    let p1: Player;
    let p2: Player;
    let count = 0;

    /** A monster that gives a soul with "+1 [ATK]" for its controller. */
    const soulMonster = (): MonsterCard => {
        const custom = {
            id: `soul${++count}`, type: "monster", subtype: "bmonster", effectOutcome: ["While you control this soul, +1 [ATK]."],
            boxes: {}, i18n: { en: { name: `Soul ${count}` } }, count: 1, minimumPlayers: 1,
            stats: { healthPoints: 2, attackPoints: 1, evasionPoints: 3 }, rewards: { soul: 1 },
        } as CustomCard;
        const card = game.cardHandler.copyCard(createCardFromJson(-1, -1, customCardToEngineJson("test", custom) as never)) as MonsterCard;
        game.cardHandler.ensureEffectsAttached(card);
        return card;
    };
    const atk = (p: Player) => game.entityHandler.getAttack(p);
    const listeners = () => [...(game.emitter as unknown as { listeners: Map<string, unknown[]> }).listeners.values()]
        .reduce((total, list) => total + list.length, 0);
    /** What a cancel effect can pick on the stack (Dead Weight). */
    const cancellable = () => selectPassiveAbilityOrMonsterAbility(game)[0]!.selector(p1, p1.character!) as unknown[];

    /** p1 kills `card`, the stack resolving one element at a time till p1 has its soul. */
    async function killForItsSoul(card: MonsterCard): Promise<void> {
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters.find((m) => m.card === card)!;
        game.entityHandler.kill(p1, monster, { card, visualEffectBox: undefined });
        for (let i = 0; i < 20 && !p1.souls.includes(card); i++)
            await game.actions.resolveStack();
        expect(p1.souls).toContain(card);
    }

    beforeEach(async () => {
        const setup = await setupTestGame({
            characters: ["b2-isaac", "b2-cain"], playerCount: 2,
            monsters: ["b2-fly", "b2-fatty"], monsterDeck: ["b2-red_host", "b2-pooter", "b2-cod_worm", "b2-spider", "b2-dip", "b2-leech"],
        });
        game = setup.game;
        // The active player gains the soul of a monster killed (rules, Monster Death).
        p1 = game.currentPlayer;
        p2 = p1 === setup.player1 ? setup.player2! : setup.player1;
        game.resetStack();
        game.resetCallbacks();
    });

    it("applies as the soul is gained: nothing on the stack that a cancel effect could pick", async () => {
        const before = atk(p1);
        const card = soulMonster();
        await killForItsSoul(card);
        expect(atk(p1)).toBe(before + 1);
        expect(game.stack.elements.some((e) => e instanceof EffectOnStack && e.data.it === card)).toBe(false);
        expect(cancellable().some((e) => e instanceof EffectOnStack && e.data.it === card)).toBe(false);
        // Kept once the stack is resolved and the dead monster's slot refilled.
        for (let i = 0; i < 20 && !game.stack.isEmpty(); i++) await game.actions.resolveStack();
        expect(atk(p1)).toBe(before + 1);
    });

    for (const slug of ["box-delirium", "box-delirium_2"])
        it(`${slug}: its soul's ability doesn't use the stack either`, async () => {
            const card = game.obtainCard(slug) as MonsterCard;
            await killForItsSoul(card);
            expect(cancellable().some((e) => e instanceof EffectOnStack && e.data.it === card)).toBe(false);
        });

    it("moves with the soul (stolen, given back), stacks with another copy, and ends as the soul is lost or destroyed", async () => {
        const [atk1, atk2] = [atk(p1), atk(p2)];
        const card = soulMonster();
        await killForItsSoul(card);
        const held = listeners();

        game.cardHandler.stealSoul(p2, p1, card);
        expect([atk(p1), atk(p2)]).toEqual([atk1, atk2 + 1]);
        game.cardHandler.give(p2, p1, card);
        expect([atk(p1), atk(p2)]).toEqual([atk1 + 1, atk2]);
        expect(game.stack.isEmpty()).toBe(true);
        expect(listeners()).toBe(held); // no listener left behind by the moves

        const other = soulMonster();
        await killForItsSoul(other);
        for (let i = 0; i < 20 && !game.stack.isEmpty(); i++) await game.actions.resolveStack();
        expect(atk(p1)).toBe(atk1 + 2);

        game.cardHandler.removeSoul(p1, card);
        expect(atk(p1)).toBe(atk1 + 1);
        expect(game.cardHandler.destroyCardsOrSouls([other])).toBe(true);
        expect(p1.souls).not.toContain(other);
        expect(atk(p1)).toBe(atk1);
    });
});
