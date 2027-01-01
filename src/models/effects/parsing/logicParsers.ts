import {Game} from "@/models/game.ts";
import * as active from "@/models/effects/activeEffect.ts";
import * as passive from "@/models/effects/passiveEffect.ts";
import {NumberRobustString} from "@/models/effects/parsing/numberRobustString.ts";
import {EffectData, type EffectFunction, type SyncEffectFunction} from "@/models/types/cardTypes.ts";
import type {OnDeathMonsterData, OnItemGainedAfterData, OnPurchaseSuccessData, OnRollData} from "@/models/types/eventTypes.ts";
import {Monster} from "@/models/entities/monster.ts";
import {Player} from "@/models/entities/player.ts";
import {noTargets} from "@/models/effects/parsing/selectors.ts";
import {effectParser, syncEffectParser, type AsyncParsedEffect, type ParsedEffect, type SyncParsedEffect} from "@/models/effects/parsing/effectParser.ts";
import { addToStackEffect } from "@/models/effects/activeEffect.ts";
import { toSerializedTranslation } from "@/utils/translation";
import { GameError } from "@/models/GameError";
import { DiceRoll } from "@/models/stackElement";
import { LootCard, MonsterCard, RoomCard } from "@/models/cards";
import { addPassiveEffectToStack } from "@/models/effects/passiveEffect.ts";
import { CONDITIONS, eachText, LEAVES, SUBJECT_TEXT, SUBJECTS, whileText, type Subject } from "@/shared/effectCatalogue";
import type { TriggerEvent } from "@/models/types/eventTypes.ts";

export function eachTimeActivateItemEffect(s: string, game: Game): SyncParsedEffect {
    const restOfEffect = s.substring("each time a player activates an item, they".length).trim();
    const restParsed = effectParser(restOfEffect, game, true);
    return {
        effectFunction: passive.onAnyEventEffect("on:item:activated", [restParsed.effectFunction], game, s),
        targetSelectors: restParsed.targetSelectors
    };
}

export function parseEachTimeRollEffect(s: string, game: Game, nr?: NumberRobustString): SyncParsedEffect {
    const numberRobustString = nr ?? new NumberRobustString(s);
    const masked = numberRobustString.toString();

    // Check for "each time the attacking player rolls an attack roll of X"
    const attackingPrefix = "each time the attacking player rolls an attack roll of x";
    if (masked.startsWith(attackingPrefix)) {
        const rollValue = numberRobustString.numbers[0];
        if(rollValue === undefined) throw new GameError(`Could not parse 'Each time the attacking player rolls an attack roll of X' effect: ${s}`,
            toSerializedTranslation("error.parsingError", {error: `Could not parse 'Each time the attacking player rolls an attack roll of X' effect: ${s}`})
        );
        let restOfEffect = (numberRobustString.restAfter(attackingPrefix) ?? "").trim();
        if (restOfEffect.startsWith(",")) restOfEffect = restOfEffect.substring(1).trim();
        restOfEffect = restOfEffect.replace(/^they\b/iu, "").trim();
        if (restOfEffect.startsWith("may") ||
            restOfEffect.startsWith("must")
        ) {
            restOfEffect = "you " + restOfEffect;
        }
        const restParsed = effectParser(restOfEffect, game, true);
        const diceIssueTheEvent = !restOfEffect.startsWith("this");
        return {
            effectFunction: passive.onAttackingPlayerRollEffect([rollValue], restParsed.effectFunction, game, diceIssueTheEvent),
            targetSelectors: restParsed.targetSelectors
        };
    }

    const theyPrefixes = [
        "each time a player rolls a x, they ",
        "each time a player rolls a x they ",
    ] as const;
    // If "you" is present, handling it requires having both you and they.
    // So far only "they must give you a loot card" is using it.
    const theyPrefix = theyPrefixes.find((p) => masked.startsWith(p));
    if (theyPrefix && !s.split(" ").includes("you")) {
        const rollValue = numberRobustString.numbers[0];
        if(rollValue === undefined) throw new GameError(`Could not parse 'Each time a player rolls a X' effect: ${s}`,
            toSerializedTranslation("error.parsingError", {error: `Could not parse 'Each time a player rolls a X' effect: ${s}`})
        );
        let restOfEffect = (numberRobustString.restAfter(theyPrefix) ?? "").trim();
        if (restOfEffect.startsWith("may") ||
            restOfEffect.startsWith("must")
        ) {
            restOfEffect = "you " + restOfEffect;
        }
        const restParsed = effectParser(restOfEffect, game, true);
        return {
            effectFunction: passive.onRollEffect([rollValue], restParsed.effectFunction, game, true),
            targetSelectors: restParsed.targetSelectors
        };
    }

    const genericPrefix = "each time a player rolls a x";
    if (masked.startsWith(genericPrefix)) {
        const rollValue = numberRobustString.numbers[0];
        if(rollValue === undefined) throw new GameError(`Could not parse 'Each time a player rolls a X' effect: ${s}`,
            toSerializedTranslation("error.parsingError", {error: `Could not parse 'Each time a player rolls a X' effect: ${s}`})
        );
        let restOfEffect = (numberRobustString.restAfter(genericPrefix) ?? "").trim();
        if (restOfEffect.startsWith(",")) restOfEffect = restOfEffect.substring(1).trim();
        const restParsed = effectParser(restOfEffect, game, true);
        return {
            effectFunction: passive.onRollEffect([rollValue], restParsed.effectFunction, game),
            targetSelectors: restParsed.targetSelectors
        };
    }
    throw new GameError(`Could not parse 'Each time a player rolls a X' effect: ${s}`,
        toSerializedTranslation("error.parsingError", {error: `Could not parse 'Each time a player rolls a X' effect: ${s}`})
    );
}

