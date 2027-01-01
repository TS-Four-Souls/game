import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { applyCustomSetRecords, customManifestHash, validateCustomSet } from "@/models/customSets";
import { Game } from "@/models/game";
import { GameParameters } from "@/models/gameParameters";
import { CUSTOM_SLUG_PREFIX } from "@/shared/customCards";
import * as helper from "@/utils/gameRequestHelpers";
import { loadGameFromLogs } from "@/utils/loadGameFromLogs";
import { TargetBuilder } from "@/models/targetBuilder";
import { CARD_IDS, randomCustomSet } from "../randomCustomSet";
import { throughJson } from "./jsonLoss";

const idle = async () => { for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve)); };

/** A game started as replayCustomSetGame (and the server) does, with a custom character whose eternal card has these abilities. */
async function startWith(abilities: string[], others = ["b2-isaac", "b2-cain"]): Promise<Game> {
    const base = randomCustomSet(1);
    let manifest = { ...base, cards: base.cards.map(c => c.id === CARD_IDS.eternal ? { ...c, effectOutcome: abilities } : c) };
    // One text box per text region of the card, as many as the validator expects.
    const checked = validateCustomSet(manifest);
    const expected = checked.success ? undefined : checked.issues.find(i => i.message.key.startsWith("customIssues.set.boxCount"))?.message.interpolates?.expected as number | undefined;
    if (expected !== undefined)
        manifest = { ...manifest, cards: manifest.cards.map(c => c.id !== CARD_IDS.eternal ? c : { ...c, boxes: Object.fromEntries(Object.entries(c.boxes).map(([lang, boxes]) => [lang, Array.from({ length: expected }, () => boxes[0]!)])) }) };
    expect(validateCustomSet(manifest).success).toBe(true);
    const params = new GameParameters(() => {});
    applyCustomSetRecords(params, [{ id: manifest.id, name: manifest.name, hash: "test", manifestHash: customManifestHash(manifest), manifest, enabled: true }]);
    const players = [`${CUSTOM_SLUG_PREFIX}${manifest.id}-${CARD_IDS.character}`, ...others].map((character, index) => ({ issuer: "ABC"[index]!, character, user: `user-${index}`, team: index + 1 }));
    const game = new Game("start-rolls", params);
    game.startOfGameSetup(players);
    game.addToHistory({ type: "Start", players, params: params.toJson() } as never);
    void game.atGameStartDecisions().catch(() => {});
    await idle();
    return game;
}
const seen = (g: Game) => ({ rolls: g.saveLog.flatMap(e => e.type === "diceRoll" ? [(e as { diceRoll: number }).diceRoll] : []), coins: g.players.map(p => p.coins), hands: g.players.map(p => p.hand.length), pending: g.hasPendingSelections, stack: g.stack.elements.map(e => e.debugLogs) });

/**
 * Fuzz run of 2027-01-01 (set 598910): a custom character's eternal card rolls as it enters play, and the game waits for
 * the players to resolve the stack. Loaded from its logs then (a rollback of the first request), the game started again
 * with a new seed from the point start() first waited on: other rolls than the ones the players saw.
 */
describe("A game loaded while its start waits for the players", () => {
    // The seed a load picks is random: the same one each time, so that a replay with it shows the same rolls or not.
    const randomUUID = crypto.randomUUID;
    beforeEach(() => { crypto.randomUUID = (() => "00000000-0000-4000-8000-000000000000") as typeof crypto.randomUUID; });
    afterEach(() => { crypto.randomUUID = randomUUID; });

    it("rolls the start's rolls as the live game did", async () => {
        const game = await startWith(["When this enters play, roll 3 times-\n1-3: Gain 1¢.\n4-6: Gain 3¢."]);
        const live = seen(game);
        expect(live.hands.every(n => n > 0)).toBe(true);
        const loaded = await loadGameFromLogs(throughJson(game.getRollbackLog(game.players[1]!)));
        await idle();
        expect(seen(loaded)).toEqual(live);

        // Played on, then loaded again: the seed of the first load is applied where the start settled then.
        for (let i = 0; i < 20 && !loaded.stack.isEmpty(); i++) {
            await helper.executeResolveRequest(loaded, loaded.currentPlayer).catch(() => {});
            await idle();
        }
        const again = await loadGameFromLogs(throughJson(loaded.saveLog));
        await idle();
        expect(loaded.stack.isEmpty()).toBe(true);
        expect(seen(again)).toEqual(seen(loaded));
    });

    // Loaded at a prompt of the start (Eden's starting item, after the rolls), answered, then loaded again: the first
    // load's seed is applied at that prompt, after the rolls.
    it("rolls what comes before a prompt of the start with the game's seed, in a game loaded at that prompt", async () => {
        const game = await startWith(["When this enters play, roll 3 times-\n1-3: Gain 1¢.\n4-6: Gain 3¢."], ["b2-eden", "b2-cain"]);
        expect(game.hasPendingSelections).toBe(true);
        const loaded = await loadGameFromLogs(throughJson(game.getRollbackLog(game.players[1]!)));
        await idle();
        expect(seen(loaded)).toEqual(seen(game));
        // Each prompt answered (the last option), the stack resolved.
        for (let i = 0; i < 40 && (loaded.hasPendingSelections || !loaded.stack.isEmpty()); i++) {
            const prompt = [...loaded.pendingMultipleSelections.values()][0];
            if (prompt) helper.executeSubmitSelectionRequest(loaded, { requestId: prompt.requestId, selections: TargetBuilder.convertToSelectionItems(prompt.options.slice(-1)) }, loaded.entityHandler.getPlayerById(prompt.playerId));
            else await helper.executeResolveRequest(loaded, loaded.currentPlayer).catch(() => {});
            await idle();
        }
        expect(loaded.hasPendingSelections).toBe(false);
        const again = await loadGameFromLogs(throughJson(loaded.saveLog));
        await idle();
        expect(seen(again)).toEqual(seen(loaded));
    });
});
