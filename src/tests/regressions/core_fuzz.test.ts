import { describe, it } from "bun:test";
import { ActionType, Bot, PlayLootAction, PurchaseAction, UseItemAction } from "@/models/bots";
import { GameError } from "@/models/GameError";
import { TargetBuilder } from "@/models/targetBuilder";
import { randomSelect, randomSelectMultiple, setupTestGame } from "../testHelpers";

const NB_GAMES = Number(process.env.FUZZ_GAMES ?? 0);
const MAX_STEPS = Number(process.env.FUZZ_STEPS ?? 3000);

describe("Random-play fuzz (opt-in: FUZZ_GAMES=n)", () => {
    it("random bot games: report crashes and softlocks", async () => {
        const findings: string[] = [];
        for (let g = 0; g < NB_GAMES; g++) {
            const seed = `fuzz-${process.env.FUZZ_OFFSET ?? 0}-${g}`;
            let step = 0;
            let lastAction = "";
            try {
                const { game, player1, player2 } = await setupTestGame({ playerCount: Number(process.env.FUZZ_PLAYERS ?? 2), randomSeed: seed, rooms: process.env.FUZZ_ROOMS ? "random" : false, bonusSouls: process.env.FUZZ_ROOMS ? "random" : [] });
                game.select = randomSelect;
                game.selectMultiple = randomSelectMultiple;
                const origRandom = Math.random;
                Math.random = game.random;
                const bots = game.players.map(p => new Bot(game, p)); void player1; void player2;
                try {
                    for (step = 0; step < MAX_STEPS && game.turnHandler.round < 25 && !game.isGameOver && !game.won; step++) {
                        const current = bots.find(b => b.me === game.currentPlayer)!;
                        const bot = game.random() < 0.9 ? current : bots[Math.floor(game.random() * bots.length)]!;
                        const action = bot.randomFeasibleAction;
                        if (action === null) {
                            if (bot !== current) continue;
                            if (bots.every(b => b.randomFeasibleAction === null)) {
                                findings.push(`${seed} step ${step}: SOFTLOCK no action. stack=${game.stack.elements.map(e => e.debugLogs).join(" | ")} pending=${game.hasPendingSelections} callbacks=${game.hasCallbacks()} turnStep=${game.turnStep} inCombat=${game.entitiesInCombat.map(e => e.id)} cur=${game.currentPlayer.id} dead=${game.currentPlayer.isDead} last=${lastAction}`);
                                break;
                            }
                            continue;
                        }
                        if (action.type === ActionType.PURCHASE) {
                            (action as PurchaseAction).index = game.actions.canPurchase(bot.me, "top") === true ? "top" : 0;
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
                        try {
                            await action.execute(game);
                        } catch (e) {
                            if (e instanceof GameError) {
                                if (/0 cards|Game is over/.test(e.message)) break;
                                continue;
                            }
                            findings.push(`${seed} step ${step}: CRASH ${(e as Error).stack?.split("\n").slice(0, 6).join(" <- ")} last=${lastAction}`);
                            break;
                        }
                    }
                } finally {
                    Math.random = origRandom;
                    if (process.env.FUZZ_VERBOSE) console.log(`${seed}: steps=${step} turns=${game.turnHandler.turnId} round=${game.turnHandler.round} won=${game.won} over=${game.isGameOver} last=${lastAction}`);
                }
            } catch (e) {
                findings.push(`${seed}: SETUP/OUTER ${(e as Error).stack?.split("\n").slice(0, 4).join(" <- ")}`);
            }
        }
        if (findings.length > 0)
            console.log("FUZZ FINDINGS:\n" + findings.join("\n"));
    }, 600000);
});