export function parseWhenActivePlayerRollsEffect(s: string, game: Game, nr?: NumberRobustString): SyncParsedEffect {
    const numberRobustString = nr ?? new NumberRobustString(s);
    const masked = numberRobustString.toString();
    const prefix = "when the active player rolls a x";
    if (masked.startsWith(prefix)) {
        const rollValue = numberRobustString.numbers[0];
        if(rollValue === undefined) throw new GameError(`Could not parse 'When the active player rolls a X' effect: ${s}`,
            toSerializedTranslation("error.parsingError", {error: `Could not parse 'When the active player rolls a X' effect: ${s}`})
        );
        let restOfEffect = (numberRobustString.restAfter(prefix) ?? "").trim();
        if (restOfEffect.startsWith(",")) restOfEffect = restOfEffect.substring(1).trim();
        const restParsed = effectParser(restOfEffect, game, true);
        return {
            effectFunction: passive.onActivePlayerRollEffect([rollValue], restParsed.effectFunction, game),
            targetSelectors: restParsed.targetSelectors
        };
    }
    throw new GameError(`Could not parse 'When the active player rolls a X' effect: ${s}`,
        toSerializedTranslation("error.parsingError", {error: `Could not parse 'When the active player rolls a X' effect: ${s}`})
    );
}

export function ParseWhenGainOrPurchaseThis(s: string, game: Game): SyncParsedEffect {
    const restOfEffect = s.substring("when you gain or purchase this, ".length).trim();
    const restParsed = effectParser(restOfEffect, game, true);
    // Only drawing it from the treasure deck or purchasing it counts: being given or stealing it does not.
    const isThis = (effect: EffectData, event: OnItemGainedAfterData | OnPurchaseSuccessData) => event.card === effect.it;
    const onGain = passive.onYourEventEffect("on:item:gained:after", [restParsed.effectFunction], game, s, false, isThis);
    const onPurchase = passive.onYourEventEffect("on:purchase:success", [restParsed.effectFunction], game, s, false, isThis);
    return noTargetSyncEffect((data: EffectData) => onGain(data) && onPurchase(data));
}

export function parseThisBecomesAnItemEffect(s: string, game: Game): ParsedEffect {
    const restOfEffect = s.split("\"")[1];
    if (!restOfEffect) throw new GameError(`Could not parse 'this becomes an item with' effect: ${s}`, toSerializedTranslation("error.parsingError", {error: `Could not parse 'this becomes an item with' effect: ${s}`}));
    // The item's ability, parsed here only to find an error now. "[Paid Effect] Pay 1¢: Loot 1." is a cost and an effect;
    // its tag may be gone already (prepareStringForParsing takes out the text's first "[… Effect] ").
    const tag = /^\[(tap|paid) effect\]\s*/.exec(restOfEffect);
    const ability = tag ? restOfEffect.substring(tag[0].length) : restOfEffect;
    const colon = ability.indexOf(": ");
    if (colon > 0 && tag?.[1] !== "tap") {
        effectParser(ability.substring(0, colon), game);
        effectParser(ability.substring(colon + 1).trim(), game, true);
    } else if (tag) effectParser(ability, game, true);
    else if (syncEffectParser(ability, game) === null) effectParser(ability, game, true);
    return {
        effectFunction: async (data: EffectData): Promise<boolean> => {
            // s is lowercased by the parser: retrieve the original text so that markers such as "[Tap Effect]" are kept.
            const itemEffect = data.it.effectOutcomes.find(o => o.toLowerCase().includes("becomes an item with"))?.split("\"")[1] ?? restOfEffect;
            if (data.it instanceof MonsterCard) {
                const owner = data.issuer instanceof Player ? data.issuer : game.currentPlayer;
                game.cardHandler.turnMonsterIntoItem(owner, data.it, [itemEffect]);
                return true;
            }
            if (data.it instanceof LootCard === false) return false;
            const card = data.it;
            // Only from the discard: an item already ("Roll 3 times- … 3-6: This becomes an item …" rolled twice) may be
            // another card's copy meanwhile (an eternal D6), which the loot discard doesn't take.
            const fromDiscard = card.isIn("discard") && game.decks.loot.getFromDiscard(card);
            if (!fromDiscard && game.cardHandler.movedSincePlayed(card)) return false; // from the discard, or still resolving
            // Out of play again (destroyed, put into a hand or a deck), it is the loot card it was: played again, it does
            // what the loot card says (not entering play at once, as Pills! with a roll of 1 the next time).
            const lootOutcomes = card.effectOutcomes;
            card.zoneMarker.onMoved = (zone) => {
                if (zone.kind === "inplay" || zone.kind === "character") return;
                card.zoneMarker.onMoved = undefined;
                card.effectOutcomes = lootOutcomes;
                card.swapEffectInterfaces();
                card.trinket = false;
                card.resetAfterEffect();
            };
            data.it.effectOutcomes = [itemEffect];
            data.it.swapEffectInterfaces();
            data.it.trinket = true;
            data.it.afterEffect = "addInPlay";
            game.cardHandler.attachEffectsToCard(data.it, true);
            // Still resolving (its whole effect): it enters play as it finishes, as a trinket does (handleLootCardEffectResolution).
            if (fromDiscard)
                game.cardHandler.addInPlay(data.issuer as Player, data.it);
            return true;
        },
        // The item's ability isn't used now: its targets are chosen when the item uses it.
        targetSelectors: []
    };
}

export function parseYouMayEffect(s: string, game: Game): ParsedEffect {
    const restOfEffect = s.substring("you may".length).trim();
    const shouldHandleYouMay = [true];
    const restParsed = effectParser(restOfEffect, game, true, shouldHandleYouMay);
    return {
        effectFunction: async (data: EffectData): Promise<boolean> => {
            if (data.issuer instanceof Player === false) return false;
            let choice = !shouldHandleYouMay[0];
            if (!choice) {
                const selection = await data.selectAndRecord(game, data.issuer, 0, 1, [data.it], toSerializedTranslation("pending.useItemEffect", { card: data.it.nameKey }), data.serializedCardAndBox, false, true, false);
                choice = selection.selected.length > 0;
            }
            if (choice) {
                return restParsed.effectFunction(data);
            }
            return false;
        },
        targetSelectors: restParsed.targetSelectors
    };
}

export function parseAtTheEndOfTheTurnItWasPlayedEffect(s: string, game: Game, onlyOneTurn: boolean): SyncParsedEffect {
    const restOfEffect = s.substring(s.indexOf(",") + 1).trim();
    const restParsed = effectParser(restOfEffect, game, true);
    return {
        effectFunction: (data: EffectData) => {
                // "At the end of the turn, ..." is a static ability of a room or a monster (each turn: "put this into
                // discard"); in an item's ability that resolves (Plan C: "... At the end of the turn, kill all players.")
                // it is a delayed trigger for the end of that turn only.
                const oneTurn = onlyOneTurn || !(data.it instanceof RoomCard || data.it instanceof MonsterCard);
                let offEvent: (() => void) | null = null;
                let turn = game.turnHandler.numberOfTurnsSinceBeginning;
        
                offEvent = game.emitter.on("on:turn:end", (eventData) => {
                    const eventIssuer = eventData.eventIssuer;
                    data.targets = [];
                    data.clearSelectionRecord();
                    // Add all effects as a single stack element
                    const effect = async (effectData: EffectData): Promise<boolean> => {
                        if (game.turnHandler.numberOfTurnsSinceBeginning !== turn && oneTurn) return false;
                        await restParsed.effectFunction(effectData);
                        return true;
                    };
                    if(oneTurn)
                    {
                        offEvent?.();
                        offEvent = null;
                    }
                    addPassiveEffectToStack(game, effect, data, s);
                });
        
                // A static ability ends with its card. A delayed trigger made by an ability that resolved (oneTurn)
                // still triggers if the card changed control or left play meanwhile (rules, continuous effects).
                if(!oneTurn)
                    data.it.cleaners.push(() => {
                        offEvent?.();
                        offEvent = null;
                    });
                return true;
            },
        targetSelectors: restParsed.targetSelectors
    };
}

export function parseIfAPlayerDiedThisTUrnEffect(s: string, game: Game, includingCurrent: boolean): AsyncParsedEffect {
    const restOfEffect = s.substring(s.indexOf(",") + 1).trim();
    const restParsed = effectParser(restOfEffect, game, true);
    return {
        effectFunction: async (data: EffectData): Promise<boolean> => {
            const playersWhoDied = game.players.filter(p => p.isDead && (includingCurrent || p !== game.currentPlayer));
            if (playersWhoDied.length === 0) return false;
            await restParsed.effectFunction(data);
            return true;
        },
        targetSelectors: restParsed.targetSelectors
    }
}

export function parseWhenThisEntersMonsterSlotEffect(s: string, game: Game): SyncParsedEffect {
    const restOfEffect = s.substring("When this is put into a monster slot, ".length).trim();
    const restParsed = effectParser(restOfEffect, game, true); // a triggered ability: targets chosen as it resolves
    if(restParsed === null)
        throw new GameError(`Could not parse 'When this is put into a monster slot, ' effect: ${s}`, toSerializedTranslation("error.parsingError", {error: `Could not parse 'When this is put into a monster slot, ' effect: ${s}`}));
    return {
        effectFunction: (data: EffectData): boolean => {
            if(data.it instanceof MonsterCard === false) return false;
            if(game.encounters.cardsOnTop.includes(data.it) === false) return false;
            addPassiveEffectToStack(game, restParsed.effectFunction, data, s);
            return true;
        },
        targetSelectors: restParsed.targetSelectors
    };
}

/** "As your turn ends" triggers before "at the end of your turn" ones, so their effects apply to them. */
export function parseAtTheEndOfYourTurnEffect(s: string, game: Game): SyncParsedEffect {
    const prefix = s.startsWith("as your turn ends, ") ? "as your turn ends, " : "at the end of your turn, ";
    const restOfEffect = s.substring(prefix.length).trim();
    const restParsed = effectParser(restOfEffect, game, true);
    return {
        effectFunction: prefix === "as your turn ends, " ? passive.asYourTurnEffect(game, "as:turn:end", restParsed.effectFunction)
            : passive.onYourEventEffect("on:turn:end", [restParsed.effectFunction], game, s),
        targetSelectors: restParsed.targetSelectors
    };
}

export function parseAtTheEndOfEachTurnEffect(s: string, game: Game): SyncParsedEffect {
    const restOfEffect = s.substring("at the end of each turn, ".length).trim();
    const restParsed = effectParser(restOfEffect, game, true);
    return {
        effectFunction: passive.onAnyEventEffect("on:turn:end", [restParsed.effectFunction], game, s),
        targetSelectors: restParsed.targetSelectors
    };
}

/** Rules (Monster Death): "when this dies" triggers before the rewards are gained (step 2), "after gaining rewards" after (step 4). */
export function parseWhenThisDiesEffect(s: string, game: Game): SyncParsedEffect {
    const afterRewards = s.startsWith("when this dies, after gaining rewards, ");
    const restOfEffect = afterRewards
            ? s.substring("when this dies, after gaining rewards, ".length).trim()
            :
            s.substring("when this dies, ".length).trim();
    const restParsed = effectParser(restOfEffect, game, true);
    return {
        effectFunction: passive.onYourEventEffect(afterRewards ? "on:death:monster:after-rewards" : "on:death:monster", [restParsed.effectFunction], game, s),
        targetSelectors: restParsed.targetSelectors
    };
}

/** "As your turn starts" triggers before "at the start of your turn" ones, so their effects apply to them. */
export function parseAtTheStartOfYourTurnEffect(s: string, game: Game): SyncParsedEffect {
    const prefix = s.startsWith("as your turn starts, ") ? "as your turn starts, " : "at the start of your turn ";
    const restOfEffect = s.substring(prefix.length).trim();
    const restParsed = effectParser(restOfEffect, game, true);
    return {
        effectFunction: prefix === "as your turn starts, " ? passive.asYourTurnEffect(game, "as:turn:start", restParsed.effectFunction)
            : passive.onYourEventEffect("on:turn:start", [restParsed.effectFunction], game, s),
        targetSelectors: restParsed.targetSelectors
    };
}

export function parseEachTimeRollSameResXInRowEffect(s: string, x: number, game: Game): SyncParsedEffect {
    const restParsed = effectParser(s.substring(s.indexOf(",") + 1).trim(), game, true);
    // Kept on the card for its controller: subscribing the ability again for the same controller keeps the streak,
    // a new controller starts a new one.
    const memory = (effectData: EffectData): { val: number, inRow: number, turn: number } =>
        effectData.it.abilityMemory(`rollSameResInRow:${s}`, effectData.issuer, () => ({ val: 0, inRow: 0, turn: game.turnHandler.numberOfTurnsSinceBeginning }));
    const listen = passive.onYourEventEffect("on:dice:resolved", [restParsed.effectFunction], game, s, true, (
        effectData: EffectData, event: OnRollData) => {
            const streak = memory(effectData);
            // A new turn starts a new streak.
            if(streak.turn !== game.turnHandler.numberOfTurnsSinceBeginning) {
                streak.turn = game.turnHandler.numberOfTurnsSinceBeginning;
                streak.inRow = 0;
            }
            if(event.eventIssuer !== effectData.issuer) return false;
            // Only rolls made on your own turn count.
            if(game.currentPlayer !== effectData.issuer) return false;
            if(event.dice instanceof DiceRoll === false) return false;
            const roll = event.dice as DiceRoll;
            if(roll.value === streak.val) {
                streak.inRow++;
            } else {
                streak.val = roll.value;
                streak.inRow = 1;
            }
            return streak.inRow >= x;
        }, false
    );
    return noTargetSyncEffect((data: EffectData) => {
        memory(data); // a new controller: a new streak
        return listen(data);
    });
}

export function parseOnDamageTakenEffect(s: string, game: Game): SyncParsedEffect {
    const restOfEffect = s.substring(s.indexOf(",") + 1).trim();
    const restParsed = effectParser(restOfEffect, game, true);
    return {
        effectFunction: passive.onDamageTakenEffect([restParsed.effectFunction], game),
        targetSelectors: restParsed.targetSelectors
    };
}

export function parseLvXEffect(s: string, game: Game, nr?: NumberRobustString): SyncParsedEffect {
    nr = nr ?? new NumberRobustString(s);
    const lvl = nr.nextNumber();
    const effectString = s.substring(s.indexOf("]") + 1).trim();
    const restParsed = syncEffectParser(effectString, game);
    if(restParsed === null) throw new GameError(`Could not parse 'LvX' effect: ${s}`, toSerializedTranslation("error.parsingError", {error: `Could not parse 'LvX' effect: ${s}`}));
    return noTargetSyncEffect(passive.lvlXaddListenerEffect([restParsed.effectFunction], lvl, game));
}

export function parseTheyEffect(s: string, game: Game): ParsedEffect {
    const restOfEffect = s.substring("they".length).trim().replaceAll("they", "you");
    const restParsed = effectParser(restOfEffect, game, true);
    return {
        effectFunction: active.dataNextIsIssuerEffect(game, [restParsed.effectFunction]),
        targetSelectors: restParsed.targetSelectors
    };
}

export function parseWhenThisEntersPlay(s: string, game: Game): ParsedEffect {
    const restOfEffect = s.substring("when this enters play,".length).trim();
    const restParsed = effectParser(restOfEffect, game, true);
    return noTargetEffect(async (data: EffectData) => data.it.resubscribing ? true : restParsed.effectFunction(data));
}

export function syncParseWhenThisEntersPlay(s: string, game: Game): SyncParsedEffect {
    const restOfEffect = s.substring("when this enters play,".length).trim();
    const restParsed = effectParser(restOfEffect, game, true);
    const addToStack = addToStackEffect(game, restParsed.effectFunction, s);
    return noTargetSyncEffect((data: EffectData) => data.it.resubscribing ? true : addToStack(data));
}

export function parseFirstKillMonsterTurnEffect(s: string, game: Game): SyncParsedEffect {
    const restOfEffect = s.substring("the first time you kill a monster on your turn, ".length).trim();
    const restParsed = effectParser(restOfEffect, game, true);
    return {
        effectFunction: passive.onFirstKillMonsterYourTurnEffect([restParsed.effectFunction], game),
        targetSelectors: restParsed.targetSelectors
    };
}

export function parseEachTimeDeclareAttackEffect(s: string, game: Game): SyncParsedEffect {
    const restOfEffect = s.substring(s.indexOf(",") + 1).trim();
    const restParsed = effectParser(restOfEffect, game, true);
    return {
        effectFunction: passive.onYourEventEffect("on:attack:declared", [restParsed.effectFunction], game, s),
        targetSelectors: restParsed.targetSelectors
    };
}

export function parseWhenThisDiesOnAttackRoll(s: string, game: Game, value: number): SyncParsedEffect {
    const rollValues = [value];
    const restOfEffect = s.substring(s.indexOf(",") + 1).trim();
    const restParsed = effectParser(restOfEffect, game, true);
    return {
        effectFunction: passive.onYourEventEffect("on:death:monster", [restParsed.effectFunction], game, s, false, 
            (effectData: EffectData, eventData: OnDeathMonsterData) =>
            {
                const { eventIssuer, target, source } = eventData;
                if (effectData.issuer !== eventIssuer) return false;
                if(source instanceof DiceRoll === false) return false;
                const roll = source as DiceRoll;
                if(!rollValues.includes(roll.value)) return false;
                return true;
            }
        ),
        targetSelectors: restParsed.targetSelectors
    };
}

export function parseEachTimeYouKillSpecificTypeEffect(s: string, game: Game, type: "monster" | "player"): SyncParsedEffect {
    const restOfEffect = s.substring(`each time you kill a ${type}, `.length).trim();
    const restParsed = effectParser(restOfEffect, game, true);
    return {
        effectFunction: passive.onYourKillEffect([restParsed.effectFunction], game, s, (effectData: EffectData, eventData: OnDeathMonsterData) => {
            return eventData.eventIssuer instanceof (type === "monster" ? Monster : Player);
        }),
        targetSelectors: restParsed.targetSelectors
    };
}

export function parseEachTimeAnotherPlayerDiesEffect(s: string, game: Game): SyncParsedEffect {
    const restOfEffect = s.substring("each time another player dies, ".length).trim();
    const restParsed = effectParser(restOfEffect, game, true);
    return noTargetSyncEffect(passive.onAnotherPlayerEventEffect("on:death:before-penalty", [restParsed.effectFunction], game, s));
}

export function parseEachTimeWouldRollEffect(s: string, game: Game): SyncParsedEffect {
    const nr = new NumberRobustString(s);
    const masked = nr.toString();
    const prefix = "each time a player would roll a x";
    if (!masked.startsWith(prefix))
        throw new GameError(`Could not parse 'Each time a player would roll a X' effect: ${s}`, toSerializedTranslation("error.parsingError", {error: `Could not parse 'Each time a player would roll a X' effect: ${s}`}));

    const value = nr.numbers[0];
    if (value === undefined) throw new GameError(`Could not parse 'Each time a player would roll a X' effect: ${s}`, toSerializedTranslation("error.parsingError", {error: `Could not parse 'Each time a player would roll a X' effect: ${s}`}));
    let restOfEffect = (nr.restAfter(prefix) ?? "").trim();
    if (restOfEffect.startsWith(",")) restOfEffect = restOfEffect.substring(1).trim();
    const restParsed = effectParser(restOfEffect, game, true);
    return {
        effectFunction: passive.onWouldRollEffect([restParsed.effectFunction], [value], game),
        targetSelectors: restParsed.targetSelectors
    };
}

export function parseCurseEffect(s: string, game: Game): SyncParsedEffect {
    const restOfEffect = s.trim();
    const restParsed = syncEffectParser(restOfEffect, game);
    if(restParsed === null) throw new GameError(`Could not parse 'Curse' effect: ${s}`, toSerializedTranslation("error.parsingError", {error: `Could not parse 'Curse' effect: ${s}`}));
    return {
        effectFunction: passive.curseEffect(restParsed.effectFunction, game),
        targetSelectors: restParsed.targetSelectors
    };
}

export function noTargetEffect(effectFunction: EffectFunction): ParsedEffect {
    return {effectFunction, targetSelectors: noTargets};
}

export function noTargetSyncEffect(effectFunction: SyncEffectFunction): SyncParsedEffect {
    return {effectFunction, targetSelectors: noTargets};
}

export function tillEndTurnOnAttackRoll(game: Game, s: string, values: number[]): SyncEffectFunction {
    const restOfEffect = s.substring(s.indexOf(",", s.indexOf(",") + 1) + 1).trim();
    const restParsed = effectParser(restOfEffect, game, true).effectFunction;
    return (data: EffectData) => {
        let offEndTurn: (() => void) | null = null;
        let offRoll: (() => void) | null = null;
        // Listen for the next would roll event on this player
        offRoll = game.emitter.on("on:attack:roll", ({eventIssuer, dice}: OnRollData) => {
            if (values.includes(dice.value)) {
                // Each time, its targets are chosen anew (not those of the previous time), as it resolves.
                data.targets = [];
                data.clearSelectionRecord();
                passive.addPassiveEffectToStack(game, restParsed, data, s);
            }
        });
        // Rules, continuous effects: it lasts till end of turn, even if the card that created it (Lemon Mishap's ↷)
        // changes control or leaves play meanwhile (so it isn't one of the card's cleaners).
        offEndTurn = game.emitter.on("till:turn:end", () => {
            offRoll?.();
            offRoll = null;
            offEndTurn?.();
            offEndTurn = null;
        });
        return true;
    };
}

export function parseWhileYouControlThisSoulEffect(s: string, game: Game): SyncParsedEffect {
    const restOfEffect = s.replace("while you control this soul, ", "").trim();
    // The ability the soul gives is read as a passive ability of a card (attachEffectsToCard): "you may add or subtract …"
    // is a lasting ability, not "you may" in front of an effect.
    const lasting = syncEffectParser(restOfEffect, game);
    const restParsed = lasting ?? effectParser(restOfEffect, game, true);
    return {
        // A lasting ability or a trigger starts as the soul is gained, without the stack.
        effectFunction: passive.whileYouControlThisSoulEffect([restParsed.effectFunction], game, lasting !== null),
        targetSelectors: restParsed.targetSelectors
    };
}

/* The custom cards' forms (src/shared/effectCatalogue.ts): conditions, "while", "each …", "repeat", triggers. */

/** Reads "if …, " (or "while …, ") of CONDITIONS at the start of s: its id, its numbers and what follows. */
function readCondition(s: string, word: "if" | "while"): { id: string; n: number[]; rest: string } | null {
    for (const c of CONDITIONS) {
        if (word === "while" && !c.while) continue;
        const text = (word === "if" ? c.text : whileText(c)).trim();
        const pattern = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\{\d+\\\}/g, "\\+?(\\d+)");
        const m = new RegExp(`^${pattern}\\s*`).exec(s);
        if (m) return { id: c.id, n: m.slice(1).map(Number), rest: s.slice(m[0].length) };
    }
    return null;
}

const youOf = (data: EffectData): Player | undefined => (data.issuer instanceof Player ? data.issuer : undefined);

/** Whether the condition holds, for the ability's controller ("you") and its card ("this"). */
export function conditionHolds(id: string, n: readonly number[], game: Game): ((data: EffectData) => boolean) | null {
    const k = n[0] ?? 0;
    switch (id) {
        case "a-non-active-player-died": return () => game.players.some(p => p.isDead && p !== game.currentPlayer);
        case "a-player-died": return () => game.players.some(p => p.isDead);
        case "you-have-coins": return data => (youOf(data)?.coins ?? 0) >= k;
        case "you-have-souls": return data => (youOf(data)?.totalSouls ?? 0) >= k;
        case "you-have-loot": return data => (youOf(data)?.hand.cards.length ?? 0) >= k;
        case "you-have-no-loot": return data => youOf(data)?.hand.cards.length === 0;
        case "you-control-items": return data => (youOf(data)?.inPlay.length ?? 0) >= k;
        case "most-souls": return data => {
            const you = youOf(data);
            return you !== undefined && game.players.every(p => p.totalSouls <= you.totalSouls);
        };
        case "your-turn": return data => data.issuer === game.currentPlayer;
        case "not-your-turn": return data => data.issuer !== game.currentPlayer;
        case "this-has-counters": return data => data.it.counters.value("normal") >= k;
    }
    return null;
}

/**
 * "If you have 10¢ or more, A" / "… A. Otherwise, B" (a condition of CONDITIONS): A only if it holds, else B. All that
 * follows the condition is A (and B), split at its first ". otherwise, ".
 */
export function parseConditionEffect(s: string, game: Game): AsyncParsedEffect | null {
    const read = readCondition(s, "if");
    const holds = read && conditionHolds(read.id, read.n, game);
    if (!read || !holds) return null;
    const at = read.rest.indexOf(". otherwise, ");
    const first = effectParser(at >= 0 ? read.rest.slice(0, at + 1) : read.rest, game, true);
    const otherwise = at >= 0 ? effectParser(read.rest.slice(at + ". otherwise, ".length), game, true) : undefined;
    return {
        effectFunction: async (data: EffectData): Promise<boolean> => {
            if (holds(data)) {
                await first.effectFunction(data);
                return true;
            }
            if (!otherwise) return false;
            await otherwise.effectFunction(data);
            return true;
        },
        targetSelectors: [...first.targetSelectors, ...(otherwise?.targetSelectors ?? [])],
    };
}

/** "While you have 10¢ or more, +1 [atk]": a lasting ability, on while the condition holds (whileConditionEffect). */
export function parseWhileEffect(s: string, game: Game): SyncParsedEffect | null {
    const read = readCondition(s, "while");
    const holds = read && conditionHolds(read.id, read.n, game);
    if (!read || !holds) return null;
    // A lasting ability: "you may add or subtract …" is one, not "you may" in front of an effect.
    const restParsed = syncEffectParser(read.rest, game) ?? effectParser(read.rest, game);
    return { effectFunction: passive.whileConditionEffect(holds, [restParsed.effectFunction], game), targetSelectors: restParsed.targetSelectors };
}

/** The leaves an "each" effect can say, by their masked text written for "they" (eachText): their catalogue text. */
let eachLeaves: Map<string, string> | undefined;
function eachLeafTexts(): Map<string, string> {
    if (eachLeaves) return eachLeaves;
    eachLeaves = new Map();
    for (const leaf of LEAVES) {
        const said = leaf.kind === "static" ? undefined : eachText(leaf.text);
        if (said) eachLeaves.set(new NumberRobustString(said.replace(/\{\d+\}/g, "1")).normalizedMasked, leaf.text);
    }
    return eachLeaves;
}

/** Who "each other player", "the player to your left"… is, for the ability's controller: in turn order from the active player. */
export function subjectPlayers(game: Game, who: Subject, data: EffectData): Player[] {
    const you = youOf(data) ?? game.currentPlayer;
    const order = game.eachPlayerOrder(data.issuer);
    const most = (value: (p: Player) => number) => {
        const top = Math.max(...order.map(value));
        return order.filter(p => value(p) === top);
    };
    switch (who) {
        case "eachPlayer": return order;
        case "eachOtherPlayer": return order.filter(p => p !== you);
        case "eachNonActivePlayer": return order.filter(p => p !== game.currentPlayer);
        case "left": return [game.turnHandler.getPlayerTo(you, "left")];
        case "right": return [game.turnHandler.getPlayerTo(you, "right")];
        case "mostSouls": return most(p => p.totalSouls);
        case "mostCoins": return most(p => p.coins);
        case "mostLoot": return most(p => p.hand.cards.length);
    }
}

/**
 * "Each other player loses 1¢" (the "each" node): the leaf it says, written for "you" ("lose 1¢"), done by each of them as
 * "you", its targets chosen by them as it resolves. Only a text that is such a leaf after its subject.
 */
export function parseEachEffect(s: string, game: Game): AsyncParsedEffect | null {
    for (const who of SUBJECTS) {
        const prefix = `${SUBJECT_TEXT[who]} `;
        if (!s.startsWith(prefix)) continue;
        const nr = new NumberRobustString(s.slice(prefix.length));
        const leafText = eachLeafTexts().get(nr.normalizedMasked);
        if (leafText === undefined) continue; // "each player " of "each player with the most souls …"
        const youText = leafText.replace(/\{\d+\}/g, () => String(nr.nextNumber()));
        const parsed = effectParser(youText, game, true);
        return {
            effectFunction: async (data: EffectData): Promise<boolean> => {
                const players = subjectPlayers(game, who, data);
                for (const player of players)
                    await parsed.effectFunction(new EffectData(data.it, () => player, [], data.visualEffectBox));
                return players.length > 0;
            },
            targetSelectors: noTargets,
        };
    }
    return null;
}

/** "Repeat 3 times: A": A that many times, its targets chosen each time as it resolves. */
export function parseRepeatEffect(s: string, game: Game): AsyncParsedEffect | null {
    const m = /^repeat (\d+) times:\s*/.exec(s);
    if (!m) return null;
    const times = Number(m[1]);
    const parsed = effectParser(s.slice(m[0].length), game, true);
    return {
        effectFunction: async (data: EffectData): Promise<boolean> => {
            let done = false;
            // Each time in the ability's context: the player it read ("that player") and the targets it hasn't read, as a
            // trigger's ("the first time you would gain ¢ on each of your turns, repeat 3 times: gain 1¢ instead" reads
            // the gain each time; without it, nothing to replace). What it chooses, it chooses each time (parsed so).
            for (let i = 0; i < times; i++)
                done = (await parsed.effectFunction(data.withIssuer(data.issuerProvider))) || done;
            return done;
        },
        targetSelectors: noTargets,
    };
}

/** The custom cards' triggers: the text, the event, whose it is, and when it counts. Ignored while their effect resolves. */
const ONCE_TRIGGERS: readonly [string, TriggerEvent, "you" | "another" | "any", (data: EffectData, event: any) => boolean][] = [
    ["each time you loot, ", "on:loot:after", "you", (_d, e) => e.numberOfCards > 0],
    ["each time you play a loot card, ", "on:loot:played", "you", () => true],
    ["each time you gain ¢, ", "on:coin:gained:after", "you", (_d, e) => (e.coinGained?.[0] ?? 0) > 0],
    ["each time you lose ¢, ", "on:coin:lost:after", "you", (_d, e) => e.coinLost > 0],
    ["each time you lose a soul, ", "on:soul:removed", "you", () => true],
    ["each time you gain a treasure, ", "on:item:gained:after", "you", () => true],
    ["each time an item you control is destroyed, ", "on:item:destroyed:after", "you", () => true],
    ["each time you discard a loot card, ", "on:loot:discarded", "you", () => true],
    ["each time another player loots, ", "on:loot:after", "another", (_d, e) => e.numberOfCards > 0],
    ["each time another player plays a loot card, ", "on:loot:played", "another", () => true],
    ["each time a counter is put on this, ", "on:counter:modified", "any", (d, e) => e.receiver === d.it && e.newValue > e.previousValue],
];

export function parseOnceTrigger(s: string, game: Game): SyncParsedEffect | null {
    for (const [text, event, who, condition] of ONCE_TRIGGERS) {
        if (!s.startsWith(text)) continue;
        const restParsed = effectParser(s.slice(text.length), game, true);
        return { effectFunction: passive.onEventOnceEffect(event, [restParsed.effectFunction], game, s, who, condition), targetSelectors: restParsed.targetSelectors };
    }
    return null;
}

