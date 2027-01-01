// An active effect is an effect that is triggered by a player action, 
// as opposed to a passive effect which is triggered by a game event.


import { type OnAttackDeclaredData, type OnDeathBeforePenaltyData, type OnDeathMonsterData, type OnRollData } from "@/models/types/eventTypes";
import {
    findEffectTextNumbers,
    findValidEffectTextNumberReplacements,
    formatEffectTextNumber,
    replaceEffectTextNumber,
} from "@/shared/effectTextNumbers";
import { assertCardMatchesDeck, type Card, CharacterCard, Deck, isDeckType, ItemCard, LootCard, MonsterCard, RoomCard, TreasureCard } from "../cards";
import { LootCardEffect } from '../stackElement';
import { Animated } from "../entities/animated";
import { Entity } from "../entities/entity";
import { Monster } from "../entities/monster";
import { Player } from "../entities/player";
import { Game } from "../game";
import { GameError } from "@/models/GameError";
import type { StackElement } from "../stack";
import { DamageOnStack, DiceRoll, } from "../stackElement";
import { TargetBuilder } from "../targetBuilder";
import { deckSelector, inplayUnchargedItemSelector as inplayChargeableItemSelector, isChooseOneOptions, visibleItemSelector } from "../targetSelector";
import { type DeckType, EffectData, END_OF_TARGETS, type EffectFunction, type SyncEffectFunction, type AsyncEffectFunction, type TargetsSelector, type DecksCollection } from "../types/cardTypes";
import type { OnTurnEndData, OnTurnStartData } from "../types/eventTypes";
import { effectParser, INFINITY, type ParsedEffect, type SyncParsedEffect } from "./parsing/effectParser";
import * as passive from "./passiveEffect";
import * as room from "./roomEffects";
import { toSerializedTranslation, translationKeyFromCardSlug } from "@/utils/translation";
import { shuffle } from "@/utils/auxiliary";
import { vote } from "./vote";
import { type CounterType } from "@/shared/api"
import { EffectTextNumber } from "../effectTextNumber";

const qq = toSerializedTranslation;
export function gainCoinsEffect(game: Game, amount: number, issuerType: "issuer" | "current", youMayHandling: [false]): SyncEffectFunction
export function gainCoinsEffect(game: Game, amount: number, issuerType: "issuer" | "current", youMayHandling: [true]): AsyncEffectFunction
export function gainCoinsEffect(game: Game, amount: number, issuerType: "issuer" | "current" = "issuer", youMayHandling: boolean[] = [false]): EffectFunction {
    const youMay = youMayHandling[0];
    youMayHandling[0] = false;
    return async (data: EffectData) => {
        const issuer = issuerType === "issuer" ? data.issuer : game.currentPlayer;
        if(issuer instanceof Player === false) return false;
        if (youMay) {
            const choice = (await data.selectAndRecord(game, issuer as Player, 0, 1, [data.it], qq("pending.gainCoins"), data.serializedCardAndBox, false, true)).selected;
            if(choice.length === 0) return false;
        }
        game.gainCoins(issuer, amount, data.it);
        return true;
    };
}
export function CurrentPlayerDecidesToChangeRoom(game: Game): AsyncEffectFunction{
    return async (data: EffectData) => {
        if(game.rooms === undefined)
            return false;
        const selectedRoom = (await data.selectAndRecord(game, game.currentPlayer, 0, 1, [...game.rooms.activeRooms.filter((r) => r.canBeDiscarded)], qq("pending.canDiscardRoomCard"), data.serializedCardAndBox, true)).selected[0];
        if(selectedRoom)
            game.cardHandler.discard(selectedRoom);
        return selectedRoom !== undefined;
    }
}
export function flushShopOrUnattackedMonstersEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        const selected = (await data.selectAndRecord(game, game.currentPlayer, 0, 1, [game.decks.treasure, game.decks.monster], qq("pending.putShopItemsOrMonstersIntoDiscard"), data.serializedCardAndBox, false)).selected[0];
        if(selected === game.decks.treasure) {
            flushShopEffect(game, "discard")(data);
        }
        if(selected === game.decks.monster) {
            flushMonsterSlotsEffect(game, "discard")(data);
        }
        // Implementation for flushing shop items or unattacked monsters
        return true;
    };
}
export function activeKillsUpToXOtherPlayersEffect(game: Game, maxPlayers: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        const issuer = game.currentPlayer;
        const options = game.players.filter(p => p !== issuer && p.isDead === false);
        const playersToKill = (await data.selectAndRecord(game, issuer, 0, Math.min(maxPlayers, options.length), options, qq("pending.anyPlayers"), data.serializedCardAndBox, false, true)).selected as Player[];
        for (const player of playersToKill) {
            await game.entityHandler.kill(issuer, player, data.cardAndBox);
        }
        return true;
    };
}

export function loseCoinsEffect(game: Game, amount: number): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const nb = game.loseCoins(data.issuer, amount, true, "effect");
        return nb === amount;
    };
}

export function eachPlayerRollsSkipNextTurnEffect(game: Game, minRoll: number, maxRoll: number): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        for (const player of game.eachPlayerOrder(data.issuer)) {
            const roll = game.rollDice(player, data.it);
            roll.attachEffect(
                [1,2,3,4,5,6].map((value) => (data: EffectData): boolean => {
                    if(value < minRoll || value > maxRoll) return false;
                    game.playerSkipNextTurn(player);
                    return true;
                }),data.it, [], player);
        }
        return true;
    };
}

export function eachNonActivePlayerDiscardsLootEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        const choices = await data.selectMultipleAndRecord(
            game,
            game.players.filter(p => p !== game.currentPlayer && p.hand.length > 0 && game.cardHandler.canBeMadeToDiscardLoot(p, "effect")).map(p => ({ 
                player: p,
                min: 1,
                max: 1,
                options: p.hand.cards,
                reason: data.serializedCardAndBox,
                description: qq("pending.lootCardToDiscard"),
                canUseOnBoardSelection: true,
            })),
        );
        for(const choice of choices) {
            if(choice.selected.length === 0) continue;
            const player = game.entityHandler.getPlayerById(choice.playerId);
            game.cardHandler.discardFromHandAtIndex(player, player.hand.cards.indexOf(choice.selected[0]!), "effect");
        }
        return true;
    };
}

export function putMonstersFromDiscardIntoSlotsEffect(game: Game, maxMonsters: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        const monsters: MonsterCard[] = [];
        if (!data.issuer || !(data.issuer instanceof Player)) return false;
        for (let i = 0; i < maxMonsters; i++) {
            const monster = data.next;
            if (!monster || !(monster instanceof MonsterCard)) break;
            monsters.push(monster);
        }
        if (monsters.length === 0) return false;
        for (const monster of monsters) {
            if(game.encounters.coverableSlots.length === 0)
                return false;
            const card = game.encounters.obtainCardFromDiscard(monster.slug, monster.globalId);
            if(!card) return false;
            game.cardHandler.addTopPosition("monster", card);
            await game.encounters.selectValidIndexAndDraw(game, data.issuer, data);
        }
        return true;
    };
}

export function cancelAttackAndPutMonsterOnBottomEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if(data.issuer instanceof Player === false) return false;
        const monster = data.next as Monster;
        if(!(monster instanceof Monster))
            throw new GameError(`Target of cancelAttackAndPutMonsterOnBottomEffect should be a Monster`, toSerializedTranslation("error.behaviorError", { error: `Target of cancelAttackAndPutMonsterOnBottomEffect should be a Monster`}));
        // No longer attacked (the combat ended before this resolved, e.g. "cancel your attack, then …"): no attack to cancel.
        if(!monster.isEngagedInCombat)
            return false;
        game.entityHandler.endCombat();
        game.encounters.flushMonster(monster, "bottom");
        return true;
    };
}

export function lookXtreasuresGainY(game: Game, lookAt: number, gain: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        if(data.issuer instanceof Player === false) return false;
        const cards = game.cardHandler.getFirstCardsOfDeck("treasure", lookAt);
        const nbGain = Math.min(gain, cards.length); // the deck and its discard may hold fewer cards
        const toGain = await data.selectAndRecord(game, data.issuer, nbGain, nbGain, cards, qq("pending.treasuresToGain"), data.serializedCardAndBox, true, false);
        for (const card of toGain.selected) {
            if(!(card instanceof TreasureCard))
                throw new GameError(`Card to gain is not a TreasureCard`, toSerializedTranslation("error.behaviorError", { error: `Card to gain is not a TreasureCard`}));
            game.cardHandler.addInPlay(data.issuer, card);
        }
        shuffle<TreasureCard>(game.random, toGain.remaining);
        for (const card of toGain.remaining)
            game.cardHandler.addBottomPosition("treasure", card);
        return true;
    };
}

export function lookAtTopXRevealOneCopyEffect(game: Game, nbLook: number): AsyncEffectFunction {
    return async (data: EffectData) => {

        const cards = game.cardHandler.getFirstCardsOfDeck("treasure", nbLook);
        if(data.issuer instanceof Player === false) return false;
        const selection = await data.selectAndRecord(game, data.issuer, 1, 1, cards, qq("pending.chooseATreasureToReveal"), data.serializedCardAndBox, true, false);
        const selectedCard = selection.selected[0];
        if(!(selectedCard instanceof TreasureCard))
            return false;
        shuffle<TreasureCard>(game.random, cards);
        for(const card of cards)
            game.cardHandler.addBottomPosition("treasure", card);
        becomesCopyOfItemUntilEndOfTurnEffect(game)(new EffectData(data.it, data.issuerProvider, [selectedCard], data.visualEffectBox));
        return true;
    };
}

export function rechargeItemsEffect(game: Game, selectionOnResolve: boolean = false, youMayEffectHanging: boolean[] = [false], selector: TargetsSelector | null = null): AsyncEffectFunction {
    const allowZero = youMayEffectHanging[0];
    youMayEffectHanging[0] = false;
    if(selectionOnResolve && selector === null)
        throw new GameError("Selector must be provided for rechargeItemsEffect when selectionOnResolve is true.", toSerializedTranslation("error.behaviorError", { error: "Selector must be provided for rechargeItemsEffect when selectionOnResolve is true."}));
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        if (selectionOnResolve) {
            const options = selector?.selector(data.issuer, data.it)!;
            const selectionResult = await data.selectAndRecord(game, data.issuer, allowZero ? 0 : 1, 1, options, qq("pending.itemToRecharge"), data.serializedCardAndBox, true, true);
            if (selectionResult.selected.length > 0) {
                if(!(selectionResult.selected[0] instanceof ItemCard))
                    throw new GameError(`Card to recharge is not an ItemCard: ${selectionResult.selected[0].name}`, toSerializedTranslation("error.behaviorError", { error: `Card to recharge is not an ItemCard: ${selectionResult.selected[0].name}`}));
                game.cardHandler.recharge(selectionResult.selected[0], data.it);
            }
        }
        else {
            // The item chosen as the ability was put on the stack, or given by a trigger ("recharge it"). Only its own
            // target: the others belong to the rest of the ability (a "choose one-" option, "X, then recharge an item").
            const card = data.next;
            if (card === undefined) return false;
            if(!(card instanceof ItemCard))
                throw new GameError(`Card to recharge is not an ItemCard: ${card.name}`, toSerializedTranslation("error.behaviorError", { error: `Card to recharge is not an ItemCard: ${card.name}`}));
            game.cardHandler.recharge(card, data.it);
        }
        return true;
    };
}

export function putTopMonsterInAnotherSlotEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        return await game.encounters.selectValidIndexAndDraw(game, game.currentPlayer, data, false, [data.it as MonsterCard]) >= 0;
    }
}

export function discardAnotherMonsterSlotEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        const choices = game.encounters.visible.filter((card, index) => card !== data.it && game.encounters.canFlushIndex(index));
        if(choices.length === 0) return false;
        const selected = (await data.selectAndRecord(game, game.currentPlayer, 1, 1, choices, toSerializedTranslation("pending.slot"), data.serializedCardAndBox, true, true)).selected[0];
        const index = game.encounters.flushableIndexOf(selected as MonsterCard);
        if(index < 0) return false;
        game.encounters.discardSlot(index);
        return true;
    }
}

export function makePlayerGiveLootCardEffect(game: Game, type: "diceRoll" | "player"): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        let targetPlayer;
        if(type === "diceRoll")
        {   const dice = data.next as DiceRoll;
            if (dice instanceof DiceRoll === false)
            {
                throw new GameError("Target of makePlayerGiveLootCardEffect is not a dice roll.", toSerializedTranslation("error.behaviorError", { error: "Target of makePlayerGiveLootCardEffect is not a dice roll."}));
            }
            targetPlayer = dice.issuer;
        }
        else
        {
            targetPlayer = data.next as Player;
        }
        if(!(targetPlayer instanceof Player))
            throw new GameError("Target of makePlayerGiveLootCardEffect must be a Player.", toSerializedTranslation("error.behaviorError", { error: "Target of makePlayerGiveLootCardEffect must be a Player."}));
        if(targetPlayer === data.issuer) return true;
        if (targetPlayer.hand.length > 0) {
            const cardToGive = (await data.selectAndRecord(game, targetPlayer, 1, 1, targetPlayer.hand.cards, qq("pending.cardToGive"), data.serializedCardAndBox, true, false)).selected[0]!;
            return game.cardHandler.give(targetPlayer, data.issuer, cardToGive);
        }
        return false;
    };
}

export function rechargeEachItemsOfTargetEffect(game: Game, target: "next" | "issuer" | "current"): SyncEffectFunction {
    return (data: EffectData) => {
        const player = target === "next" ? data.next : target === "issuer" ? data.issuer : game.currentPlayer;
        if(!(player instanceof Player))
            throw new GameError("Target of rechargeEachItemsOfTargetEffect must be a Player.", toSerializedTranslation("error.behaviorError", { error: "Target of rechargeEachItemsOfTargetEffect must be a Player."}));
        game.cardHandler.rechargeMultiple(player, data.it);
        return true;
    };
}

export function makeAPlayerWithMostSoulsDestroyASoulEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        const target = data.next;
        if(!(target instanceof Player))
            throw new GameError("Target of makeAPlayerWithMostSoulsDestroyASoulEffect must be a Player.", toSerializedTranslation("error.behaviorError", { error: "Target of makeAPlayerWithMostSoulsDestroyASoulEffect must be a Player."}));
        if (game.playersWithMostSouls.includes(target) && target.totalSouls > 0) {
            const card = (await data.selectAndRecord(game, target, 1, 1, target.targetableSouls, qq("pending.soulToDestroy"), data.serializedCardAndBox, true, true)).selected[0]!;
            return game.cardHandler.destroyCardsOrSouls([card]);
        }
        return false;
    };
}

export function lootBasedOnSoulsComparedToPlayerWithMostSoulsEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if(data.issuer instanceof Player === false) return false;
        const maxSouls = Math.max(0, ...game.players.map(p => p.totalSouls));
        game.loot(data.issuer as Player, Math.max(0, maxSouls - (data.issuer as Player).totalSouls));
        return true;
    };
}

export function forceAttackMonsterEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const targetMonster = data.next;
        if(!(targetMonster instanceof Monster))
            throw new GameError("Target of forceAttackMonsterEffect must be a Monster.", toSerializedTranslation("error.behaviorError", { error: "Target of forceAttackMonsterEffect must be a Monster."}));
        game.entityHandler.playerMustAttack(game.currentPlayer, [targetMonster], data.it, true);
        return true;
    };
}

export function lookAtTopXDeck(deckName: string, game: Game, nbCards: number): AsyncEffectFunction {
    if(!isDeckType(deckName))
        throw new GameError(`Invalid deck type: ${deckName}`, toSerializedTranslation("error.invalidDeckType", { deckType: deckName }));
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const cards: Card[] = game.decks[deckName].cards.slice(0, nbCards);
        const selectionResult = await data.selectAndRecord(game, data.issuer, 0, 0, cards, qq("pending.lookAtTopCardOfDeck", {deck: game.decks[deckName].translatedType}), data.serializedCardAndBox, true, false);
        return true;
    };
}

export function lookXPutYTopRestBottomEffect(deckName: string, game: Game, nbCards: number, nbCardsToOrderTop: number): AsyncEffectFunction {
    if(!isDeckType(deckName))
        throw new GameError(`Invalid deck type: ${deckName}`, toSerializedTranslation("error.invalidDeckType", { deckType: deckName }));
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const cards = game.cardHandler.getFirstCardsOfDeck(deckName, nbCards);
        const toTop = Math.min(nbCardsToOrderTop, cards.length); // the deck and its discard may hold fewer cards
        const selectionResult = await data.selectAndRecord(game, data.issuer, toTop, toTop, cards, qq("pending.cardToPutOnTop"), data.serializedCardAndBox, true, false);
        for(const card of selectionResult.selected) {
            game.cardHandler.addTopPosition(deckName, card);
        }
        selectionResult.remaining.forEach((c) => {
            game.cardHandler.addBottomPosition(deckName, c);
        });
        return true;
    };
}

export function look1EachDeckEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const topCards: Card[] = [];
        for (const deckName of game.deckNames) {
            if(!isDeckType(deckName))
                throw new GameError(`Invalid deck type: ${deckName}`, toSerializedTranslation("error.invalidDeckType", { deckType: deckName }));
            const deck = game.decks[deckName];
            if (deck.length + deck.discard.length === 0) continue; // nothing to look at (e.g. each room is in play)
            topCards.push(deck.draw());
        }
        const selectResult = await data.selectAndRecord(game, data.issuer, 0, game.deckNames.length, topCards, qq("pending.cardsToPutOnBottom"), data.serializedCardAndBox, false, false);
        for (const card of topCards) {
            if(selectResult.selected.includes(card))
                game.cardHandler.addBottomPosition(card.type, card);
            else
                game.cardHandler.addTopPosition(card.type, card);
        }
        return true;
    };
}


export function removeCountersEffect(game: Game, amount: number): SyncEffectFunction {
    return (data: EffectData) => {
        if ((data.it as ItemCard).counters.value("normal") as number >= amount) {
            game.cardHandler.addToCounter(data.issuer, data.it, "normal", -amount);
            return true;
        }
        return false;
    };
}

// This becomes a soul and loses all abilities.
export function BecomesSoulEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        // "This" in an ability another card has (Golden Trinket copying Ultra Flesh Kid's) is that card.
        const item = holderOf(data);
        // Only an item becomes a soul this way (a monster in its slot has no controller to gain it): nothing happens.
        if(!(item instanceof ItemCard))
            return false;
        // Only an item in play can become a soul: e.g. a second activation (paid while it had 10 counters) resolving
        // after the first one made it a soul would add it to the souls again.
        const controller = item.heldBy("inplay");
        if (controller === undefined) return false;
        item.setEternal(false);
        game.cardHandler.removeInPlay(controller, item);
        item.soul = 1;
        game.cardHandler.addSoul(controller, item);
        return true;
    };
}

export function addToDiceRollEffect(game: Game, toAdd: number): SyncEffectFunction {
    return (data: EffectData) => {
        const chosenDiceRoll: DiceRoll = data.next as DiceRoll;
        chosenDiceRoll.add(toAdd);
        return true;
    };
}

export function chooseOneEffect(s: string, game: Game, selectionOnResolve: boolean=false): ParsedEffect {
    const lines = s.split("\n");
    if (lines.length < 3) {
        throw new GameError(`invalid 'choose one' effect format. s=${s}$ lines=${lines}$`, toSerializedTranslation("error.behaviorError", { error: `invalid 'choose one' effect format. s=${s}$ lines=${lines}$`}));
    }
    const effects: ParsedEffect[] = lines.slice(1).map(line => effectParser(line, game));
    
    return {
        
        effectFunction: async (given: EffectData): Promise<boolean> => {
            // On a monster (an item made one by Keke Is You keeps its abilities), "you" is the active player: who
            // chooses, and who the option is about.
            const data = given.issuer instanceof Player ? given : given.withIssuer(() => game.currentPlayer);
            const issuer = data.issuer as Player;
            const choices = effects.map((effect, i) => ({
                    description: lines[i + 1]!,
                    visualEffectBox: data.it.chooseOneOptionBox(lines[i + 1]!, lines.slice(1)),
                    card: data.it,
                    admissibleTargets: effect.targetSelectors,
                }))
            const description = selectionOnResolve ?
                (await data.selectAndRecord(game, issuer, 1, 1, choices, qq("pending.effectToResolve"), data.serializedCardAndBox, true, true)).selected[0]!.description :
                (data.next as string).toLowerCase();
            if(!description)
                throw new GameError("No description found for choose one effect.", toSerializedTranslation("error.behaviorError", { error: "No description found for choose one effect."}));
            data.visualEffectBox = data.it.chooseOneOptionBox(description, lines.slice(1));
            for(let i = 0; i < effects.length; i++) {
                if (description === lines[i+1]) {
                    // Chosen as it resolves (a triggered ability, an event): the option's own targets are chosen now too.
                    // Otherwise they were chosen with the option, as the ability was put on the stack.
                    return selectionOnResolve ? selectTargetsOnResolveEffect(game, effects[i]!)(data) : effects[i]!.effectFunction(data);
                }
            }
            console.log(lines);
            throw new GameError(`choose one effect description not found: ${description}`, toSerializedTranslation("error.behaviorError", { error: `choose one effect description not found: ${description}`}));
        },
        // Chosen as it resolves: nothing is chosen as it is put on the stack.
        targetSelectors: selectionOnResolve ? [] : [{
            description: toSerializedTranslation("selector.one"),
            selector: (issuer: Player, card: Card): any[] => {
                // Construct ChooseOneOptions array from parsed effects
                return effects.map((effect, i) => ({
                    description: lines[i + 1]!,
                    visualEffectBox: card.chooseOneOptionBox(lines[i + 1]!, lines.slice(1)),
                    card: card,
                    admissibleTargets: effect.targetSelectors,
                }));
            }, 
            min: 1, 
            max: 1, 
        }]
    };
}

export function addToStackEffect(game: Game, effect: EffectFunction, s: string): SyncEffectFunction {
    return (data: EffectData) => {
        passive.addPassiveEffectToStack(game, effect, data, s, data.visualEffectBox);
        return true;
    };
}

export function searchCurseInMonsterDeckEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        const issuer = data.issuer instanceof Player ? data.issuer : game.currentPlayer;
        const curseCards = game.decks.monster.cards.filter(card => card instanceof MonsterCard && (card as MonsterCard).isCurse);
        if (curseCards.length === 0) return false;
        const selectedCurseCard = (await data.selectAndRecord(game, issuer, 1, 1, curseCards, qq("pending.curseCardToPutInSlot"), data.serializedCardAndBox, true, true)).selected[0] as MonsterCard;
        if(selectedCurseCard === undefined) return false;
        if(game.encounters.coverableSlots.length === 0)
            return false;
        const curseCard = game.encounters.obtainCard(selectedCurseCard.slug, selectedCurseCard.globalId);
        game.cardHandler.addTopPosition("monster", curseCard!);
        await game.encounters.selectValidIndexAndDraw(game, issuer, data);
        return true;
    };
}

export function searchGuppyItemEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const guppyItems = game.decks["treasure"]!.cards.filter(card => card instanceof ItemCard && (card as ItemCard).isGuppy());
        if (guppyItems.length === 0) return false;
        const selectedGuppyItem = (await data.selectAndRecord(game, data.issuer, 1, 1, guppyItems, qq("pending.guppyItemToAdd"), data.serializedCardAndBox, true, true)).selected[0] as ItemCard;
        if(selectedGuppyItem === undefined) return false;
        game.shop.obtainCard(selectedGuppyItem.slug, selectedGuppyItem.globalId);
        game.cardHandler.addInPlay(data.issuer, selectedGuppyItem);
        return true;
    };
}

export function revealMonsterCardsAndMayPlayEventCards(game: Game, nbCards: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        if(!(data.issuer instanceof Player))
            throw new GameError("revealTopCardsOfMonsterDeckEffect can only be applied to Players.", toSerializedTranslation("error.behaviorError", { error: "revealTopCardsOfMonsterDeckEffect can only be applied to Players."}));
        const monsterCards = game.decks.monster.takeTopToLook(nbCards);
        data.recordSelection(monsterCards);
        const events = monsterCards.filter(c => c.isEvent);
        const revealPromises = game.cardHandler.reveal(monsterCards, data.serializedCardAndBox, game.players, qq("pending.topMonsterDeckRevealed", {value: nbCards}));

        const eventsToPlay = (await data.selectAndRecord(game, data.issuer, 0, 1, events, toSerializedTranslation("pending.cardsToPutInSlot"), data.serializedCardAndBox)).selected;
        for(const event of eventsToPlay)
        {
            game.decks.monster.addTopPosition(event);
            await game.encounters.selectValidIndexAndDraw(game, data.issuer, data, false);
        }
        const remaining = monsterCards.filter(c => !eventsToPlay.includes(c));
        shuffle<MonsterCard>(game.random, remaining);

        for (let i = 0; i < remaining.length; i++) {
            game.cardHandler.addBottomPosition("monster", remaining[i]!);
        }
        await Promise.all(revealPromises);
        return true;
    };
}

export function expandSlotsEffect(slotText: string, numberToExpand: number, game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const slot = slotText === "shop" ? game.shop : game.encounters;
        slot.expand(numberToExpand);
        return true;
    };
}

export function shuffleDeckEffect(game: Game, deckName: string): SyncEffectFunction {
    return (data: EffectData) => {
        if (!isDeckType(deckName)) {
            throw new GameError(`Invalid deck type: ${deckName}`, toSerializedTranslation("error.invalidDeckType", { deckType: deckName }));
        }
        game.decks[deckName]!.shuffle();
        return true;
    };
}

export function destroyCurseEffect(game: Game, selectionOnResolve: false): SyncEffectFunction
export function destroyCurseEffect(game: Game, selectionOnResolve: boolean): AsyncEffectFunction
export function destroyCurseEffect(game: Game, selectionOnResolve: boolean=false): EffectFunction {
    return async (data: EffectData) => {
        let toDestroy = data.next;
        if(selectionOnResolve) {
            toDestroy = (await data.selectAndRecord(game, data.issuer as Player, 1, 1, data.targets, qq("pending.curseToDestroy"), data.serializedCardAndBox, true, true)).selected[0];
        }
        if(!(toDestroy instanceof MonsterCard && toDestroy.isCurse))
            throw new GameError(`Card to destroy is not a curse: ${toDestroy.name}`, toSerializedTranslation("error.cardToDestroyNotCurse", { card: toDestroy.nameKey }));
        return game.cardHandler.destroyCurse([toDestroy]);
    };
}

export function rerollAShopItemEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        const player = game.currentPlayer;
        const selectedItem = (await data.selectAndRecord(game, player, 1, 1, game.shop.cardsOnTop, qq("pending.itemsToDiscardFromShop"), data.serializedCardAndBox, true, true)).selected[0] as ItemCard;
        if(!selectedItem)
            return false;
        const idx = game.shop.cardsOnTop.indexOf(selectedItem);
        if(idx === -1)
            return false;
        game.shop.discardTop(idx);
        return true;
    }
}


export function destroyOneEffect(game: Game, selector: TargetsSelector, type: "next"): SyncEffectFunction 
export function destroyOneEffect(game: Game, selector: TargetsSelector, type: "selectionOnResolve" | "next"): AsyncEffectFunction 
export function destroyOneEffect(game: Game, selector: TargetsSelector, type: "selectionOnResolve" | "next"): EffectFunction {
    return async (data: EffectData) => {
        // Chosen as it resolves: the targets chosen on activation are left to the effects that follow it.
        let toDestroy = (type === "selectionOnResolve" ? undefined : data.next) as Card;
        if(type === "selectionOnResolve") {
            if(data.issuer instanceof Player === false)
                throw new GameError("Effect issuer is not a player.", toSerializedTranslation("error.effectIssuerMustBePlayer"));
            toDestroy = (await data.selectAndRecord(game, data.issuer as Player, 1, 1, selector.selector(data.issuer, data.it), qq("pending.cardToDestroy"), data.serializedCardAndBox, true, true)).selected[0] as Card;
        }
        if(!selector.selector(data.issuer as Player, data.it).includes(toDestroy))
            return false;
        const res = game.cardHandler.destroyCardsOrSouls([toDestroy]);
        return res;
    };
}

export function destroyXItemsEffect(game: Game, x: number): SyncEffectFunction {
    return (data: EffectData) => {
        const toDestroy = [];
        for (let i = 0; i < x; i++) {
            toDestroy.push(data.next as Card);
        }
        // x different items the issuer controls (a cost, Contract From Below): the target check accepts the same item
        // twice, which paid "destroy 2 items" with one.
        const issuer = data.issuer;
        if (!(issuer instanceof Player) || new Set(toDestroy).size < x || toDestroy.some(c => !(c instanceof ItemCard) || !issuer.inPlay.includes(c)))
            return false;
        return game.cardHandler.destroyCardsOrSouls(toDestroy);
    };
}

export function changeRollDiceResultEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const chosenDiceRoll: DiceRoll = data.next as DiceRoll;
        // const selectionResult = await data.selectAndRecord(game, data.issuer, 1, [1, 2, 3, 4, 5, 6], false, "Select a value to change the roll to.");
        // const newValue = selectionResult.selected[0] as number;
        const newValue: number = data.next as number;
        chosenDiceRoll.value = newValue;
        return true;
    };
}

export function drawAndGainCoinsAsAPlayerEffect(issuer: Player, target: Player, source: Card, game: Game): boolean {

    const nbCardsToDraw = Math.max(0, target.hand.length - issuer.hand.length);
    const lootCards = game.loot(issuer, nbCardsToDraw);
    const nbCoinsToGain = Math.max(0, target.coins - issuer.coins);
    game.gainCoins(issuer, nbCoinsToGain, source);
    return true;
}

export function swapWithNonEternalItemEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const itemToSwap = data.next as ItemCard;
        game.cardHandler.swapItems(data.it as ItemCard, itemToSwap);
        return true;
    };
}

export function copyTapAbilityEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        const itemToCopy = data.next as ItemCard;
        if(itemToCopy.hasTapEffect() === false) // This handle the special case where placebo tries to copy diplopia, which first resolve into turning into a non-active item.
            return false;
        const activeEffect = itemToCopy.getActiveEffect();
        if (!activeEffect)
            throw new GameError(`Item ${itemToCopy.name} has no active effect to copy.`, toSerializedTranslation("error.behaviorError", { error: `Item ${itemToCopy.name} has no active effect to copy.`}));
        const player = data.issuer as Player;
        if(player === undefined)
            throw new GameError("Effect issuer is not a player.", toSerializedTranslation("error.effectIssuerMustBePlayer"));
        let newTargets: any[];
        try{
            newTargets = await TargetBuilder.buildTargetsOnResolve(game, player, itemToCopy, "tap");
        }catch(e) {
            return false;
        };
        // The copied ability is put on the stack, its targets chosen as it is (rules, Copying an Ability).
        // A loot card played for this ability: known before the ability runs, as it may make the card a copy of another
        // card (Placebo, a copy of Undefined, copying Diplopia's: then a copy of Curved Horn, a loot trinket).
        const playedLoot = data.it.type === "loot";
        const copy: EffectFunction = async (copyData: EffectData) => {
            try{
                return await activeEffect.effectFunction(copyData);
            }catch(e) {
                return false;
            } finally {
                if(playedLoot) {
                    data.it.cleanup();
                }else {
                    (data.it as LootCard).afterEffect = "addInPlay";
                }
            }
        };
        const newData: EffectData = new EffectData(data.it, () => data.issuer, newTargets, data.visualEffectBox);
        passive.addPassiveEffectToStack(game, copy, newData, `${data.it.name} copies ${itemToCopy.name}'s ↷ ability.`);
        return true;
    };
}

/** Returns a callback emitting "on:card:copy:changed" for a card that became a copy or got its original state back. */
function emitCopyChanged(game: Game, card: Card): () => void {
    return () => game.emit("on:card:copy:changed", { eventIssuer: game.getOwner(card), card }, false);
}

/**
 * A copy effect lasting for a time ("till end of turn", "till the start of your next turn", "indefinite"), kept in the
 * card's copy layers (tags.copyLayers), oldest first. Copy effects apply in the order they began (rules, continuous
 * effects): the card is a copy of the latest; when that one ends it is a copy of the one before again. A copy effect
 * that ends while a later one goes on unwinds every copy made after it (becomesCopyOf's restore), then the later ones
 * are made again, with their end points.
 */
interface CopyLayer {
    /** "indefinite" layers: only one at a time (a new indefinite copy ends the earlier one). */
    kind: "temporary" | "indefinite" | "gainsAbilities";
    /** The card whose ability made the copy, for "gainsAbilities" (one at a time per ability). */
    source: Card;
    /** Makes the copy (becomesCopyOf, subscribing, its end point): again when a layer below it ended. */
    apply: (again: boolean) => void;
    restore: () => boolean;
    isCopy: () => boolean;
}

function copyLayersOf(card: Card): CopyLayer[] {
    const layers = ((card.tags.copyLayers as CopyLayer[] | undefined) ?? []).filter(l => l.isCopy()); // others ended meanwhile (the card left play, ...)
    card.tags.copyLayers = layers;
    return layers;
}

/** Ends one copy layer; the later layers are made again on top of the one before it. */
function endCopyLayer(card: Card, layer: CopyLayer): void {
    const layers = copyLayersOf(card);
    const idx = layers.indexOf(layer);
    if (idx < 0) return; // ended already
    const later = layers.splice(idx);
    later.shift();
    layer.restore(); // also unwinds the later layers, made after it
    for (const l of later) l.apply(true);
}

/**
 * Makes the card a copy of another card, as a new copy layer.
 * @param setEndPoint subscribes the end of the copy, calling end(); returns the unsubscriber (a copy cleaner).
 */
function addCopyLayer(game: Game, card: Card, target: Card, kind: CopyLayer["kind"], source: Card,
    setEndPoint: (end: () => void) => (() => void)): void {
    const layer: CopyLayer = { kind, source, apply: () => {}, restore: () => false, isCopy: () => false };
    layer.apply = (again: boolean): void => {
        const owner = game.getOwner(card);
        const gains = kind === "gainsAbilities";
        const { restore, isCopy } = card.becomesCopyOf(target, (c) => {
            game.cardHandler.attachEffectsToCard(c, true);
        }, emitCopyChanged(game, card), !gains, gains);
        // Made again: it doesn't enter play, the counters it started with were given when it was first made.
        if (again) card.startingCountersGiven = true;
        layer.restore = restore;
        layer.isCopy = isCopy;
        if (owner) card.resubscribe(() => owner);
        // Part of the copy: kept when the item changes control; restore() removes it with the copy.
        card.pushCopyCleaner(setEndPoint(() => endCopyLayer(card, layer)));
        copyLayersOf(card).push(layer);
    };
    layer.apply(false);
}

export function becomesCopyOfItemIndefinitelyEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const itemToCopy = data.next as ItemCard;
        const thisItem = data.it as ItemCard;
        if (!game.getOwner(thisItem)) return false;
        // A new indefinite copy ends the earlier one; temporary copies made since then go on, on top of it.
        for (const layer of copyLayersOf(thisItem).filter(l => l.kind === "indefinite"))
            endCopyLayer(thisItem, layer);
        addCopyLayer(game, thisItem, itemToCopy, "indefinite", data.it, () => () => {});
        return true;
    };
}

export function becomesCopyOfItemUntilEndOfTurnEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const itemToCopy = data.next as ItemCard;
        const thisItem = data.it as ItemCard;
        if (!game.getOwner(thisItem)) return false;
        // Made on top of the copies it already is (e.g. Undefined as a copy of Placebo copying Diplopia's ability):
        // it is a copy of them again when this one ends.
        addCopyLayer(game, thisItem, itemToCopy, "temporary", data.it,
            (end) => game.emitter.on("till:turn:end", () => end()));
        return true;
    };
}

export function becomesCopyOfItemUntilStartOfYourNextTurnAndRechargeEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const itemToCopy = data.next as ItemCard;
        const thisItem = data.it as ItemCard;
        // "Your next turn": the turn of the player controlling it now.
        const owner = game.getOwner(thisItem);
        if (!owner) return false;
        game.cardHandler.recharge(thisItem, data.it);
        // The copy ends as the next turn starts, before its "at the start of your turn" abilities trigger (e.g. Undefined's own).
        addCopyLayer(game, thisItem, itemToCopy, "temporary", data.it,
            (end) => game.emitter.on("on:turn:start:before:recharge:step", (eventData: OnTurnEndData) => {
                if (eventData.eventIssuer === owner) end();
            }));
        return true;
    };
}

export function replaceCharacterWithOutsideCardEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        const targetCard = data.next as Card;
        if(data.issuer instanceof Player === false)
            return false;
            if(!(targetCard instanceof CharacterCard))
                throw new GameError(`Target of replaceCharacterWithOutsideCardEffect must be a Character card.`, toSerializedTranslation("error.behaviorError", { error: `Target of replaceCharacterWithOutsideCardEffect must be a Character card.`}));

        const player = data.issuer as Player;
        if(player === undefined)
            throw new GameError("Effect issuer is not a player.", toSerializedTranslation("error.effectIssuerMustBePlayer"));
        await game.cardHandler.replaceCharacter(data.issuer, targetCard);
        return true;
    };
}

export function cancelStackElementEffect(game: Game, selectors: TargetsSelector[] = [], selectionOnResolve: boolean= false): AsyncEffectFunction {
    return async (data: EffectData) => {
        const toRemove = !selectionOnResolve 
            ? data.next as StackElement 
            : (await data.selectAndRecord(game, data.issuer as Player, 1, 1, selectors[0]?.selector(data.issuer as Player, data.it)!, selectors[0]!.description, data.serializedCardAndBox, true, true)).selected[0] as StackElement;
            game.cancelStackElement(toRemove);
            if(toRemove instanceof LootCardEffect && !toRemove.card.isIn("discard", game.decks.loot)) // must handle the discard.
                game.cardHandler.discard(toRemove.card);
        return true;
    };
}
export function eachOtherPlayerDiscardsLootEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const issuer = data.issuer;
        const choices = [];
        for (const player of game.eachPlayerOrder(data.issuer)) {
            if (player !== issuer && player.hand.length > 0) {
                choices.push({
                player,
                min: 1,
                max: 1,
                options: player.hand.cards,
                reason: data.serializedCardAndBox,
                description: qq("pending.lootCardToDiscard"),
                canUseOnBoardSelection: true,
            });
            }
        }
        const playersChoices:{ playerId: string; selected: LootCard[]; remaining: LootCard[] }[] = await data.selectMultipleAndRecord(game, choices);
        let success = true;
        for (const playerChoice of playersChoices) {
            const player = game.entityHandler.getPlayerById(playerChoice.playerId);
            const index = player.hand.cards.indexOf(playerChoice.selected[0]!);
            // Every player discards, even after one couldn't.
            success = game.cardHandler.discardFromHandAtIndex(player, index, "effect") && success;
        }
        return success;
    }
}

export function modifyCoinGainedEffect(game: Game, modifier: (original:number) => number): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        // The ¢ the gain would have given, as the trigger passed it: read next, or after what was chosen meanwhile
        // ("…, choose a player.\nThey gain +1 [ATK] … Gain double the number of ¢ you would've gained.").
        const isAmount = (t: unknown): t is number[] => t instanceof Array && t.length === 1 && typeof t[0] === "number";
        const originalAmount = isAmount(data.peek()) ? data.peek() : data.targets.find(isAmount);
        if (!originalAmount || !(originalAmount instanceof Array) || originalAmount.length !== 1 || typeof originalAmount[0] !== "number") {
            throw new GameError(`Invalid original amount for ModifyCoinGainedEffect: ${originalAmount}`, toSerializedTranslation("error.behaviorError", { error: `Invalid original amount for ModifyCoinGainedEffect: ${originalAmount}`}));
        }
        originalAmount[0] = modifier(originalAmount[0]);
        game.gainCoins(data.issuer, originalAmount[0], data.it);
        return true;
    };
}

export function stealSoulEffect(game: Game, from: "next" | "anotherPlayer"): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        let souls: Card[] = [];
        if( from === "next"){
            const target = data.next;
            if(target instanceof Player === false)
                return false;
            souls = target.targetableSouls;
        }
        else if(from === "anotherPlayer")
        {
            souls = game.players.filter(p => p !== data.issuer).flatMap(p => p.targetableSouls);
        }
        if(souls.length === 0) return false;
        const soulToSteal = (await data.selectAndRecord(game, data.issuer, 1, 1, souls, qq("pending.soulToSteal"), data.serializedCardAndBox, true, true)).selected[0]!;
        const target = game.getOwner(soulToSteal, "soul");
        game.cardHandler.stealSoul(data.issuer, target!, soulToSteal);
        return true;
    };
}

export function stealCoinsEffect(game: Game, amount: number): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const target = data.next as Player;
        game.stealCoins(data.issuer, target!, amount, data.it);
        return true;
    };
}

export function lookAtTopXPut1InSlotEffect(game: Game, x: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        if(game.entitiesInCombat.length > 0)
            return false;
        if (data.issuer instanceof Player === false) return false;
        const deck = data.next;
        if(!deck || !isDeckType(deck._type))
            throw new GameError(`Target of lookAtTopXPut1InSlotEffect should be a deck type, got ${deck}`, toSerializedTranslation("error.behaviorError", { error: `Target of lookAtTopXPut1InSlotEffect should be a deck type, got ${deck}`}));
        const topCards = game.decks[deck._type as keyof DecksCollection].cards.slice(0, x);
        
        if (topCards.length === 0) return false;
        // "You may put one of those in a slot": choosing none puts them all back.
        const selectedCard: Card | undefined = (await data.selectAndRecord<Card>(game, data.issuer, 0, 1, topCards, qq("pending.cardToPutInSlot"), data.serializedCardAndBox, true, true)).selected[0];
        if(!selectedCard)
            return false;
        const slot = deck._type === "monster" ?
            (await data.selectAndRecord(game, data.issuer, 1, 1, game.encounters.coverableSlots, qq("pending.slotToPlaceCardIn"), data.serializedCardAndBox, true)).selected[0]!
            : (await data.selectAndRecord(game, data.issuer, 1, 1, game.rooms?.activeRooms!, qq("pending.slotToPlaceCardIn"), data.serializedCardAndBox, true)).selected[0]!;
        if (!slot) return false;
        if(deck._type === "monster") {
            game.encounters.obtainCard(selectedCard.slug, selectedCard.globalId);
            game.cardHandler.addTopPosition("monster", selectedCard);
            game.encounters.draw(game.encounters.flushableIndexOf(slot as MonsterCard));
        }
        else {
            game.rooms?.obtainCard(selectedCard.slug, selectedCard.globalId);
            game.cardHandler.addTopPosition("room", selectedCard);
            game.rooms?.draw(game.rooms.activeRooms.indexOf(slot as RoomCard));
        }
        return true;
    };
}
export function makePlayersLootXEffect(game: Game, x: number, selectionOnResolve: boolean): AsyncEffectFunction {
    return async (data: EffectData) => {
        let players: Player[] = [];
        if(selectionOnResolve) {
            players = (await data.selectAndRecord(game, data.issuer as Player, 0, game.players.length, game.players, qq("pending.anyPlayers"), data.serializedCardAndBox, true, true)).selected as Player[];
        } else {
            players = data.takeUpTo(game.players.length, (t): t is Player => t instanceof Player);
        }
        for(const player of players) {
            game.loot(player, x);
        }
        return true;
    };
}

export function getCardFromLootDiscardEffect(cardTxt: string | "top", game: Game, exactMatch: boolean): AsyncEffectFunction {
    return async (data: EffectData) => {
        // A monster has no hand ("Each time this would take damage, prevent it then put the top card of the loot discard
        // into your hand." on a monster): nothing is taken.
        if (data.issuer instanceof Player === false) return false;
        const possibilities = game.decks.loot.discard.filter(card => exactMatch ? card.name.toLowerCase().replaceAll("!", "") === cardTxt : card.name.toLowerCase().includes(cardTxt));
        if(possibilities.length === 0 && cardTxt !== "top") return false;
        const card = cardTxt === "top" ? game.decks.loot.discard[0] :
            (await data.selectAndRecord(game, data.issuer as Player, 1, 1, possibilities, qq("pending.cardToGet"), data.serializedCardAndBox, true, true)).selected[0]!;
        if (!card) return false;
        const success = game.decks.loot.getFromDiscard(card);
        if (!success) return false;
        game.cardHandler.addCardToHand(data.issuer as Player, card);
        return true;
    };
}

export function lookAtTopXPut1InYourHandRestInAnotherPlayerHandEffect(game: Game, x: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const topCards = game.cardHandler.getFirstCardsOfDeck("loot", x);
        if (topCards.length === 0) return false;
        const selectedCard = (await data.selectAndRecord(game, data.issuer, 1, 1, topCards, qq("pending.cardToPutInHand"), data.serializedCardAndBox, true, false)).selected[0]!;
        if(!(selectedCard instanceof LootCard))
            throw new GameError("Selected card is not an instance of LootCard.", toSerializedTranslation("error.behaviorError", { error: "Selected card is not an instance of LootCard."}));
        const otherCards = topCards.filter(c => c !== selectedCard);
        const otherPlayer = (await data.selectAndRecord(game, data.issuer, 1, 1, game.players.filter(p => p !== data.issuer), qq("pending.playerToGiveLootCardTo"), data.serializedCardAndBox, true, true)).selected[0]!;
        if(!(otherPlayer instanceof Player))
            throw new GameError("Selected player is not an instance of Player.", toSerializedTranslation("error.behaviorError", { error: "Selected player is not an instance of Player."}));
        game.cardHandler.addCardToHand(data.issuer as Player, selectedCard);
        for (const card of otherCards) {
            game.cardHandler.addCardToHand(otherPlayer, card);
        }
        return true;
    };
}

export function stealNonEternalItemEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const itemToSteal = data.next;
        if(itemToSteal.eternal)
            return false;
        return game.cardHandler.stealItemAnywhere(data.issuer, itemToSteal);
    };
}

export function stealNonEternalItemFromTargetEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const target = data.next as Player;
        if(!(target instanceof Player))
            throw new GameError("Target of stealNonEternalItemFromTargetEffect must be a Player.", toSerializedTranslation("error.behaviorError", { error: "Target of stealNonEternalItemFromTargetEffect must be a Player."}));
        const itemToSteal = (await data.selectAndRecord(game, data.issuer, 1, 1, target.inPlay.filter(card => !card.eternal), qq("pending.itemToSteal"), data.serializedCardAndBox, true, true)).selected[0]!;
        if(itemToSteal === undefined ||itemToSteal.eternal)
            return false;
        return game.cardHandler.stealItemAnywhere(data.issuer, itemToSteal);
    };
}

export function stealAllShopItemsEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const toSteal = game.shop.cardsOnTop.filter(card => card !== undefined && !card.eternal);
        for (const item of toSteal) {
            if(!(item instanceof ItemCard))
                continue;
            game.cardHandler.stealItemAnywhere(data.issuer, item);
        }
        return true;
    };
}

/** Reward "steal a shop item": the issuer chooses a shop item and steals it, `amount` times. */
export function stealShopItemRewardEffect(game: Game, amount: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        for (let i = 0; i < amount; i++) {
            const options = game.shop.itemsInShop.filter(card => card !== undefined) as TreasureCard[];
            if (options.length === 0) break;
            const item = (await data.selectAndRecord(game, data.issuer, 1, 1, options, qq("pending.itemToSteal"), data.serializedCardAndBox, true, true)).selected[0];
            if (item instanceof ItemCard)
                game.cardHandler.stealItemAnywhere(data.issuer, item);
        }
        return true;
    };
}

export function stealNonEternalItemFromAnywhereEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const itemToSteal = data.next;
        if(itemToSteal.eternal)
            return false;
        return game.cardHandler.stealItemAnywhere(data.issuer, itemToSteal);
    };
}

export function subtractUpToXFromRollEffect(game: Game, exactlyX: number | undefined = undefined): SyncEffectFunction {
    return (data: EffectData) => {
        const chosenDiceRoll: DiceRoll = data.next as DiceRoll;
        const subtractValue = exactlyX !== undefined ? exactlyX : data.next as number;
        if(typeof subtractValue !== "number") {
            throw new GameError(`Invalid value for SubtractUpToXFromRollEffect: ${subtractValue}`, toSerializedTranslation("error.behaviorError", { error: `Invalid value for SubtractUpToXFromRollEffect: ${subtractValue}`}));
        }
        chosenDiceRoll.subtract(subtractValue);
        return true;
    };
}

export function gainCoinsBasedOnMonsterSlotsAndLootInHandEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const player = data.issuer;
        const coinsToGain = game.encounters.slots.length + player.hand.length;
        game.gainCoins(player, coinsToGain, data.it);
        return true;
    };
}

export function lootBasedOnTargetPlayersLootCardsEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const targetPlayer = data.next as Player;
        if(!(targetPlayer instanceof Player)) 
            throw new GameError("Target of lootBasedOnTargetPlayersLootCardsEffect must be a Player.", toSerializedTranslation("error.behaviorError", { error: "Target of lootBasedOnTargetPlayersLootCardsEffect must be a Player."}));
        const lootCardsToDraw = targetPlayer.hand.cards.filter(card => card instanceof LootCard).length;
        const lootedCards = game.loot(data.issuer, lootCardsToDraw);
        return true;
    };
}

export function addUpToXToRollEffect(game: Game, rollType: "attack" | "non-attack" | "any"): SyncEffectFunction {
    return (data: EffectData) => {
        const chosenDiceRoll: DiceRoll = data.next as DiceRoll;
        if(chosenDiceRoll.attackRoll && rollType === "non-attack" || 
          !chosenDiceRoll.attackRoll && rollType === "attack") {
            return false;
        }
        const addValue = data.next as number;
        if(typeof addValue !== "number") {
            throw new GameError(`Invalid value for AddUpTo2ToRollEffect: ${addValue}`, toSerializedTranslation("error.behaviorError", { error: `Invalid value for AddUpTo2ToRollEffect: ${addValue}`}));
        }
        chosenDiceRoll.add(addValue);
        return true;
    };
}

export function addXToRollEffect(x: number): SyncEffectFunction {
    return (data: EffectData) => {
        const chosenDiceRoll: DiceRoll = data.next as DiceRoll;
        chosenDiceRoll.add(x);
        return true;
    };
}

export function shopItemAuctionEffect(game: Game, minPrice: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        const shopItem = data.next as ItemCard;
        if(!(shopItem instanceof ItemCard) || game.shop.cardsOnTop.includes(shopItem) === false)
            return false;
        if(data.issuer instanceof Player === false) return false;
        // "starting at 1 or more ¢": the first bid can be the minimum itself (bids top the high bid by 1, 3 or 5).
        let highestBid = minPrice - 1;
        let highestBidder: Player | null = null;
        let countSinceLastBid = 0;
        while(countSinceLastBid !== game.players.length - 1) {
            // "In turn order, other players may top the high bid."
            for (const player of game.eachPlayerOrder(data.issuer)) {
                if (player === data.issuer || countSinceLastBid === game.players.length - 1) continue;
                const possibleBids = [0];
                for(const val of [highestBid + 1, highestBid + 3, highestBid + 5])
                    if(val <= player.coins) 
                        possibleBids.push(val);
                const bid = await data.selectAndRecord(game, player, 0, 1, possibleBids, qq("pending.currentHighestBid", { highestBid }), data.serializedCardAndBox, true, true);
                const bidValue = bid.selected[0] as number;
                if (bidValue === 0)
                    countSinceLastBid++;
                else if (bidValue > highestBid) {
                    highestBid = bidValue;
                    highestBidder = player;
                    countSinceLastBid = 0;
                }
            }
        }
        if (highestBidder) {
            await game.giveCoins(highestBidder, data.issuer, highestBid, data.it);
            game.shop.removeCard(shopItem);
            game.cardHandler.addInPlay(highestBidder, shopItem);
        }
        return true;
    };
}

export function lootAndGainAsPlayerEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        return drawAndGainCoinsAsAPlayerEffect(data.issuer, data.next as Player, data.it , game);
    };
}

export function dealDamageToRandomPlayerEffect(game: Game, damage: number, type: "any" | "non-active", issuerType: "current" | "issuer" = "issuer"): SyncEffectFunction {
    return (data: EffectData) => {
        const issuer = issuerType === "current" ? game.currentPlayer : data.issuer;
        const validPlayers = type === "non-active" ? game.players.filter(player => player !== game.currentPlayer) : game.players;
        if (validPlayers.length === 0) return false;
        const targetPlayer = validPlayers[Math.floor(game.random() * validPlayers.length)]!;
        game.entityHandler.dealDamage(issuer, targetPlayer, data.cardAndBox, damage);
        return true;
    };
}

export function discardLootAndLoseCoinsBasedOnSoulsEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const player = data.issuer;
        const nbSouls = player.totalSouls;
        const lootToDiscard = Math.min(nbSouls, player.hand.length);
        const selectedLootCards = (await data.selectAndRecord(game, player, lootToDiscard, lootToDiscard, player.hand.cards, 
            (lootToDiscard > 1 ?
            qq("pending.manyLootToDiscard", { lootToDiscard: lootToDiscard })
            : qq("pending.oneLootToDiscard")), data.serializedCardAndBox, true, true)).selected;
        for (const card of selectedLootCards) {
            if(!(card instanceof LootCard))
                throw new GameError("Selected card is not an instance of LootCard.", toSerializedTranslation("error.behaviorError", { error: "Selected card is not an instance of LootCard."}));
            const index = player.hand.cards.indexOf(card);
            game.cardHandler.discardFromHandAtIndex(player, index, "effect");
        }
        game.loseCoins(player, nbSouls, true, "effect");
        return true;
    };
}

export function flushMonsterSlotsEffect(game: Game, where: "bottom" | "discard" | "discardAndDraw", exceptSelf: boolean = false): SyncEffectFunction {
    return (data: EffectData) => {
        switch(where) {
            case "bottom":
                game.encounters.flushToBottomWithException(exceptSelf ? [data.it as MonsterCard] : []);
                break;
            case "discard":
                game.encounters.flushWithException(exceptSelf ? [data.it as MonsterCard] : []);
                break;
            case "discardAndDraw":
                game.encounters.flushAndDraw();
                break;
        }
        return true;
    };
}

export function ifOnlyActivePlayerAliveTheyWinEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const alivePlayers = game.players.filter(player => player.isDead === false);
        if(alivePlayers.length === 1 && alivePlayers[0] === game.currentPlayer) {
            game.win(game.currentPlayer);
        }
        return true;
    };
}

export function flipAndAddAttackEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        const owner = game.getOwner(data.it);
        if(owner === null)
            return false;
        if(data.it.entity instanceof Animated && !data.it.entity?.isDead)
            await game.entityHandler.entityRewards(data.it.entity, game.currentPlayer);
        game.cardHandler.flip(owner, data.it);
        game.entityHandler.addAttackThisTurn(game.currentPlayer, 1, data.it);
        return true;
    };
}

export function flipEternalItemYouControlEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        // Read like any target: what follows reads on ("…, then subtract 3 from a roll"); "recharge it" reads it again.
        // Only an eternal item is its target: anything else belongs to what follows.
        const item = data.peek();
        if(!(item instanceof ItemCard) || !item.eternal)
            return false;
        data.next;
        if(data.issuer instanceof Player === false)
            return false;
        if(!item.owner || item.owner !== data.issuer)
            return false;
        game.cardHandler.flip(data.issuer, item);
        return true;
    };
}

export function removeCountersAndAddToNextAttackRollEffect(game: Game, perCounter: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        const nbCounters = data.next as number;
        if(typeof nbCounters !== "number" || nbCounters <= 0 || data.it.counters.value("normal") < nbCounters)
            return false;
        game.cardHandler.addToCounter(data.issuer, data.it, "normal", -nbCounters);
        passive.addAttackToYourNextAttackRollEffect(game, perCounter * nbCounters)(data);
        return true;
    };
}

export function removeCountersAndAddToRollEffect(game: Game, perCounter: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        const nbCounters = data.next as number;
        if(typeof nbCounters !== "number" || nbCounters <= 0 || data.it.counters.value("normal") < nbCounters)
            return false;
        const dice = data.next as DiceRoll;
        if(!(dice instanceof DiceRoll))
            throw new GameError("Next data is not a DiceRoll instance.", toSerializedTranslation("error.behaviorError", { error: "Next data is not a DiceRoll instance."}));
        game.cardHandler.addToCounter(data.issuer, data.it, "normal", -nbCounters);
        dice.add(nbCounters * perCounter);
        return true;
    };
}

export function lookAtHands(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        await data.selectAndRecord(game, data.issuer, 0, 0, game.cardHandler.allHands(), qq("pending.youCanSeeEachPlayersHands"), data.serializedCardAndBox, false, false);
        return true;
    };
}

export function dealXDamageDividedAsYouChooseEffect(game: Game, damage: number): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const player = data.issuer;
        const firstTarget = data.next as Entity;
        const secondTarget = data.next as Entity;
        if(!firstTarget)
            return false;
        if(!secondTarget)
            game.entityHandler.dealDamage(player, firstTarget, data.cardAndBox, damage);
        else
        {
            game.entityHandler.dealDamage(player, firstTarget, data.cardAndBox, Math.ceil(damage/2));
            game.entityHandler.dealDamage(player, secondTarget, data.cardAndBox, Math.floor(damage/2));
        }
        return true;
    };
}

// player divides damageToDistribute as they choose among the targets returned by candidates.
async function dealDamageDividedAsTheyChoose(game: Game, data: EffectData, player: Player, damageToDistribute: number, candidates: () => Entity[]): Promise<boolean> {
    while(damageToDistribute > 0) {
        const target = (await data.selectAndRecord(game, player, 1, 1, candidates(), qq("pending.targetToDealDamageTo", { value: damageToDistribute }), data.serializedCardAndBox, true, true)).selected[0] as Entity;
        if(!target)
            return false;
        const damage = (await data.selectAndRecord(game, player, 1, 1, Array.from({length: damageToDistribute}, (_, i) => i + 1), qq("selector.number"), data.serializedCardAndBox, true, true)).selected[0] as number;
        if(!damage)
            return false;
        game.entityHandler.dealDamage(player, target, data.cardAndBox, damage);
        damageToDistribute -= damage;
    }
    return true;
}

export function dealDamageDividedAsTheyChooseForEachCounterEffect(game: Game, counterType: CounterType): AsyncEffectFunction {
    return async (data: EffectData) => {
        const damageToDistribute = data.it.counters.value(counterType);
        if(damageToDistribute <= 0)
            return false;
        return dealDamageDividedAsTheyChoose(game, data, game.currentPlayer, damageToDistribute, () => game.players.filter(p => p.isDead === false));
    }
}

// x is recorded in the targets by the payment (e.g. "discard your hand").
export function dealPaidXDamageDividedAsYouChooseEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        // X is the number a "discard your hand" cost left; paid otherwise, no loot card was discarded to play this: 0,
        // and the next target is what follows ("… and deal 2 damage to a monster").
        const damageToDistribute = typeof data.peek() === "number" ? data.next as number : 0;
        if(!damageToDistribute || damageToDistribute <= 0)
            return true;
        return dealDamageDividedAsTheyChoose(game, data, data.issuer, damageToDistribute, () => game.playersAndMonsters.filter(e => !(e instanceof Player) || e.isDead === false));
    }
}

export function lookAtAPlayerHand(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const target = data.next as Player;
        await data.selectAndRecord(game, data.issuer, 0, 0, [{
            player: target,
            hand: target.hand
        }], qq("pending.lookAtPlayerHand", { name: target.id }), data.serializedCardAndBox, false, false);
        return true;
    };
}
export function swapNonEternalItemsEffect(game: Game, youMayEffectHanging: boolean[] = [false]): AsyncEffectFunction {
    const allowZero = youMayEffectHanging[0];
    youMayEffectHanging[0] = false;
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        let otherPlayer = data.next;
        if(otherPlayer instanceof DiceRoll)
            otherPlayer = otherPlayer.issuer;
        if(!(otherPlayer instanceof Player))
            throw new GameError("Invalid target player for swapNonEternalItemsEffect", toSerializedTranslation("error.behaviorError", { error: "Invalid target player for swapNonEternalItemsEffect"}));
        if(otherPlayer === data.issuer) return true;
        const itemToSwapFromIssuer = (await data.selectAndRecord(game, data.issuer, allowZero ? 0 : 1, 1, data.issuer.inPlay.filter((card) => card instanceof ItemCard && card.eternal === false), qq("pending.itemToSwapFromYourInPlay"), data.serializedCardAndBox, true, true)).selected[0] as ItemCard;
        if(itemToSwapFromIssuer === undefined) return true;
        const itemToSwapFromOtherPlayer = (await data.selectAndRecord(game, data.issuer, 1, 1, otherPlayer.inPlay.filter((card) => card instanceof ItemCard && card.eternal === false), qq("pending.itemToSwapFromOtherPlayerInPlay"), data.serializedCardAndBox, true, true)).selected[0] as ItemCard;
        if(itemToSwapFromIssuer === undefined) return true;
        if(itemToSwapFromOtherPlayer === undefined) return true;
        return game.cardHandler.swapItems(itemToSwapFromIssuer, itemToSwapFromOtherPlayer);
    }
}
export function flushOneMonsterSlotEffect(game: Game, min: number, selectionOnResolve: boolean = true, where: "discard" | "bottom" = "discard"): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        if(game.encounters.monstersNotBeingAttacked.length === 0) return false;
        const monsterToFlush = 
            selectionOnResolve ? (await data.selectAndRecord(game, data.issuer, min, 1, game.encounters.monstersNotBeingAttacked, qq("pending.monsterToFlush"), data.serializedCardAndBox, true, true)).selected[0] as Monster:
            data.next as Monster;
        if(monsterToFlush === undefined) return false;
        return game.encounters.flushMonster(monsterToFlush, where);
    };
}

export function discardMonsterOrShopItem(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        const card = data.next;
        if(card instanceof TreasureCard){
            const success = game.shop.removeCard(card)
            if(success)
                game.decks.treasure.addDiscardTop(card);
            return success;
        }else if(card instanceof MonsterCard && card.entity instanceof Monster && !card.entity.isEngagedInCombat){
            return game.encounters.flushMonster(card.entity, "discard");

        }else{
            return false
        }
    };
}

export function giveAdditionalAttackThisTurnEffect(game: Game, amount: number): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const player = data.issuer;
        player.attackThisTurn += amount;
        return true;
    };
}

export function flipThisItemEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const item = data.it as ItemCard;
        game.cardHandler.flip(data.issuer, item);
        return true;
    };
}

export function addCountersAndGainTreasureEffect(countersThreshold: number, toRemove:number, treasureToGain: number, game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        // The damage a "each time you take damage" trigger carries: without one (after a cost, e.g. a card discarded), no
        // amount to count.
        const dmg = data.peek();
        if (typeof dmg !== "number" || !Number.isInteger(dmg) || dmg < 0) return false;
        game.cardHandler.addToCounter(data.issuer, data.it, "normal", dmg);
        if (data.it.counters.value("normal") >= countersThreshold) {
            game.cardHandler.addToCounter(data.issuer, data.it, "normal", -toRemove);
            game.gainTreasure(data.issuer, treasureToGain);
        }
        return true;
    };
}

export function becomeSoulIfAboveXCountersEffect(countersThreshold: number, game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        // "This" in an ability another card has (Golden Trinket copying Ultra Flesh Kid's) is that card.
        const item = holderOf(data);
        if (item.counters.value("normal") >= countersThreshold) {
            const owner = game.getOwner(item);
            if(owner instanceof Player === false)
                return false;
            // Only an item in play becomes a soul (BecomesSoulEffect): a character would leave its player without one.
            if(!(owner.inPlay as readonly Card[]).includes(item))
                return false;
            enterPlayBecomeSoulEffect(game)(new EffectData(item, () => owner, [], data.visualEffectBox));
        }
        return true;
    };
}

export function putTopMonsterInValidSlotEffect(game: Game, youMay: boolean): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        if(game.encounters.coverableSlots.length === 0)
            return false;
        await game.encounters.selectValidIndexAndDraw(game, data.issuer, data, youMay);
        return true;
    };
}
// if you have 0¢, gain 6¢.
export function gainXCoinsIfYEffect(coinsToHave: number, coinsToGain: number, game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        if (data.issuer.coins === coinsToHave) {
            game.gainCoins(data.issuer, coinsToGain, data.it);
        }
        return true;
    };
}

export function lootXIfYEffect(cardsToHave: number, atLeast: boolean, cardsToLoot: number, game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        if (atLeast ? data.issuer.hand.length >= cardsToHave : data.issuer.hand.length === cardsToHave) {
            game.loot(data.issuer, cardsToLoot);
        }
        return true;
    };
}

export function discardAnyNumberOfLootCardsEffect(game: Game, youMayEffectHanging: boolean[] = [false]): AsyncEffectFunction {
    const allowZero = youMayEffectHanging[0];
    youMayEffectHanging[0] = false;
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const player = data.issuer;
        const maxToDiscard = player.hand.length;
        const selectionResult = await data.selectAndRecord(game, player, 0, maxToDiscard, player.hand.cards, qq("pending.lootCardsToDiscard"), data.serializedCardAndBox, true, true);
        const nbDiscarded = selectionResult.selected.length;
        let success = true;
        for (const card of selectionResult.selected) {
            const index = player.hand.cards.indexOf(card);
            success = success && game.cardHandler.discardFromHandAtIndex(player, index, "effect");
        }
        data.addTarget(nbDiscarded);
        return success;
    };
}

export function forcePlayerRerollDiceEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const diceRoll = data.next;
        if(!(diceRoll instanceof DiceRoll))
            throw new GameError("Expected a DiceRoll instance.", toSerializedTranslation("error.expectedDiceRollInstance"));
        diceRoll.roll();
        return true;
    };
}

export function lootEqualToCardsDiscardedEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const nbToLoot = data.next as number;
        game.loot(data.issuer, nbToLoot);
        data.targets = []; // reset targets for displaying purposes.
        return true;
    };
}

export function discardTopOfDeckEffect(game: Game, youMayEffectHanging: boolean[] = [false]): AsyncEffectFunction {
    const youMay: boolean = youMayEffectHanging[0]!;
    youMayEffectHanging[0] = false;
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        // The deck chosen as it was played (its target) is read, or the next effect would read it ("…, then choose a player").
        const chosen = data.peek();
        const selection = chosen instanceof Deck ? [data.next as Deck<Card>] :
            (await data.selectAndRecord(game, data.issuer, youMay ? 0 : 1, 1, deckSelector(undefined, game)(data.issuer), qq("pending.deckToDiscardTopCardOf"), data.serializedCardAndBox, true, true)).selected;
        if(selection.length === 0) return true;
        const deck = selection[0];
        if(deck === undefined || !isDeckType(deck._type))
            throw new GameError(`Invalid deck type: ${deck._type}`, toSerializedTranslation("error.invalidDeckType", { deckType: deck._type }));
        const topCard = deck.draw();
        game.cardHandler.discard(topCard);
        return true;
    };
}

export function lookAtPlayerHandAndTopOfDeckEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const targetPlayer = data.next as Player;
        const deck = data.next;
        if(!(targetPlayer instanceof Player) || !!isDeckType(deck))
            throw new GameError("Invalid target for lookAtPlayerHandAndTopOfDeckEffect.", toSerializedTranslation("error.behaviorError", { error: "Invalid target for lookAtPlayerHandAndTopOfDeckEffect."}));
        await data.selectAndRecord(game, data.issuer, 0, 0, targetPlayer.hand.cards, qq("pending.lookAtPlayerHand", {name: targetPlayer.id}), data.serializedCardAndBox, false, false);
        await data.selectAndRecord(game, data.issuer, 0, 0, [deck.cards[0]], qq("pending.lookAtTopCardOfDeck", {deck: deck.translatedType}), data.serializedCardAndBox, false, false);
        return true;
    };
}

// Look at the top card of a deck. You may put it back.
export function LookAndPutBottomEffect(
    deckName: string,
    game: Game
): AsyncEffectFunction {
    return async (data:EffectData) => {
        if(!isDeckType(deckName))
            throw new GameError(`Invalid deck type: ${deckName}`, toSerializedTranslation("error.invalidDeckType", { deckType: deckName }));
        if (data.issuer instanceof Player === false) return false;
        const deck = game.decks[deckName];
        if (!deck) {
            throw new GameError(`Deck ${deckName} does not exist.`, toSerializedTranslation("error.behaviorError", { error: `Deck ${deckName} does not exist.`}));
        }
        // No card to look at: the deck and its discard are empty.
        if (deck.length + deck.discard.length === 0) return false;
        const topCard = deck.draw();
        const res = await data.selectAndRecord(game, data.issuer, 0, 1, [topCard], qq("pending.lookAtTopCardOfNamedDeck", {deck: game.decks[deckName].translatedType}), data.serializedCardAndBox, false, false);
        if (res.selected.length > 0) {
            game.cardHandler.addBottomPosition(deckName, topCard);
        } else {
            game.cardHandler.addTopPosition(deckName, topCard);
        }
        return true;
    };
}
// choose a player at random. That player destroys an item they control.
export function destroyOrGiveItemOfRandomPlayerEffect(game: Game, type: "destroy" | "give"): AsyncEffectFunction {

    return async (data: EffectData) => {
        const players = game.players;
        const randomIndex = Math.floor(game.random() * players.length);
        const targetPlayer = players[randomIndex]!;
        if(targetPlayer.inPlay.filter((card) => card instanceof ItemCard && card.eternal === false).length === 0) return false;
        const item = (await data.selectAndRecord(game, targetPlayer, 1, 1, targetPlayer.inPlay.filter((card) => card instanceof ItemCard && card.eternal === false), 
        type === "destroy" ? qq("pending.itemToDestroy") : qq("pending.itemToGive")
        , data.serializedCardAndBox, true, true)).selected[0]!;
        if (type === "destroy") {
            return game.cardHandler.destroyCardsOrSouls([item]);
        } else {
            if(data.issuer instanceof Player === false) return false;
            return game.cardHandler.give(targetPlayer, data.issuer, item);
        }
    };
}

export function deactivateAllYourItemsAndCharaEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const player = data.issuer;
        for (const card of player.inPlay) {
            game.cardHandler.deactivateItem(card);
        }
        game.cardHandler.deactivateItem(player.character);
        return true;
    };
}

export function discardAnyNumberOfShopItemsEffect(game: Game, min: number, max: number | "any", selection: "onResolve" | "next"): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const shop = game.shop;
        const shopLength = shop.itemsInShop.filter((slot) => slot !== undefined).length;
        const maxToDiscard = (max === "any") ? shopLength : Math.min(max, shopLength);
        let selectionResult: ItemCard[] = [];
        switch(selection) {
            case "onResolve":
                selectionResult = (await data.selectAndRecord(game, data.issuer, min, maxToDiscard, shop.itemsInShop.filter((slot) => slot !== undefined) as ItemCard[], qq("pending.itemsToDiscardFromShop"), data.serializedCardAndBox, true, true)).selected;
                break;
            case "next":
                if(min !== max)
                    throw new GameError("Not handled case where min and max are different for 'next' selection in discardAnyNumberOfShopItemsEffect.", toSerializedTranslation("error.behaviorError", { error: "Not handled case where min and max are different for 'next' selection in discardAnyNumberOfShopItemsEffect."}));
                for(let i = 0; i < min; i++) {
                    const item = data.next as ItemCard;
                    if(!item)
                        throw new GameError("Not enough items selected for 'next' selection in discardAnyNumberOfShopItemsEffect.", toSerializedTranslation("error.behaviorError", { error: "Not enough items selected for 'next' selection in discardAnyNumberOfShopItemsEffect."}));
                    selectionResult.push(item);
                }
                break;
            default:
                throw new GameError(`Invalid selection timing: ${selection}`, toSerializedTranslation("error.behaviorError", { error: `Invalid selection timing: ${selection}`}));
        }
        for (const card of selectionResult) {
            const index = shop.itemsInShop.indexOf(card);
            game.shop.discardTop(index);
        }
        data.addTarget(selectionResult.length);
        return true;
    };
}

export function selectEternalAmongX(game: Game, x: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (!(data.issuer instanceof Player)) return false;
        // Look at the top x treasures: fewer when the deck and its discard hold fewer (rulings, "look at the top x").
        const options: TreasureCard[] = game.decks["treasure"]!.takeTopToLook(x);
        // No treasure left in the deck or its discard (e.g. a character replaced late in the game): nothing to choose.
        if (options.length === 0) return false;
        const selection = await data.selectAndRecord(game, data.issuer, 1, 1, options, qq("pending.startingEternalTreasure"), data.serializedCardAndBox, true, true);
        const chosen = selection.selected[0];
        if (chosen === undefined) {
            for (const card of options)
                game.decks.treasure.addBottomPosition(card);
            return false;
        }
        chosen.setEternal(true);
        game.cardHandler.addInPlay(data.issuer, chosen);
        data.issuer.startingItem = chosen as ItemCard;
        for (const card of options) {
            if (card !== selection.selected[0]) {
                game.decks.treasure.addBottomPosition(card);
            }
        }
        await game.resolveCallbacks();
        return true;
    };
}

export function setMonsterAttackToXEffect(game: Game, x: number): SyncEffectFunction {
    return (data: EffectData) => {
        const target = data.next as Monster;
        if(!target || !(target instanceof Monster))
            throw new GameError(`Invalid target for setMonsterAttackToXEffect: ${target}`, toSerializedTranslation("error.behaviorError", { error: `Invalid target for setMonsterAttackToXEffect: ${target}`}));
        target.baseAttackPoints = x;
        return true;
    };
}

export function flipCharacterEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const player = data.issuer;
        const card = player.character;
        if(card.flipData === undefined) return false;
        game.cardHandler.flip(player, card);
        return true;
    }   
}

export function dealDamageToUpToXMonstersOrPlayersEffect(game: Game, maxTargets: number, dmg: number): SyncEffectFunction {
    return (data: EffectData) => {
        for (const target of data.takeUpTo(maxTargets, (t): t is Entity => t instanceof Entity))
            game.entityHandler.dealDamage(data.issuer as Entity, target, data.cardAndBox, dmg);
        return true;
    }
}

export function destroyItemStealFromShopEffect(game: Game, may: boolean): AsyncEffectFunction {
    return async (data: EffectData) => {
        const itemToDestroy = data.next as ItemCard;
        if(!itemToDestroy || !(itemToDestroy instanceof ItemCard))
            throw new GameError(`Invalid item to destroy in destroyItemStealFromShopEffect: ${itemToDestroy}`, toSerializedTranslation("error.behaviorError", { error: `Invalid item to destroy in destroyItemStealFromShopEffect: ${itemToDestroy}`}));
        const owner = game.getOwner(itemToDestroy);
        const res = game.cardHandler.destroyCardsOrSouls([itemToDestroy]);
        if(!res) 
            return false;
        if(owner instanceof Player) {
            const itemToSteal = (await data.selectAndRecord(game, owner, may ? 0 : 1, 1, game.shop.itemsInShop.filter((slot) => slot !== undefined) as ItemCard[], qq("pending.itemToSteal"), data.serializedCardAndBox, true, true)).selected[0] as ItemCard;
            if(itemToSteal) {
                game.shop.obtainCard(itemToSteal.slug, itemToSteal.globalId);
                game.cardHandler.addInPlay(owner, itemToSteal);
            }
        }
        return true;
    };
}

export function removeCounterAndLootIfAbove(game: Game, counterThreshold: number, lootAmount: number): SyncEffectFunction {
    return (data: EffectData) => {
        if(!(data.issuer instanceof Player)) return false;
        const currentCounters = data.it.counters.value("normal") || 0;
        if(currentCounters >= counterThreshold) {
            game.cardHandler.addToCounter(data.issuer, data.it, "normal", -currentCounters);
            game.loot(data.issuer, lootAmount);
            return true;
        }
        return false;
    };
}

export function lookAndOrderEffect(deckName: string, numberOfCards: number, game: Game): AsyncEffectFunction {
    if(!isDeckType(deckName))
        throw new GameError(`Invalid deck type: ${deckName}`, toSerializedTranslation("error.invalidDeckType", { deckType: deckName }));
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        // Fewer cards than asked when the deck and its discard don't hold that many.
        const cards = game.cardHandler.getFirstCardsOfDeck(deckName, numberOfCards);
        const selectionResult = await data.selectAndRecord(game, data.issuer, cards.length, cards.length, cards, qq("pending.orderCards", { numberOfCards, deckName }), data.serializedCardAndBox, false, false);
        const selected = selectionResult.selected;
        for (let i = 0; i < selected.length; i++) {
            game.cardHandler.addTopPosition(deckName, selected[selected.length - 1 - i]!);
        }
        return true;
    };
}
export function putCountersOnItemEffect(amount: number, type: CounterType, game: Game): SyncEffectFunction {   
    return (data: EffectData) => {
        game.cardHandler.addToCounter(data.issuer, data.it, type, amount);
        return true;
    };
}
export function flipDiceRollEffect(game: Game): SyncEffectFunction {   
    return (data: EffectData) => {
        const diceRoll = data.next as DiceRoll;
        if(!(diceRoll instanceof DiceRoll)) return false;
        diceRoll.value = 7 - diceRoll.value;
        return true;
    };
}

export function copyNonTrinketNonAmbushLootOnStackEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        const ef = data.next as LootCardEffect;
        const card = ef.card;
        if(!(card instanceof LootCard)) return false;
        if( card.trinket) return false;
        if (!(data.issuer instanceof Player)) return false;
        // Rulebook (Copying a Loot): the player copying the loot controls the copy, and its targets and choices
        // are not copied: they are decided again as the copy is put on the stack.
        try{
            const newTargets = await TargetBuilder.buildTargetsOnResolve(game, data.issuer, card, "tap");
            const copy = game.cardHandler.copyCard(card, data.issuer) as LootCard;
            copy.parentCard = data.it.slug;
            copy.afterEffect = "nothing";
            game.addToStack(new LootCardEffect(data.issuer, copy, newTargets));
            return true;
        } catch (error) {
            return false;
        }
    };
}
export function putCountersOnMonsterEffect(amount: number, type: CounterType, game: Game): SyncEffectFunction {   
    return (data: EffectData) => {
        const monster = data.next as Monster;
        if(!(monster instanceof Monster)) return false;
        game.cardHandler.addToCounter(data.issuer, monster.card, type, amount);
        return true;
    };
}
export function putCountersOnPlayerEffect(amount: number, type: CounterType, playerType: "current" | "issuer", game: Game): SyncEffectFunction {   
    return (data: EffectData) => {
        const targetPlayer = playerType === "current" ? game.currentPlayer : data.issuer;
        if(!(targetPlayer instanceof Player)) return false;
        game.cardHandler.addToCounter(data.issuer, targetPlayer, type, amount);
        return true;
    };
}
export function rerollDiceRollXEffect(game: Game, numberOfDice: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        const diceRoll = data.next;
        if(!(diceRoll instanceof DiceRoll))
            throw new GameError("Expected a DiceRoll instance.", toSerializedTranslation("error.expectedDiceRollInstance"));
        const values = [];
                for(let i = 0; i < numberOfDice; i++)
                    values.push(new DiceRoll(game.random, diceRoll.issuer, diceRoll.data).value); // not an additional roll
        const chooser = (await data.selectAndRecord(game, diceRoll.issuer as Player, 1, 1, game.players.filter((p) => p !== diceRoll.issuer), qq("pending.choosePlayerForDiceRoll", { value: values[0], value2: values[1] }), data.serializedCardAndBox, true, true)).selected[0] as Player;
        if(!chooser)
            throw new GameError("No player selected.", toSerializedTranslation("error.noPlayerSelected"));
        const result = await data.selectAndRecord(game, chooser, 1, 1, values, qq("pending.changeDiceRoll"), data.serializedCardAndBox, true, true);
        const newValue = result.selected[0] as number;
        if(newValue < 1 || newValue > 6)
            throw new GameError(`Invalid dice value selected: ${newValue}`, toSerializedTranslation("error.behaviorError", { error: `Invalid dice value selected: ${newValue}`}));
        diceRoll.value = newValue;
        return true;
    };
}

export function bombInLootDeckEffect(game: Game, numberOfCards: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        if(data.issuer instanceof Player === false) return false;
        const cards = game.decks.loot.takeTopToLook(numberOfCards);
        const revealPromises = game.cardHandler.reveal(cards, data.serializedCardAndBox);
        const bombCards = cards.filter((card) => card.name.includes("Bomb"));
        const otherCards = cards.filter((card) => !card.name.includes("Bomb"));
        bombCards.forEach((card) => game.cardHandler.addCardToHand(data.issuer as Player, card));
        otherCards.forEach((card) => game.decks.loot.addBottomPosition(card));
        await Promise.all(revealPromises);
        return true;
    };
}

export function pillsInLootDeckEffect(game: Game, numberOfCards: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        if(data.issuer instanceof Player === false) return false;
        const cards = game.decks.loot.takeTopToLook(numberOfCards);
        const revealPromises = game.cardHandler.reveal(cards, data.serializedCardAndBox);
        const pillsCards = cards.filter((card) => card.name === "Pills!");
        const otherCards = cards.filter((card) => card.name !== "Pills!");
        pillsCards.forEach((card) => game.cardHandler.addCardToHand(data.issuer as Player, card));
        otherCards.forEach((card) => game.decks.loot.addBottomPosition(card));
        await Promise.all(revealPromises);
        return true;
    };
}

export function gainCoinsBasedOnCountersEffect(game: Game): SyncEffectFunction {
        return (data: EffectData) => {
        if(data.issuer instanceof Player === false) return false;
        const counters = data.it.counters.value("normal") || 0;
        game.gainCoins(data.issuer, counters, data.it);
        return true;
    };
}
export function giveThisToAnotherPlayerEffect(game: Game, selectionOnResolve: boolean): AsyncEffectFunction {
    return async (effectData: EffectData) => {
        // Its target is read first: given back already, this does nothing, and the next effect reads its own ("Give
        // this to another player, then this copies a ↷ ability of a non-eternal item").
        const chosenOnActivation = selectionOnResolve ? undefined : effectData.next;
        if (!(effectData.issuer instanceof Player)) return false;
        if(game.getOwner(effectData.it, "inplay") !== effectData.issuer)
            return false;
        const otherPlayers = game.players.filter(p => p !== effectData.issuer);
        if (otherPlayers.length === 0) return true;
        const chosenPlayer = selectionOnResolve ? (await effectData.selectAndRecord(game, effectData.issuer, 1, 1, otherPlayers, qq("pending.playerToGiveItemTo"), effectData.serializedCardAndBox, true, true)).selected[0]!
        : chosenOnActivation;
        if (!(chosenPlayer instanceof Player) || chosenPlayer === effectData.issuer) return false;
        game.cardHandler.give(effectData.issuer, chosenPlayer, effectData.it);
        return true;
    };
}
export function rollAgainEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const previous = data.dice;
        if(!previous || !previous.effect)
            throw new GameError("Roll again must resolve from a dice roll.", toSerializedTranslation("error.behaviorError", { error: "Roll again must resolve from a dice roll." }));
        const roll = game.rollDice(previous.issuer, data.it);
        // The results read the same targets again ("Choose a player, then roll-\n1-3: Swap … they control.\n4-6: Roll again.").
        roll.attachEffect(previous.effect, data.it, data.remaining, previous.issuer);
        return true;
    };
}
export function discardLootOrTakeDamageEffect(game: Game, damage: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        if(data.issuer instanceof Player === false) return false;
        const player = data.issuer;
        if(player.hand.length === 0) {
            game.entityHandler.takeDamage(player, data.cardAndBox, damage);
            return true;
        }
        const card = (await data.selectAndRecord(game, player, 1, 1, player.hand.cards, qq("pending.cardToDiscard"), data.serializedCardAndBox, true, true)).selected[0];
        if(!(card instanceof LootCard))
            return false;
        const idx = player.hand.cards.indexOf(card);
        game.cardHandler.discardFromHandAtIndex(player, idx, "effect");
        return true;
    };
}
export function cancelAttackOnMonsterEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if(data.issuer instanceof Player === false) return false;
        if(data.issuer.isEngagedInCombat === false) return false;
        game.entityHandler.endCombat();
        return true;
    };
}

export function killCurrentPlayerEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        game.entityHandler.kill(data.issuer, game.currentPlayer, data.cardAndBox);
        return true;
    };
}

export function takeDamageAndAddCounterEffect(game: Game, damageAmount: number, counterAmount: number): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        game.entityHandler.takeDamage(data.issuer, data.cardAndBox, damageAmount,
            (data: EffectData) => 
            {
                game.cardHandler.addToCounter(data.issuer, data.it, "normal", 1);
                if(data.it.counters.value("normal") >= counterAmount)
                    becomeSoulIfAboveXCountersEffect(counterAmount, game)(data);
                return true;
            }
        );
        return true;
    };
}

export function healMonsterThenDamageAnotherEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const monsterToHeal = data.next as Monster;
        if(monsterToHeal === undefined) throw new GameError("No monster selected to heal.", toSerializedTranslation("error.noMonsterSelected"));
        if(!monsterToHeal.isEngagedInCombat) return false;
        if(monsterToHeal.currentHealthPoints === 0) return false;

        const healAmount = monsterToHeal.healthPoints - monsterToHeal.currentHealthPoints;
        game.entityHandler.heal(monsterToHeal, healAmount);
        // With no other monster, the damage can't be dealt, but the rest of the ability (canceling the attack) still happens.
        const others = game.monsters.filter((m) => m !== monsterToHeal && m !== null);
        const target = others.length === 0 ? undefined : (await data.selectAndRecord(game, data.issuer, 1, 1, others, qq("pending.anotherMobToDealDamageTo", { value: healAmount }), data.serializedCardAndBox, true, true)).selected[0] as Monster | undefined;
        if(target !== undefined)
            game.entityHandler.dealDamage(data.issuer, target, data.cardAndBox, healAmount);
        if(game.currentPlayer !== data.issuer) {
            game.entityHandler.endCombat();
            game.entityHandler.addAttackThisTurn(game.currentPlayer, 1, data.it);
        }
        return true;
    }
}

export function putRoomOrMonsterIntoDiscardEffect(game: Game, youMay: boolean): AsyncEffectFunction {
    return async (data: EffectData) => {

        const targets: Card[] = game.encounters.monstersNotBeingAttacked.map(m => m.card);
        if(game.rooms !== undefined) {
            targets.push(...game.rooms.activeRooms);
        }
        if (data.issuer instanceof Player === false) return false;
        const target = (await data.selectAndRecord(game, data.issuer, youMay ? 0 : 1, 1, targets, qq("pending.monsterOrRoomToDiscard"), data.serializedCardAndBox, true, true)).selected[0];
        if(!target)
            return false;
        if(target instanceof RoomCard) {
            game.cardHandler.discard(target);
            return true;
        }
        else if(target instanceof MonsterCard) {
            const ent = target.entity as Monster;
            if(!ent) throw new GameError("Monster card has no associated entity.", toSerializedTranslation("error.monsterNotFoundInGame"));
            const index = game.monsters.indexOf(ent);
            if(index === -1) throw new GameError("Monster not found in game.", toSerializedTranslation("error.monsterNotFoundInGame"));

            if(!game.encounters.flushMonster(ent, "discard"))
            {
                console.log("Failed to flush monster:", target.id);
                console.log("Current monsters in slots:", game.monsters.map(m => m ? m.card.name : null));
                console.log("Current monsters in encounters:", game.encounters.cardsOnTop.map(m => m ? m.name : null));
                throw new GameError("Failed to flush monster.", toSerializedTranslation("error.failedToFlushMonster"));
            }
            return true;
        }
        else {
            throw new GameError("Invalid target for putRoomOrMonsterIntoDiscardEffect.", toSerializedTranslation("error.behaviorError", { error: "Invalid target for putRoomOrMonsterIntoDiscardEffect."}));
        }
    };
}

export function destroyAllSoulsEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        game.cardHandler.destroyCardsOrSouls(game.cardHandler.targetableSoulsOwned);
        return true;
    };
}

export function eachOtherPlayerMayGainCoinEffect(game: Game, coinOther: number, baseCoinIssuer: number, VariableCoinIssuer: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const issuer = data.issuer;
        const selections = await data.selectMultipleAndRecord(game, game.players.filter(p => p !== issuer).map(player => ({
            player,
            min: 0,
            max: 1,
            options: [data.it],
            reason: data.serializedCardAndBox,
            description: qq("pending.mayGainTreasure", { value: coinOther }),
            canUseOnBoardSelection: false,
        })));
        let issuerGains = baseCoinIssuer;
        for (const selection of selections) {
            if (selection.selected.length > 0) {
                const player = game.entityHandler.getPlayerById(selection.playerId);
                if(player)
                    {
                        game.gainCoins(player, coinOther, data.it);
                        issuerGains += VariableCoinIssuer;
                    }
                else
                    throw new GameError(`Player with id ${selection.playerId} not found.`, toSerializedTranslation("error.playerNotFound", { player: selection.playerId }));
            }
        }
        game.gainCoins(data.issuer, issuerGains, data.it);
        return true;
    }
}
export function destroyYourItemOnYourNextTurnEndEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offEndTurn : null | (() => void) = null;
        
        offEndTurn = game.emitter.on("on:turn:end", (eventData: OnTurnEndData) => {
            if (eventData.eventIssuer === data.issuer) {
                offEndTurn?.();
                offEndTurn = null;
                const effect: EffectFunction = async (data: EffectData) => {
                    if (data.issuer instanceof Player === false) return false;
                    const item = (await data.selectAndRecord(game, data.issuer as Player, 1, 1, data.issuer.inPlay.filter((card) => card.eternal === false), qq("pending.itemToDestroyAtEndOfTurn"), data.serializedCardAndBox, true, true)).selected[0]!;
                    if (!item) return false;
                    return game.cardHandler.destroyCardsOrSouls([item]);
                };
                passive.addPassiveEffectToStack(game, effect, data, `Destroy an item at the next end of your turn effect.`);
                
            }
        });
        return true;
    };
}

/**
 * Possession: choose another player and recharge each item they control. Till end of turn, the issuer may
 * activate those items as though they controlled them. At the end of the issuer's turn, that player loots.
 * @param allowZero the player may choose no player, which handles the "you may" of the effect.
 */
export function possessAnotherPlayerItemsEffect(game: Game, lootAmount: number, allowZero: boolean): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const issuer = data.issuer;
        const target = (await data.selectAndRecord(game, issuer, allowZero ? 0 : 1, 1, game.players.filter((p) => p !== issuer), qq("pending.playerToPossess"), data.serializedCardAndBox, true, true)).selected[0] as Player | undefined;
        if (target === undefined) return false;
        game.cardHandler.rechargeMultiple(target, data.it);

        const stopActivatingItems = issuer.allowActivatingItemsOf(target);
        const offTillTurnEnd = game.emitter.on("till:turn:end", () => {
            stopActivatingItems();
            offTillTurnEnd();
        });
        const offTurnEnd = game.emitter.on("on:turn:end", (eventData: OnTurnEndData) => {
            if (eventData.eventIssuer !== issuer) return;
            offTurnEnd();
            passive.addPassiveEffectToStack(game, () => {
                game.loot(target, lootAmount);
                return true;
            }, data, `${target.id} loots ${lootAmount} (Possession).`);
        });
        return true;
    };
}

export function chooseAnotherPlayerAndLootXEffect(game: Game, lootAmount: number): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const targetPlayer = data.next;
        // Not a player (e.g. a copy of "Destroy an item you control: Choose another player. You and that player each
        // loot 1." given the cost's item first): nothing is looted. Looting a non-player would draw a card and lose it.
        if (!(targetPlayer instanceof Player)) return false;
        game.loot(data.issuer, lootAmount);
        game.loot(targetPlayer, lootAmount);
        return true;
    };
}

export function removeCountersFromThisEffect(game: Game, amount: number): SyncEffectFunction {
    return (data: EffectData) => {
        if ((data.it as ItemCard).counters.value("normal") as number >= amount) {
            game.cardHandler.addToCounter(data.issuer, data.it, "normal", -amount);
            return true;
        }
        return false;
    };
}

export type cardDestination =
    | "just_watch"
    | "bottom"
    | "discard";

export function lookAtTopCardOfDeckEffect(game: Game, canPutWhere: cardDestination, selectionOnResolve:boolean = false, reveal: boolean = false): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const deck = selectionOnResolve 
            ? (await data.selectAndRecord(game, data.issuer, 1, 1, deckSelector(undefined, game)(data.issuer), qq("pending.deckToLookAtTopCardOf"), data.serializedCardAndBox, true, true)).selected[0]
            : data.next;
        if(!isDeckType(deck._type))
            throw new GameError(`Invalid deck type: ${deck._type}`, toSerializedTranslation("error.invalidDeckType", { deckType: deck._type }));
        if (!deck)
            throw new GameError(`Deck not found`, toSerializedTranslation("error.deckNotFound"));
        if (deck.length + deck.discard.length === 0) return false; // no top card (emptied meanwhile)
        const topCard = deck.draw();
        game.cardHandler.addTopPosition(deck._type, topCard);
        // getFirstCardsOfDeck(deckName, 1)[0];
        const justWatch = canPutWhere === "just_watch";
        const description = 
            canPutWhere === "just_watch" ? qq("pending.lookAtTopCardOfDeck", {deck: deck.translatedType}) 
            : canPutWhere === "bottom" ? qq("pending.lookAtTopCardOfDeckAndPutOnBottom", {deck: deck.translatedType}) 
                : qq("pending.lookAtTopCardOfDeckAndDiscard", {deck: deck.translatedType});
        const issuer = data.issuer;
        const revealPromises = reveal
            ? game.cardHandler.reveal([topCard!], data.serializedCardAndBox, game.players.filter(p => p !== issuer), qq("pending.cardRevealedFromDeck", {deck: deck.translatedType}))
            : [];
        const selectionResult = await data.selectAndRecord(game, issuer, 0, justWatch ? 0 : 1, [topCard!], description, data.serializedCardAndBox, false, reveal);
        await Promise.all(revealPromises);
        if (selectionResult.selected[0] === topCard) {
        switch (canPutWhere) {
            case "just_watch":
                return true;
            case "bottom":
            {
                const topCard2 = deck.draw();
                if (topCard2 !== topCard)
                    throw new GameError("Top card mismatch", toSerializedTranslation("error.behaviorError", { error: "Top card mismatch"}));
                game.cardHandler.addBottomPosition(deck._type, topCard);
                break;
            }
            case "discard":
                {
                    const topCard2 = deck.draw();
                    if (topCard2 !== topCard)
                        throw new GameError("Top card mismatch", toSerializedTranslation("error.behaviorError", { error: "Top card mismatch"}));
                    game.cardHandler.discard(topCard);
                    break;
                }
            }
        };
        return true;
    }
}

export function rerollEachItemEffect(game: Game, target: "issuer" | "currentPlayer" | "next" | "eachPlayer" = "next"): SyncEffectFunction {
    return (data: EffectData) => {
        const players = target === "issuer" 
            ? [data.issuer] as Player[] 
            : target === "currentPlayer" 
                ? [game.currentPlayer] 
                : target === "eachPlayer" 
                    ? game.players 
                    : [data.next] as Player[];
        for (const player of players) {
            const inplayItems = player.inPlay.filter((card) => card instanceof ItemCard && !card.eternal) as ItemCard[];
            for (const card of inplayItems) {
                game.cardHandler.reroll(card);
            }
        }
        return true;
    };
}

export function trueEffect(): SyncEffectFunction {
    return (data: EffectData) => {
        return true;
    };
}

export function becomesItem(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if(data.it instanceof MonsterCard === false) return false;
        const outcomes = data.it.effectOutcomes.filter((outcome) => !outcome.includes("becomes an item"));
        game.cardHandler.turnMonsterIntoItem(game.currentPlayer, data.it, outcomes);
        return true;
    };
}

export function playForFreeTargetEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const card = data.next as LootCard;
        if (!card) return false;
        const previousLootPlay = data.issuer.remainingLootPlay;
        data.issuer.remainingLootPlay = 1;
        if(TargetBuilder.validTargetExists(game, data.issuer as Player, card, "tap") === true && game.actions.canPlayCard(data.issuer as Player, false) === true) {
            const index = data.issuer.hand.cards.indexOf(card);
            const targets = await TargetBuilder.buildTargetsOnResolve(game, data.issuer as Player, card, "tap");
            await game.actions.playCard(data.issuer as Player, index, targets);
        }
        data.issuer.remainingLootPlay = previousLootPlay;
        return true;
    };
}

export function changeNumberInEffectTextEffect(game: Game, val: number, min: number, max: number): AsyncEffectFunction {
    return async (data: EffectData): Promise<boolean> => {
        let offEndTurn : null | (() => void) = null;
        let cleanTarget = (): void => {};
        const target = data.next as (ItemCard | LootCardEffect);
        if(!target || !(target instanceof ItemCard || target instanceof LootCardEffect))
            return false;
        const targetCard = target instanceof ItemCard ? target : target.card;
        const numberChoices = findEffectTextNumbers(targetCard.effectOutcomes)
            .filter(
                ({ value }) =>
                    findValidEffectTextNumberReplacements(
                        value,
                        val,
                        min,
                        max,
                    ).length > 0,
            )
            .map((occurrence) => new EffectTextNumber(targetCard, occurrence));
        if(numberChoices.length === 0)
            return false;
        const selectionResult = await data.selectAndRecord(
            game,
            data.issuer as Player,
            1,
            1,
            numberChoices,
            qq("pending.numberToChange"),
            data.serializedCardAndBox,
            true,
            true,
        );
        const selection = selectionResult.selected[0];
        if(!selection)
            return false;
        const selectionText = selection.textThroughNumber;
        const currentValue = selection.value;
        const possibilities = findValidEffectTextNumberReplacements(
            currentValue,
            val,
            min,
            max,
        );
        const newNumberResult = await data.selectAndRecord(
            game,
            data.issuer as Player,
            1,
            1,
            possibilities,
            qq("pending.newNumber"),
            data.serializedCardAndBox,
            true,
            true,
        );
        const newNumber = newNumberResult.selected[0];
        if(newNumber === undefined)
            return false;

        const newOutcomes = replaceEffectTextNumber(
            targetCard.effectOutcomes,
            selection.occurrenceIndex,
            newNumber,
        );
        const oldOutcomes = targetCard.effectOutcomes;
        targetCard.effectOutcomes = newOutcomes;
        const newEffectNumber = {description: selection.textThroughNumber, value: newNumber, occurrenceIndex: selection.occurrenceIndex};
        targetCard.addEffectTextNumber(newEffectNumber);
        if(targetCard.tags.lastCopiedRestoreOriginalStateIndex !== undefined) {
            // Latest first, as cleanup() does, each emptied before it runs: a cleaner that removes another one
            // (removeCleaner) and runs it must not run one that already ran (e.g. a conditional stat modifier).
            for(let i = targetCard.cleaners.length - 1; i > targetCard.tags.lastCopiedRestoreOriginalStateIndex; i--) {
                const cleaner = targetCard.cleaners[i]!;
                targetCard.cleaners[i] = () => {};
                cleaner();
            }
             targetCard.cleaners.splice(targetCard.tags.lastCopiedRestoreOriginalStateIndex + 1);
        }else
            targetCard.cleanup();
        try {
            // Its abilities change, as when it becomes a copy: an item having its abilities (Golden Trinket) has the new ones,
            // and the old ones again when the change ends.
            const {originalState, restore, isCopy} = targetCard.becomesCopyOf(targetCard, (card)=>game.cardHandler.attachEffectsToCard(card, true), emitCopyChanged(game, targetCard));
            cleanTarget = (): void => {
                originalState.effectOutcomes = oldOutcomes;
                targetCard.removeEffectTextNumber(newEffectNumber);
                // Already restored: by the end of an earlier change of a number of this card (this change was made on
                // top of it, and was restored with it), or as the card left play. Its abilities are subscribed already.
                if(!isCopy()) return;
                if(restore()) return; // subscribed the restored abilities itself
                const owner = game.getOwner(targetCard);
                if(owner !== null)
                    targetCard.resubscribe(() => owner);
            };
            // game.cardHandler.attachEffectsToCard(targetCard);
        } catch (e) {
            game.toast(
                {
                type: "warning",
                title: toSerializedTranslation("toast.notImplemented.title"),
                message: toSerializedTranslation("toast.notImplemented.message"),
                players: [data.issuer.id],
                });
            game.gainCoins(data.issuer as Player, 15, data.it);
            targetCard.removeEffectTextNumber(newEffectNumber);
            // The change didn't happen (becomesCopyOf put the card back as it was): its old text, and its abilities,
            // taken off above, again if it is in play (a loot being played has them as it resolves).
            targetCard.effectOutcomes = oldOutcomes;
            const owner = game.getOwner(targetCard, "inplay");
            if (owner !== null)
                targetCard.resubscribe(() => owner);
            return true;
        }
        // A loot being played isn't in play: its abilities are subscribed as it enters play (a trinket), with the new
        // number. Subscribed here too, a trinket's abilities were there twice (Cancer: +1 to two first rolls).
        if (target instanceof ItemCard && game.cardHandler.isInPlay(targetCard)) {
            const issuer = targetCard.owner;
            targetCard.resubscribe(() => issuer);
        }
        if(target instanceof LootCardEffect)
        {   
            const lastSelectionLine = selectionText.split("\n").at(-1)!.toLowerCase();
            const formattedNumber = formatEffectTextNumber(newNumber, selection.format);
            const updatedSelectionLine = lastSelectionLine.slice(
                0,
                -selection.sourceText.length,
            ) + formattedNumber;
            // Replace target string with updated text when necessary.
            const newTargets = target.targets.map((targetValue) =>
                typeof targetValue === "string"
                && targetValue.startsWith(lastSelectionLine)
                    ? targetValue.replace(lastSelectionLine, updatedSelectionLine)
                    : targetValue,
            );
            game.addToStack(new LootCardEffect(target.issuer, target.card, newTargets));
            const oldIndex = game.stack._stack.findIndex((e) => e === target);
            game.stack._stack.at(-1)!.stackId = target.stackId;
            game.stack._stack[oldIndex] = game.stack._stack.at(-1)!;
            game.stack._stack.pop();
        }
        offEndTurn = game.emitter.on("till:turn:end", () => {
            offEndTurn?.();
            offEndTurn = null;
            cleanTarget()
        });
        
        return true;
    };
}

export function voteToDamagePlayersOrMonstersEffect(game: Game, damage: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const options = [...game.monsters.filter((m) => !m.isDead), ...game.players.filter((p) => !p.isDead)];
        const { winners } = await vote(game, data, {
            voters: game.players,
            options: options,
            description: qq("pending.voteToDamage"),
        });
        for(const winner of winners)
        {
            game.entityHandler.takeDamage(winner, data.cardAndBox, damage); // "takes x damage": dealt by the game
        }
        return true;
    };
}

export function eachPlayersVoteToDestroyItemEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const ListOfItems = visibleItemSelector((card, issuer) => card.eternal === false, false, game)(data.issuer, data.it);
        const { winner } = await vote(game, data, {
            voters: game.players,
            options: ListOfItems,
            description: qq("pending.voteItemToDestroy"),
        });
        if (winner !== null) {
            game.cardHandler.destroyCardsOrSouls([winner]);
        }
        return true;
    };
}


export function stealRandomLootCardEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const targetPlayer = data.next as Player;
        if (targetPlayer.hand.length > 0) {
            const randomIndex = Math.floor(game.random() * targetPlayer.hand.length);
            const cardToSteal = targetPlayer.hand.cards[randomIndex]!;
            game.cardHandler.stealLootCard(data.issuer, targetPlayer, cardToSteal as LootCard);
        }
        return true;
    };
}

export function stealAPlayerRandomLootCardEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const targetPlayer = (await data.selectAndRecord(game, data.issuer, 1, 1, game.players.filter((p) => p !== data.issuer), qq("pending.playerToStealRandomLootCardFrom"), data.serializedCardAndBox, true, true)).selected[0] as Player;
        if (targetPlayer.hand.length > 0) {
            const randomIndex = Math.floor(game.random() * targetPlayer.hand.length);
            const cardToSteal = targetPlayer.hand.cards[randomIndex]!;
            game.cardHandler.stealLootCard(data.issuer, targetPlayer, cardToSteal as LootCard);
        }
        return true;
    };
}

export function deactivateItemEffect(game: Game, selectionOnResolve: boolean = false, youMayEffectHanging: boolean[] = [false]): AsyncEffectFunction {
    const minLength = (youMayEffectHanging[0] ? 0 : 1);
    youMayEffectHanging[0] = false;
    return async (data: EffectData) => {
        if(data.issuer instanceof Player === false) 
            throw new GameError("Effect issuer is not a player.", toSerializedTranslation("error.effectIssuerMustBePlayer"));
        const target = selectionOnResolve 
            ? (await data.selectAndRecord(game, data.issuer as Player, minLength, 1, inplayChargeableItemSelector(game)(data.issuer), qq("pending.itemToDeactivate"), data.serializedCardAndBox, true, true)).selected[0] as ItemCard
            : data.next as ItemCard;
        if(target === undefined)
            return false;
        target.charged = false;
        game.cardHandler.deactivateItem(target);
        return true;
    };
}

export function destroyThisEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        // Gone from play meanwhile (a monster put under an item before its "at the end of each turn, destroy this"
        // resolved): nothing to destroy. It was put into discard, and stayed where it was too.
        const it = holderOf(data);
        if (!game.cardHandler.isInPlay(it)) return false;
        // Back in play since (destroyed, then put into play again before this resolved): another card, not this one.
        if (it === data.it && data.itMoved) return false;
        // A cost can't be paid with a room kept in play ("This room can't be put into discard till N goals are
        // completed"): it would stay, and the ability could be activated again and again.
        if (data.isPayment && it.type === "room" && !it.canBeDiscarded) return false;
        return game.cardHandler.destroyCardsOrSouls([it]);
    };
}

export function giveLootCardToAnotherPlayerEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const card = (await data.selectAndRecord(game, data.issuer, 1, 1, data.issuer.hand.cards, qq("pending.lootCardToGive"), data.serializedCardAndBox, true, false)).selected[0] as LootCard;
        if (!card) return false;
        const targetPlayer = (await data.selectAndRecord(game, data.issuer, 1, 1, game.players.filter((p) => p !== data.issuer), qq("pending.playerToGiveLootCardTo"), data.serializedCardAndBox, true, true)).selected[0] as Player;
        if (!targetPlayer) return false;
        game.cardHandler.giveCard(data.issuer, targetPlayer, card);
        return true;
    };
}

export function discardNLootCardsEffect(n: number, game: Game, selectionOnResolve: boolean = false, issuerType: "issuer" | "next" | "current" = "issuer"
): AsyncEffectFunction {
    return async (data: EffectData) => {
        const subject = issuerType === "next" ? data.next as Player : issuerType === "current" ? game.currentPlayer : data.issuer as Player;
        if (subject instanceof Player === false) return false;
        // A cost ("Discard a loot card: ...", Bomb Bum) can't be paid without enough loot cards (rules, Costs): the
        // ability isn't activated. It was, with nothing discarded, and Bomb Bum's effect then threw each time it resolved.
        if (data.isPayment && subject.hand.length < n) return false;
        let toDiscard: LootCard[] = [];
        if(issuerType === "next" && !selectionOnResolve)
            throw new GameError("Invalid parameters for discardNLootCardsEffect.", toSerializedTranslation("error.behaviorError", { error: "Invalid parameters for discardNLootCardsEffect."}));
        if (selectionOnResolve || !toDiscard) 
            toDiscard = (await data.selectAndRecord(game, subject, n, n, subject.hand.cards, 
                n > 1 ?
                qq("pending.manyLootToDiscard", { lootToDiscard: n }) :
                qq("pending.oneLootToDiscard"), data.serializedCardAndBox, true, true)).selected as LootCard[];
        else 
            for (let i = 0; i < n; i++) {
                toDiscard.push(data.next as LootCard);
            }
        if (data.isPayment && toDiscard.length < n) return false;
        // Get indices and sort them in descending order to avoid index shifting
        if (data.isPayment)
            data.discardedAsPayment.push(...toDiscard);
        const indices = toDiscard.map(card => subject.hand.cards.indexOf(card)).sort((a, b) => b - a);
        let success = true;
        for (const index of indices) {
            if (index >= 0) {
                success = success && game.cardHandler.discardFromHandAtIndex(subject, index, data.isPayment ? "paiement" : "effect");
            }
        }
        return success;
    };
}

export function destroyOneOfYourSoulEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const soulToDestroy = (await data.selectAndRecord(game, data.issuer, 1, 1, data.issuer.targetableSouls, qq("pending.soulToDestroy"), data.serializedCardAndBox, true, true)).selected[0]!;
        return game.cardHandler.destroyCardsOrSouls([soulToDestroy]);
    };
}

export function eachPlayerDestroysASoulEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        const playersWithSouls = game.players.filter(player => player.targetableSouls.filter(soul => soul.eternal === false).length > 0);
        const choices = playersWithSouls.map(player => ({
            player,
            min: 1,
            max: 1,
            options: player.targetableSouls.filter(soul => soul.eternal === false),
            reason: data.serializedCardAndBox,
            description: qq("pending.soulToDestroy"),
            canUseOnBoardSelection: true,
        }));
        const playersChoices:{ playerId: string; selected: Card[]; remaining: Card[] }[] = await data.selectMultipleAndRecord(game, choices);
        for (const playerChoice of playersChoices) {
            game.cardHandler.destroyCardsOrSouls(playerChoice.selected);
        }
        return true;
    };
}

export function giveSoulEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const targetPlayer = data.next as Player;
        if(!targetPlayer)
            throw new GameError("No target player to give soul to", toSerializedTranslation("error.noTargetPlayerToGiveSoulTo"));
        if(data.issuer.targetableSouls.length === 0)
            return false;
        const soulToGive = (await data.selectAndRecord(game, data.issuer, 1, 1, data.issuer.targetableSouls, qq("pending.soulToGive"), data.serializedCardAndBox, true, true)).selected[0]!;
        game.cardHandler.give(data.issuer, targetPlayer, soulToGive);
        return true;
    };
}

export function lookAtPlayerHandAndSwapEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const otherPlayer = data.next as Player;
        if(!otherPlayer)
            throw new GameError("No target player to look at and swap with", toSerializedTranslation("error.noTargetPlayerToLookAtAndSwap"));
        // (await data.selectAndRecord(game, data.issuer, 1, 1, game.players.filter((p) => p !== data.issuer), "Select a player to look at their hand, and swap a loot card.", true, true)).selected[0] as Player;
        const canSwap = otherPlayer.hand.length > 0 && data.issuer.hand.length > 0;
        const selection = await data.selectAndRecord(game, data.issuer, 0, canSwap ? 1 : 0, otherPlayer.hand.cards, qq("pending.lootCardToSwap"), data.serializedCardAndBox, true, false);
        if (selection.selected.length === 0)
            return true;
        const toGive = (await data.selectAndRecord(game, data.issuer, 1, 1, data.issuer.hand.cards, qq("pending.lootToGive", {player: otherPlayer.id}), data.serializedCardAndBox, true, false)).selected[0] as LootCard;
        if (game.cardHandler.give(data.issuer, otherPlayer, toGive))
            game.cardHandler.give(otherPlayer, data.issuer, selection.selected[0] as LootCard);
        return true;
    };
}

export function lookAtHandAndStealLootEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        let otherPlayer = data.next;
        // A cost's targets first, unread (the ability copied by "? Card", which pays no cost: "Destroy 2 items you control:
        // Choose another player. Roll- 1-3: Look at their hand …"): "their" is the player chosen after them.
        while (otherPlayer !== undefined && !(otherPlayer instanceof Player) && !(otherPlayer instanceof DiceRoll))
            otherPlayer = data.next;
        if(otherPlayer instanceof DiceRoll)
            otherPlayer = otherPlayer.issuer;
        if(!(otherPlayer instanceof Player))
            throw new GameError("Invalid target player", toSerializedTranslation("error.invalidTargetPlayer"));
        const canSteal = otherPlayer.hand.length > 0;
        const selection = await data.selectAndRecord(game, data.issuer, 0, canSteal ? 1 : 0, otherPlayer.hand.cards, qq("pending.lootCardToSteal"), data.serializedCardAndBox, true, false);
        if (selection.selected.length === 0)
            return true;
        game.cardHandler.give(otherPlayer, data.issuer, selection.selected[0] as LootCard);
        return true;
    };
}

export function cancelStackEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        game.cancelEverything();
        game.currentPlayer.clearAttackRequirement();
        game.actions.cancelPurchase(game.currentPlayer, true);
        game.entityHandler.endCombat();
        return true;
    };
}

export function endTurnAndResetStackEffect(game: Game, onlyIfYourTurn: boolean = false): AsyncEffectFunction {
    return async (data: EffectData) => {
        const endsTurn = !onlyIfYourTurn || game.currentPlayer === data.issuer;
        game.cancelEverything(endsTurn);
        if(game.isEndPhase) return true; // The end phase has already begun: it isn't restarted.
        if(endsTurn) game.skipTurnStructure();
        await game.resolveCallbacks(); // finish what already resolved (e.g. a dead monster leaving play) before the turn ends.
        if(!endsTurn) return true;
        // Finishing what resolved can add to the stack (e.g. the refilled slot reveals an event): end the turn after it.
        const turnId = game.turnHandler.turnId;
        await game.executeWhenStackSubset([], async () => {
            if(game.turnHandler.turnId !== turnId || game.isEndPhase) return; // already ended
            // Cleared here: what resolved in between can add a requirement (e.g. Lust For Blood!), the turn still ends.
            game.currentPlayer.clearAttackRequirement();
            game.actions.cancelPurchase(game.currentPlayer, true);
            game.entityHandler.endCombat();
            await game.endTurn();
        }, false);
        return true;
    };
}

export function chooseAndCopyEternalItemAbilitiesEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        const issuer = data.issuer;
        if(issuer instanceof Player === false) return false;
        // Out of play since it was activated (destroyed as its player died): it gains nothing, in the discard or anywhere.
        if(game.cardHandler.getOwner(data.it, "inplay") === null) return false;
        const eternals = game.players.filter((p) => p !== issuer).flatMap((p) => p.inPlay.filter((card) => card instanceof ItemCard && card.eternal)) as ItemCard[];
        if(eternals.length === 0) return false;
        const selection = await data.selectAndRecord(game, issuer, 1, 1, eternals, qq("selector.eternalItemAnotherPlayerControls"), data.serializedCardAndBox, true, true);
        const target = selection.selected[0] as ItemCard;
        if(!target) return false;
        // Only one copy at a time from this ability: a new one ends the earlier one. Others go on.
        for (const layer of copyLayersOf(data.it).filter(l => l.kind === "gainsAbilities" && l.source === data.it))
            endCopyLayer(data.it, layer);
        // "Gains all of that item's abilities": it keeps its own ("As your turn starts, ...").
        addCopyLayer(game, data.it, target, "gainsAbilities", data.it,
            (end) => game.emitter.on("as:turn:start", (eventData: OnTurnStartData) => {
                if (eventData.eventIssuer === issuer) end();
            }));
        return true;
    };
}

export function putTopCardOfEachDeckIntoDiscardEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        for (const deckName of game.deckNames) {
            if(!isDeckType(deckName))
                throw new GameError(`Invalid deck type: ${deckName}`, toSerializedTranslation("error.invalidDeckType", { deckType: deckName }));
            const deck = game.decks[deckName];
            if (deck.length + deck.discard.length === 0) continue; // no top card (e.g. each room is in play)
            game.cardHandler.discard(deck.draw());
        }
        return true;
    };
}

export function doubleCardsInHandEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if(data.issuer instanceof Player === false) return false;
        game.loot(data.issuer, data.issuer.hand.length, "other");
        return true;
    };
}

export function doubleTargetCoins(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const target = data.next;
        if(target instanceof Player === false) return false;
        game.gainCoins(target, target.coins, data.it);
        return true;
    };
}

export function becomesCopyOfEternalItemLosesEternalEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const target = data.next as ItemCard;
        if(!target || !(target instanceof ItemCard))
            throw new GameError("Invalid target for becomesCopyOfEternalItemLosesEternalEffect.", toSerializedTranslation("error.behaviorError", { error: "Invalid target for becomesCopyOfEternalItemLosesEternalEffect."}));
        const owner = game.getOwner(data.it);
        if(!owner)
            return false;
        if(!data.it || !(data.it instanceof ItemCard))
            throw new GameError("Invalid source item for becomesCopyOfEternalItemLosesEternalEffect.", toSerializedTranslation("error.behaviorError", { error: "Invalid source item for becomesCopyOfEternalItemLosesEternalEffect."}));
        // Before the copy, so "on:card:copy:changed" listeners see it non-eternal.
        data.it.setEternal(false);
        data.it.becomesCopyOf(target, (card) => {
            game.cardHandler.attachEffectsToCard(card, true);
        }, emitCopyChanged(game, data.it), true);
        // Subscribe the copied effects with the current owner
        data.it.resubscribe(() => owner);
        return true;
    };
}

export function passHandsLeftEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        // Only the loot cards move: free plays and the cards played this turn stay with each player.
        // Every hand is taken first: a card is in one hand at a time.
        const cards = game.players.map(p => p.hand.takeAll());
        game.players.forEach((p, i) => {
            const previous = game.players[(i - 1 + game.players.length) % game.players.length]!;
            p.hand.setCards(cards[game.players.indexOf(previous)]!);
            for (const card of p.hand._hand) card.owner = p;
        });
        // The hands are all given at once; then the hand events, as giving a card sends them (giveCard): abilities
        // depending on the hand ("while you have 0 loot cards", 10+ loot cards for a bonus soul) check the new hands.
        game.players.forEach((p, i) => {
            for (const card of cards[i]!)
                game.emit("on:loot:removed:after", { eventIssuer: p, card });
        });
        for (const p of game.players)
            for (const card of p.hand._hand)
                game.emit("on:loot:added:after", { eventIssuer: p, card });
        return true;
    };
}

export function rerollDiceEffect(): SyncEffectFunction {
    return (data: EffectData) => {
        const chosenDiceRoll: DiceRoll = data.next as DiceRoll;
        chosenDiceRoll.roll();
        return true;
    };
}


export function youMayRechargeThisEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        // "This" in an ability another card has (Golden Trinket copying Sack of Pennies') is that card.
        const self = holderOf(data);
        const selectionResult = await data.selectAndRecord(game, data.issuer, 0, 1, [self], qq("pending.rechargeThisOrNot"), data.serializedCardAndBox, true, true, false);
        if (selectionResult.selected.length > 0) {
            game.cardHandler.recharge(self as ItemCard, data.it);
        }
        return true;
    };
}

export function youMayRechargeAnItemEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const selectionResult = await data.selectAndRecord(game, data.issuer, 0, 1, inplayChargeableItemSelector(game)(data.issuer), qq("pending.rechargeAnItemOrNot"), data.serializedCardAndBox, true, true);
        if (selectionResult.selected.length > 0) {
            game.cardHandler.recharge(selectionResult.selected[0] as ItemCard, data.it);
        }
        return true;
    };
}

export function failDiceRollEffect(game: Game, target: Entity, data: EffectData, diceRoll: DiceRoll, damageReceivedMultiplier: number, damageReceivedAdditional: number): void {

}

export function getAttackRollEffect(dice: DiceRoll, game: Game): SyncEffectFunction[] {
    if(dice.attackData === null || dice.attackData === undefined)
        throw new GameError("No attack data for attack roll", toSerializedTranslation("error.behaviorError", { error: "No attack data for attack roll"}));
    const { damageDealtAdditional, damageDealtMultiplier, damageReceivedAdditional, damageReceivedMultiplier, evasion } = dice.attackData;
    const effects: SyncEffectFunction[] = [];
    for (let i = 0; i < 6; i++) {
        effects.push((data: EffectData) => {
            const diceRoll = data.next; // First target is the DiceRoll itself
            const target = data.next as Entity; // Second target is the monster
            if(data.issuer.isDead || target.isDead) return false;
            if (!dice.attackData?.missingValues.includes(i + 1)) {
                game.entityHandler.dealCombatDamage(data.issuer, target, diceRoll, damageDealtMultiplier * (damageDealtAdditional + game.entityHandler.getAttack(data.issuer)));
            } else {
                game.entityHandler.dealCombatDamage(target, data.issuer, diceRoll, damageReceivedMultiplier * (damageReceivedAdditional + game.entityHandler.getAttack(target)));
                game.emit("on:attack:roll:failed", { eventIssuer: data.issuer, dice: diceRoll });
            }
            return true;
        });
    }
    return effects;
}

/** "That player" of a roll's result: the player chosen before the roll. A cost's targets come first ("Destroy a soul
 *  you control: Choose another player. Roll- That player gains ¢ equal to the result."): the soul isn't that player. */
function rollReceiver(data: EffectData): Player | undefined {
    const players = data.remaining.filter((t): t is Player => t instanceof Player);
    return players[players.length - 1];
}

export function targetGetCoinRollEffect(game: Game, half: boolean = false): SyncEffectFunction[] {
    const effects: SyncEffectFunction[] = [];
    for (let i = 0; i < 6; i++) {
        effects.push((data: EffectData) => {
            const target = rollReceiver(data);
            if(!target) throw new GameError("No target for targetGetCoinRollEffect", toSerializedTranslation("error.behaviorError", { error: "No target for targetGetCoinRollEffect"}));
            game.gainCoins(target, half ? Math.floor((i + 1) / 2) : i + 1, data.it);
            return true;
        });
    }
    return effects;
}

export function cancelAttackAndAttackAgain(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const p = data.next;
        if(p === undefined || p instanceof Player === false || !p.isEngagedInCombat)
            return false;
        game.entityHandler.endCombat();
        game.entityHandler.addAttackThisTurn(p, 1, data.it);
        return true;
    };
}

export function rollGainCoinsEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const effects: SyncEffectFunction[] = [];
        for (let i = 0; i < 6; i++) {
            effects.push((data: EffectData) => {
                if(data.issuer instanceof Player === false) throw new GameError("Issuer must be a player for rollGainCoinsEffect", toSerializedTranslation("error.behaviorError", { error: "Issuer must be a player for rollGainCoinsEffect"}));
                game.gainCoins(data.issuer, i + 1, data.it);
                return true;
            });
        }
        const dice = game.rollDice(data.issuer as Player, data.it);
        dice.attachEffect(effects, data.it, [], data.issuer);
        return true;
    };
}

export function targetGetLootRollEffect(game: Game, half: boolean = false): SyncEffectFunction[] {
    const effects: SyncEffectFunction[] = [];
    for (let i = 0; i < 6; i++) {
        effects.push((data: EffectData) => {
            const target = rollReceiver(data);
            if(!target) throw new GameError("No target for targetGetCoinRollEffect", toSerializedTranslation("error.behaviorError", { error: "No target for targetGetCoinRollEffect"}));
            game.loot(target, half ? Math.floor((i + 1) / 2) : i + 1);
            return true;
        });
    }
    return effects;
}

export function targetGetTreasureRollEffect(game: Game, half: boolean = false): SyncEffectFunction[] {
    const effects: SyncEffectFunction[] = [];
    for (let i = 0; i < 6; i++) {
        effects.push((data: EffectData) => {
            const target = rollReceiver(data);
            if(!target) throw new GameError("No target for targetGetCoinRollEffect", toSerializedTranslation("error.behaviorError", { error: "No target for targetGetCoinRollEffect"}));
            game.gainTreasure(target, half ? Math.floor((i + 1) / 2) : i + 1);
            return true;
        });
    }
    return effects;
}


export function loot1PutCardOnTopEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        game.loot(data.issuer, 1);
        const cardToPutBack = (await data.selectAndRecord(game, data.issuer, 1, 1, data.issuer.hand.cards, qq("pending.cardToPutOnTop"), data.serializedCardAndBox, true, false)).selected[0] as LootCard;
        const card = game.cardHandler.getCardFromHand(data.issuer, cardToPutBack);
        game.decks["loot"]!.addTopPosition(card);
        return true;
    };
}

export function healEffect(game: Game, amount: number): SyncEffectFunction {
    return (data: EffectData) => {
        // if (data.issuer instanceof Player === false) return false;
        game.entityHandler.heal(data.issuer, amount);
        return true;
    };
}

export function killAllXEffect(game: Game, x: "player" | "monster", excludeSelf: boolean = false): SyncEffectFunction {
    return (data: EffectData) => {
        // Players die in turn order from the controller (rules, Each): put on the stack in reverse.
        const set = x === "player" ? game.eachPlayerStackOrder(data.issuer) : game.monsters;
        for (const entity of set) {
            if(entity !== data.issuer || !excludeSelf) // "each player / monster dies": the game kills them (rules, Destroy and Kill)
                game.entityHandler.kill("game", entity, data.cardAndBox);
        }
        return true;
    };
}

export function eachPlayerRollsXTimesEffect(game: Game, nbRolls: number, nbTreasure: number, nbCoins: number): SyncEffectFunction {
    return (data: EffectData) => {
        const rolls:DiceRoll[] = [];

        const effect = (data: EffectData) => {
            const res = new Map<Player, number>();
            for (const roll of rolls) {
                const player = roll.issuer;
                if(!res.has(player))
                    res.set(player, 0);
                res.set(player, res.get(player)! + roll.value);
            }
            const maxRoll = Math.max(...res.values());
            const minRoll = Math.min(...res.values());

            for (const player of game.eachPlayerOrder(data.issuer)) {
                const total = res.get(player);
                if (total === undefined) continue;
                if(total === maxRoll)
                    game.gainTreasure(player, nbTreasure);
                game.gainCoins(player, nbCoins, data.it);
            }
            // Deaths resolve in turn order: put on the stack in reverse.
            for (const player of game.eachPlayerStackOrder(data.issuer))
                if(res.get(player) === minRoll)
                    game.entityHandler.kill("game", player, data.cardAndBox); // "dies": the game kills them
            return true;
        };
        passive.addPassiveEffectToStack(game, effect, data, "", data.visualEffectBox);
        for (const player of game.eachPlayerOrder(data.issuer))
            for (let i = 0; i < nbRolls; i++)
                rolls.push(game.rollDice(player, data.it));
        return true;
    };
}

export function killAllPlayer(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        for(const player of game.eachPlayerStackOrder(data.issuer))
            if(!player.isDead)
                game.entityHandler.kill(data.issuer, player, data.cardAndBox);
        return true;
    };
}

export function eachPlayerLosesCoinsEffect(game: Game, amount: number): SyncEffectFunction {
    return (data: EffectData) => {
        for (const player of game.eachPlayerOrder(data.issuer)) {
                game.loseCoins(player, amount, true, "effect");
        }
        return true;
    };
}

export function rerollItemEffect(game: Game, selectors: TargetsSelector[] = [], selectionOnResolve: boolean = false, anyNumber: boolean = false): AsyncEffectFunction {
    return async (data: EffectData) => {
        // Chosen as it resolves: the targets chosen on activation are left to the effects that follow it.
        let cards = selectionOnResolve === true ? [] : [data.next];
        if(selectionOnResolve === true)
        {
            // A monster controls no item to choose ("Each time you take damage, reroll an item you control" on a loot card
            // that ambushed: a monster now, "you" is the monster).
            if(data.issuer instanceof Player === false)
                return false;
            const options = selectors[0]!.selector(data.issuer, data.it);
            cards = (await data.selectAndRecord(game, data.issuer, anyNumber ? 0 : 1, anyNumber ? options.length : 1, options, 
                anyNumber ?
                qq("pending.anyNumberItemsToReroll") :
                qq("pending.itemToReroll"), data.serializedCardAndBox, true, true)).selected;
        }

        for (const card of cards) {
            if(card !== undefined && game.visibleItems.includes(card as ItemCard))
                game.cardHandler.reroll(card);
            else
                return false;
        }
        return true;
    };
}

export function healEachMonsterEffect(game: Game, amount: number): SyncEffectFunction {
    return (data: EffectData) => {
        for (const monster of game.monsters) {
            if(monster)
                game.entityHandler.heal(monster, amount);
        }
        return true;
    };
}

export function rerollItemTheyControlEffect(game: Game, youMayEffectHanging: boolean[]): AsyncEffectFunction {
    const includeZero = youMayEffectHanging[0]!;
    youMayEffectHanging[0] = false;
    return async (data: EffectData) => {
        let targetPlayer = data.next;
        // "Each time a player rolls a 3, put a monster … into discard. If you do, reroll an item they control.": the first
        // effect read on from its own target, past the roll: "they" is the player who rolled.
        if(!(targetPlayer instanceof Player) && !(targetPlayer instanceof DiceRoll))
            targetPlayer = data.targets.find(t => t instanceof DiceRoll);
        if(targetPlayer instanceof DiceRoll)
            targetPlayer = targetPlayer.issuer;
        if(!(targetPlayer instanceof Player))
            return false;
        if(!(data.issuer instanceof Player))
            throw new GameError("Issuer must be a player for rerollItemTheyControlEffect", toSerializedTranslation("error.behaviorError", { error: "Issuer must be a player for rerollItemTheyControlEffect"}));
        const selectionResult = await data.selectAndRecord(game, data.issuer, (includeZero ? 0 : 1), 1, targetPlayer.inPlay.filter(c => c.eternal === false), 
            includeZero ?
            qq("pending.canItemToReroll") :
            qq("pending.itemToReroll")
        , data.serializedCardAndBox, true, true);
        if(selectionResult.selected.length === 0)
            return false;
        const card = selectionResult.selected[0]!;
        if(card !== undefined)
            game.cardHandler.reroll(card);
        return true;
    };
}

export function flushShopEffect(game: Game, where: "bottom" | "discard" = "bottom"): SyncEffectFunction {
    return (data: EffectData) => {
        switch(where) {
            case "bottom":
                game.shop.flushToBottom();
                break;
            case "discard":
                game.shop.flush();
                break;
        }
        return true;
    };
}
export function flushRoomEffect(game: Game, where: "bottom" | "discard" = "bottom"): SyncEffectFunction {
    return (data: EffectData) => {
        if(game.rooms === undefined)
            return true;
        switch(where) {
            case "bottom":
                game.rooms.flushToBottom();
                break;
            case "discard":
                game.rooms.flush();
                break;
        }
        return true;
    };
}

export function playerGivesLootCardEffect(game: Game, reveal: boolean = false, addCardToTarget: boolean = false): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const targetPlayer = data.next as Player;
        if (targetPlayer.hand.length > 0) {
            const cardToSteal = (await data.selectAndRecord(game, targetPlayer, 1, 1, targetPlayer.hand.cards, qq("pending.lootCardToGive"), data.serializedCardAndBox, true, reveal)).selected[0] as LootCard;
            game.cardHandler.stealLootCard(data.issuer, targetPlayer, cardToSteal);
            if(addCardToTarget)
                data.addTarget(cardToSteal);
            if(reveal)
                await Promise.all(game.cardHandler.reveal([cardToSteal], data.serializedCardAndBox, game.players.filter(p => p !== targetPlayer)));
        }
        return true;
    };
}

export function revealTopCardsOfMonsterDeckEffect(
    game: Game,
    n: number
): AsyncEffectFunction {
    return async (data: EffectData) => {
        if(!(data.issuer instanceof Player))
            throw new GameError("revealTopCardsOfMonsterDeckEffect can only be applied to Players.", toSerializedTranslation("error.behaviorError", { error: "revealTopCardsOfMonsterDeckEffect can only be applied to Players."}));
        const monsterCards = game.decks.monster.takeTopToLook(n);
        data.recordSelection(monsterCards);
        const curses = monsterCards.filter(c => c.isCurse);
        const revealPromises = game.cardHandler.reveal(monsterCards, data.serializedCardAndBox, game.players, qq("pending.topMonsterDeckRevealed", {value: n}));

        for (const curse of curses) {
            const target = (await data.selectAndRecord(game, data.issuer, 1, 1, game.players, qq("pending.playerToGiveCurse", { card: curse.nameKey }), data.serializedCardAndBox, true, true)).selected[0] as Player;
            await game.cardHandler.addCurse(target, curse);
        }
        const nonCurseCards = monsterCards.filter(c => !c.isCurse);
        if(nonCurseCards.length === 0) {
            await Promise.all(revealPromises);
            return true;
        }
        const target = (await data.selectAndRecord(game, data.issuer, nonCurseCards.length, nonCurseCards.length, nonCurseCards, qq("pending.orderRestBottom"), data.serializedCardAndBox, false , false)).selected as MonsterCard[];
        for (let i = 0; i < target.length; i++) {
            game.cardHandler.addBottomPosition("monster", target[i]!);
        }
        await Promise.all(revealPromises);
        return true;
    };
}

export function putMonsterFromDiscardOnTopEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if(data.issuer instanceof Player === false) return false;
        if(game.decks["monster"]!.discard.filter((card) => card.isEvent === false).length === 0) return false;
        const monsterToPutBack = (await data.selectAndRecord(game, data.issuer, 1, 1, game.decks["monster"]!.discard.filter((card) => card.isEvent === false), qq("pending.monsterToPutOnTopOfMonsterDeck"), data.serializedCardAndBox, true, true)).selected[0] as MonsterCard;
        game.decks["monster"]!.remove(monsterToPutBack);
        game.decks["monster"]!.addTopPosition(monsterToPutBack);
        return true;
    };
}
export function putTopCardFromDiscardOnTopEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const cardToDraw = data.next as Card;
        if(!cardToDraw)
            throw new GameError("No card to draw for putTopCardFromDiscardOnTopEffect", toSerializedTranslation("error.behaviorError", { error: "No card to draw for putTopCardFromDiscardOnTopEffect"}));
        if(!cardToDraw.type)
            throw new GameError("Invalid card type for putTopCardFromDiscardOnTopEffect", toSerializedTranslation("error.behaviorError", { error: "Invalid card type for putTopCardFromDiscardOnTopEffect"}));
        const deckName = cardToDraw.type;
        if(!isDeckType(deckName)) 
            throw new GameError(`Invalid deck type: ${deckName}`, toSerializedTranslation("error.invalidDeckType", { deckType: deckName }));
        const deck = game.decks[deckName];
        if (!deck) {
            throw new GameError(`Deck ${deckName} does not exist.`, toSerializedTranslation("error.behaviorError", { error: `Deck ${deckName} does not exist.`}));
        }
        if (deck.discard.length === 0) {
            return false;
        }
        const card = deck.drawTopDiscard();
        if(card === null)
            return false;
        game.cardHandler.addTopPosition(deckName, card);
        return true;
    };
}

export function rechargeThisEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        // For an ability another card gained (Glitch with Forever Alone's "recharge this"), "this" is that card.
        game.cardHandler.recharge(holderOf(data) as ItemCard, data.it);
        return true;
    };
}
export function forceAttackMonsterDeckEffect(game: Game, times: number, type: "total" | "additional"): SyncEffectFunction {
    return (data: EffectData) => {
        // if(data.issuer instanceof Player === false) return false;
        const player = game.currentPlayer
        const additionalTimes = type === "additional" ? times : times - player.attackedIdsThisTurn.filter((id) => id === "topDeck").length;
        for (let i = 0; i < additionalTimes; i++) {
            game.entityHandler.playerMustAttack(player as Player, "topDeck", data.it, false);
        }
        return true;
    };
}
export function forceAttackThisEffect(game: Game, times: number, type: "total" | "additional"): SyncEffectFunction {
    return (data: EffectData) => {
        if(data.it.entity instanceof Entity === false) return false;
        const player = game.currentPlayer
        const additionalTimes = type === "additional" ? times : times - player.attackedIdsThisTurn.filter((id) => id === "topDeck").length;
        for (let i = 0; i < additionalTimes; i++) {
            game.entityHandler.playerMustAttack(player as Player, [data.it.entity], data.it, false);
        }
        return true;
    };
}

export function cancelAtIndexEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        game.cancelAt(data.next as number);
        return true;
    };
}

export function playerWithCharaNamedLootX(game: Game, name: string, nbLoots: number): SyncEffectFunction {
    return (data: EffectData) => {
        for(const player of game.eachPlayerOrder(data.issuer))
            if(player.character.name === name)
                game.loot(player, nbLoots, "other");
        return true;
    };
}

export function voteOnFirstDeath(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let triggeredThisTurn = false;
        let offTurnStart: (() => void) | null = game.emitter.on("on:turn:start", () => {
            triggeredThisTurn = false;
        });
        data.it.cleaners.push(() => {
            offTurnStart?.();
            offTurnStart = null;
        });
        // No timing given: before the death penalty (rules, Player Death).
        passive.onAnyEventEffect("on:death:before-penalty", [voteToKillPlayers(game, 1, true)], game, "", (ef: EffectData, eventData: OnDeathBeforePenaltyData) => {
            // Only player deaths count (monsters emit this event too), and only the first one each turn.
            if (!(eventData.eventIssuer instanceof Player) || triggeredThisTurn) return false;
            triggeredThisTurn = true;
            return true;
        })(data);
        return true;
    };
}

export function voteToKillPlayers(game: Game, nbVotes: number, onlyLivingPlayersVote: boolean): AsyncEffectFunction {
    return async (data: EffectData) => {
        const { winners } = await vote(game, data, {
            voters: game.players.filter(p => !p.isDead || !onlyLivingPlayersVote),
            options: game.players.filter(p => !p.isDead),
            votesPerVoter: nbVotes,
            description: qq("pending.whoIsImpostor"),
        });
        for (const player of winners) {
            // The kill comes from the monster (or, for an event without an entity, from no other player).
            game.entityHandler.kill(data.it.entity ?? player, player, data.cardAndBox);
        }
        return true;
    };
}

// deal 1 damage to each other player.
/** @param byGame "each other player takes x damage": dealt by the game (rules, Damage). */
export function dealDamageToEachOtherPlayerEffect(game: Game, dmg: number, byGame: boolean = false): SyncEffectFunction {
    return (data: EffectData) => {
        for (const player of game.eachPlayerStackOrder(data.issuer)) {
            if (player !== data.issuer) {
                game.entityHandler.dealDamage(byGame ? "game" : data.issuer, player, data.cardAndBox, dmg);
            }
        }
        return true;
    };
}

export function dealDamageToAPlayerEffect(game: Game, dmg: number, canTargetSelf: boolean=false, issuerIsCurrentPlayer: boolean=false): AsyncEffectFunction {
    return async (data: EffectData) => {
        const issuer = issuerIsCurrentPlayer ? game.currentPlayer : data.issuer;
        if (issuer instanceof Player === false) return false;
        const target = (await data.selectAndRecord(game, issuer, 1, 1, game.players.filter((p) => (canTargetSelf ? true : p !== issuer)), qq("pending.anotherPlayerToDealDamageTo"), data.serializedCardAndBox, true, true)).selected[0] as Player;
        game.entityHandler.dealDamage(issuer, target, data.cardAndBox, dmg);
        return true;
    };
}

export function removeHalfCountersEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        for(const counter of data.it.counters.counterOwned) {
            const val = -Math.floor(data.it.counters.value(counter) / 2);
            game.cardHandler.addToCounter(data.issuer, data.it, counter, val);
        }
        return true;
    };
}

export function addInPlayEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        // console.log("adding in play loot card from effect:", data.it.name);
        // game.cardHandler.addInPlay(data.issuer, data.it);
        return true;
    };
}

export function throwEffect(game: Game, s: string): AsyncEffectFunction {
    return (data: EffectData) => {
        throw new GameError(`Function not parsed correctly: ${s}`, toSerializedTranslation("error.parsingError", { error: `Function not parsed correctly: ${s}`}));
    };
}

export function putAnyNumberFromDiscardOnTopEffect(deckName: DeckType, game: Game, condition: (card: Card) => boolean): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const deck: Deck<Card> = game.decks[deckName];
        if (!deck) {
            throw new GameError(`Deck ${deckName} does not exist.`, toSerializedTranslation("error.behaviorError", { error: `Deck ${deckName} does not exist.`}));
        }
        const maxToPutBack = deck.discard.length;
        const selectionResult = await data.selectAndRecord(game, data.issuer, 0, maxToPutBack, deck.discard.filter(condition), qq("pending.cardsToPutBackOnTopOfDeck"), data.serializedCardAndBox, false, false);
        for (let i = 0; i < selectionResult.selected.length; i++) {
            const card = selectionResult.selected[i]!;
            assertCardMatchesDeck(deckName, card);
            deck.remove(card);
            deck.addTopPosition(card);
        }
        return true;
    };
}

export function addXtoThatDamageEffect(game: Game, x: number): SyncEffectFunction {
    return (data: EffectData) => {
        const val = data.next as number[];
        if(val === null || val === undefined || val.length !== 1) return false;
        if(val[0]! <= 0) return false; // prevented damage stays prevented
        val[0]! += x;
        return true;
    };
}

export function lootCardsEffect(game: Game, nbCards: number, issuerType: "issuer" | "current" = "issuer"): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const issuer = issuerType === "issuer" ? data.issuer : game.currentPlayer;
        game.loot(issuer, nbCards);
        return true;
    };
}

export function combineEffectFunctions(effects: EffectFunction[], stopAfterFalse: boolean=false): AsyncEffectFunction {
    return async (data: EffectData) => {
        let result = true;
        for (const effect of effects) {
            result = await effect(data) && result;
            if (stopAfterFalse && !result) break;
        }
        return result;
    };
}

export function activePlayerChoosePlayerIfThisWouldDieEffect(game: Game, lootCards: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        const issuer = game.currentPlayer;
        const replacementPlayer = (await data.selectAndRecord(game, issuer, 1, 1, game.players.filter(p => p !== issuer), qq("selector.player"), data.serializedCardAndBox, true, true)).selected[0] as Player;
        if(replacementPlayer instanceof Player === false) return false;
        let onWouldDeath: (() => void) | null = null;
        let onTurnEnd: (() => void) | null = null;
        
        onWouldDeath = game.emitter.on("on:death:would-death", (eventData) => {
            // "this" is the monster, not the trigger's issuer (the active player).
            const self = data.it.entity;
            if(!self || eventData.eventIssuer !== self) return false;
            passive.addReplacement(game, eventData, data, () => {
                game.entityHandler.preventDeath(self);
                if(self.isEngagedInCombat)
                    game.entityHandler.endCombat();
                game.entityHandler.kill(self, replacementPlayer, data.cardAndBox);
                game.entityHandler.heal(self, "full");
                game.loot(issuer, lootCards);
                return true;
            });
            return true;
        });

        const clean = (): void => {
            onWouldDeath?.();
            onTurnEnd?.();
            onWouldDeath = null;
            onTurnEnd = null;
        };
        // "This turn" lasts through the end phase (a monster can die from an end of turn effect). Over, its cleaner goes
        // too: one would be left on the card each time this resolved.
        onTurnEnd = game.emitter.on("till:turn:end", () => {
            clean();
            data.it.removeCleaner(clean);
            return true;
        });
        data.it.cleaners.push(clean);
        return true;
    };
}

export function combineSyncEffectFunctions(effects: SyncEffectFunction[]): SyncEffectFunction {
    return (data: EffectData) => {
        let result = true;
        for (const effect of effects) {
            result = effect(data) && result;
        }
        return result;
    };
}

export function rechargeCharaEffect(game: Game, youMayEffectHanging: [false]): SyncEffectFunction
export function rechargeCharaEffect(game: Game, youMayEffectHanging: boolean[]): SyncEffectFunction
export function rechargeCharaEffect(game: Game, youMayEffectHanging: boolean[]): EffectFunction {
    const youMay = youMayEffectHanging[0];
    youMayEffectHanging[0] = false;
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        if (data.issuer.character.charged === false) {
            const shouldRecharge = !youMay ||
                (await data.selectAndRecord(game, data.issuer, 0, 1, [data.issuer.character], qq("pending.canRechargeChara"), data.serializedCardAndBox, true, true, false)).selected.length > 0
                
            if (shouldRecharge)
                game.cardHandler.recharge(data.issuer.character, data.it);
        }
        return true;
    };
}

export function removeCounterAndDamageIfAboveX(game: Game, toRemove: number, damage: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        if(data.it.counters.value("normal") >= toRemove) {
            game.cardHandler.addToCounter(data.issuer, data.it, "normal", -data.it.counters.value("normal"));
            const damageTarget = (await data.selectAndRecord(game, data.issuer, 1, 1, game.playersAndMonsters, qq("pending.playerToDealDamageTo"), data.serializedCardAndBox, true, true)).selected[0] as Player;
            game.entityHandler.dealDamage(data.issuer, damageTarget, data.cardAndBox, damage);
        }
        return true;
    }
}

export function doubleCoinTarget(game:Game): SyncEffectFunction {
    return (data: EffectData) => {
        const target = data.next;
        if(target instanceof Player === false) return false;
        game.gainCoins(target, target.coins, data.it);
        return true;
    }
}

export function lootForEachPlayerDiedThisTurnEffect(game:Game, x: number): SyncEffectFunction {
    return (data: EffectData) => {
        if(data.issuer instanceof Player === false) return false;
        const playersWhoDied = game.players.filter(p => p.isDead).length;
        game.cardHandler.loot(data.issuer, x * playersWhoDied, "other");
        return true;
    }
}

export function loseAllCoinTarget(game:Game): SyncEffectFunction {
    return (data: EffectData) => {
        const target = data.next;
        if(target instanceof Player === false) return false;
        game.loseCoins(target, target.coins, true, "effect");
        return true;
    }
}

export function rechargeUpToXItems(game: Game, x: number, type: "youControl" | "any", youMayEffectHanging: boolean[]): AsyncEffectFunction {
    youMayEffectHanging[0]! = false;
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const possible = type === "youControl" ? data.issuer.inPlay : game.players.flatMap(p => p.inPlay);
        // Chosen as it resolves: the targets left are those of what follows ("…, then change the result of a dice roll").
        const itemsToRecharge = (await data.selectAndRecord(game, data.issuer, 0, x,possible, qq("selector.rechargeableItems"), data.serializedCardAndBox, false, true, true)).selected;
        for (const item of itemsToRecharge) {
            game.cardHandler.recharge(item, data.it);
        }
        return true;
    };
}

export function rechargeUpToXOtherItemsEffect(game: Game, x: number): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;

        const itemsToRecharge = data.takeUpTo(x, (t): t is ItemCard => t instanceof ItemCard)
            .filter(item => game.visibleItems.includes(item) && item !== data.it);
        for (const item of itemsToRecharge) {
            game.cardHandler.recharge(item, data.it);
        }
        return true;
    };
}

export function obtainRollResults(s: string): string[] {
    s = s.split("roll-")[1]!.trim();
    const lines: string[] = s.split("\n");
    const results: string[] = new Array<string>(6).fill("");
    // "Do all of the above" is the effects of the lines above it, read per line: Magic Marker can make two lines share a
    // result (I Am Error's "5" made "6", or its "6" made "5"), and that result is then both effects.
    const effectsAbove: string[] = [];
    for (let line of lines) {
        line = line.trim();
        if (line.length > 0) {
            const range = line[1] === '-';
            let effect = line.substring(range ? 4 : 3).trim();
            if (effect === "do all of the above.")
                effect = effectsAbove.join(", then ");
            else
                effectsAbove.push(effect);
            const minVal = range ? Math.min(Number(line[0]), Number(line[2])) : Number(line[0]);
            const maxVal = range ? Math.max(Number(line[0]), Number(line[2])) : Number(line[0]);
            for (let i = minVal; i <= maxVal; i++) {
                results[i - 1] = results[i - 1] === "" ? effect : results[i - 1] + ", then " + effect;
            }
        }
    }
    return results;
}

export function putOnTopOfMonsterDeckOnRollEffect(game: Game, rolls: number[]): SyncEffectFunction {
    return (data: EffectData) => {
        if(!(data.it instanceof MonsterCard))
            throw new GameError("putOnTopOfMonsterDeckOnRollEffect can only be applied to monster cards.", toSerializedTranslation("error.behaviorError", { error: "putOnTopOfMonsterDeckOnRollEffect can only be applied to monster cards."}));
        const roll = game.rollDice(game.currentPlayer as Player, data.it);
        roll.attachEffect([1,2,3,4,5,6].map(n => (data:EffectData): boolean => {
            if(!(data.it instanceof MonsterCard))
                throw new GameError("putOnTopOfMonsterDeckOnRollEffect can only be applied to monster cards.", toSerializedTranslation("error.behaviorError", { error: "putOnTopOfMonsterDeckOnRollEffect can only be applied to monster cards."}));
            // Missed: it stays where it is, and goes on as usual (an event to discard, a dead monster to its soul or discard).
            if(!rolls.includes(n)) return false;
            const it = data.it;
            // An item or a curse now (e.g. "When this enters play, it becomes an item"): not a card of the monster deck.
            if (it.heldBy("inplay", "curse")) return false;
            game.encounters.removeFromSlot(it);
            data.it.afterEffect = "handled"; // set once rolled: if the roll is cancelled, the card goes to the discard or a soul as usual
            if(it.isIn("discard", game.decks.monster)) {
                game.encounters.obtainCardFromDiscard(it.slug, it.globalId);
            }
            // Taken from wherever else it is, so it is on top once: already in the monster deck ("Put this in the monster
            // deck 1 cards from the top. If you do, … rolls- 2 or 3: Put this on top", or put on top by the same ability
            // triggered twice), or a soul ("This becomes a soul. Gain it. If you do, roll- …: Put this on top …").
            if (it.isIn("deck", game.decks.monster)) game.decks.monster.remove(it); // (not getCard: an emptied deck would take its discard in)
            const soulOwner = it.heldBy("soul");
            if (soulOwner !== undefined) game.cardHandler.removeSoul(soulOwner, it);
            game.decks.monster.addTopPosition(it);
            return true;
        }), data.it, []);
        return true;
    };
}


export function rollAndGainXTimesResultEffect(game: Game, mult: number): SyncParsedEffect {
    return {
        effectFunction: (data: EffectData): boolean => {
            if (data.issuer instanceof Player === false) return false;
            const roll = game.rollDice(data.issuer, data.it);
            roll.attachEffect([1,2,3,4,5,6].map((value) => (data: EffectData): boolean => {
                if (data.issuer instanceof Player === false) return false;
                game.gainCoins(data.issuer, value * mult, data.it);
                return true;
            }), data.it, data.targets, data.issuer);
            return true;
        }, targetSelectors: []
    };
}

export function rollAndDestroyIfLessThanCounters(game: Game): SyncParsedEffect {
    return {
        effectFunction: (data: EffectData): boolean => {
            if (data.issuer instanceof Player === false) return false;
            const roll = game.rollDice(data.issuer, data.it);
            roll.attachEffect([1,2,3,4,5,6].map((value) => (data: EffectData): boolean => {
            if(value < (data.it.counters.value("normal") || 0)) {
                if (data.issuer instanceof Player === false) return false;
                const itemsToDestroy = [data.it, ...data.issuer.inPlay.filter(c => c !== data.it && c.eternal === false)];
                return game.cardHandler.destroyCardsOrSouls(itemsToDestroy);
            }
            return true;
        }), data.it, data.targets, data.issuer);
            return true;
        }, targetSelectors: []
    };
}

export function preventDeathEndTurnEffect(game: Game): EffectFunction {
    return async (data: EffectData) => {
        if(data.issuer instanceof Player === false) return false;
        game.entityHandler.preventDeath(data.issuer);
        if (game.currentPlayer === data.issuer) {
            return endTurnAndResetStackEffect(game)(data);
        }
        return true;
    };
}

/** Cost "remove x or more counters from this": the number removed is recorded for the effect. */
export function removeXOrMoreCountersEffect(game: Game, min: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        if(data.issuer instanceof Player === false) return false;
        const counters = data.it.counters.value("normal");
        if(counters < min) return false;
        const possibilities = Array.from({ length: counters - min + 1 }, (_, i) => min + i);
        const removed = (await data.selectAndRecord(game, data.issuer, 1, 1, possibilities,
            qq("pending.howManyCountersToRemove", { value: min }), data.serializedCardAndBox, true, true)).selected[0];
        if(removed === undefined) return false;
        game.cardHandler.addToCounter(data.issuer, data.it, "normal", -removed);
        data.addTarget(removed);
        return true;
    };
}

/** Jar of Flies, after its cost: reads the number of counters removed (none when the ability is copied). */
export function lootOrDamageByCountersRemovedEffect(game: Game, lootAmount: number, counterThreshold: number, damageAmount: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        if(data.issuer instanceof Player === false) return false;
        const removed: number = data.next ?? 0;
        if(removed < counterThreshold) {
            game.loot(data.issuer, lootAmount);
            return true;
        }
        const target = (await data.selectAndRecord(game, data.issuer, 1, 1, game.monsters, qq("pending.monsterToDealDamageTo"), data.serializedCardAndBox, true, true)).selected[0];
        if(!target) return false;
        game.entityHandler.dealDamage(data.issuer, target, data.cardAndBox, damageAmount);
        return true;
    };
}

export function halfLootAndCoinsAndGiveItemEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if(data.issuer instanceof Player === false) return false;
        const target = data.next as Player;
        if(!target || !(target instanceof Player))
            throw new GameError("No target player for halfLootAndCoinsAndGiveItemEffect", toSerializedTranslation("error.behaviorError", { error: "No target player for halfLootAndCoinsAndGiveItemEffect"}));
        const coinsToLose = Math.floor(target.coins / 2);
        game.forceGiveCoins(target, data.issuer, coinsToLose, data.it);

        const lootToLose = Math.floor(target.hand.length / 2);
        const loots = (await data.selectAndRecord(game, target, lootToLose, lootToLose, target.hand.cards,
            lootToLose > 1 ?
            qq("pending.lootCardsToGiveTo", { value: lootToLose, player: data.issuer.id }) :
            qq("pending.lootCardToGiveTo", { player: data.issuer.id }), data.serializedCardAndBox, true, false)).selected as LootCard[];
        for(const loot of loots)
            game.cardHandler.giveCard(target, data.issuer, loot);
        
        const treasure = (await data.selectAndRecord(game, target, 1, 1, target.inPlay.filter(c => c.eternal === false), qq("pending.treasureToGive", { player: data.issuer.id }), data.serializedCardAndBox, true, true)).selected[0] as TreasureCard;
        if(treasure === undefined) return false;
        game.cardHandler.give(target, data.issuer, treasure);

        return true;
    };
}

export function preventDeathHealFullCancelAttackEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if(data.issuer instanceof Player === false) return false;
        game.entityHandler.preventDeath(data.issuer);
        game.entityHandler.heal(data.issuer, data.issuer.healthPoints);
        game.entityHandler.endCombat();
        return true;
    };
}

/** "Roll- deal damage to them equal to the result" (dealt by you), or "they take damage equal to the result" (byGame). */
export function dealRollDamageEffect(s: string, game: Game, byGame: boolean = false): SyncParsedEffect {
    return {
        effectFunction: (data: EffectData): boolean => {
            if (data.issuer instanceof Player === false) return false;
            let target = data.next as Entity;
            // None, or not a player or a monster ("The first time you would gain ¢ …, you may roll- Deal damage to them
            // equal to the result": the trigger's coins): you.
            if (!(target instanceof Entity))
                target = data.issuer;
            const roll = game.rollDice(data.issuer, data.it);
            roll.attachEffect([...Array(6).keys()].map((i) =>
                (data: EffectData): boolean => {
                    game.entityHandler.dealDamage(byGame ? "game" : data.issuer, data.next as Entity, data.cardAndBox, i + 1);
                    return true;
                }), data.it, [target]);
            return true;
        },
        targetSelectors: [] // Special roll damage handling
    };
}


export function takeDamageGainCoinsEffect(s: string, damage: number, coins: number, game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const life_before = data.issuer.currentHealthPoints;

        const callback = (data: EffectData): boolean => {
            if (data.issuer instanceof Player === false) return false;
            const damageInstance: DamageOnStack = data.next;
            if (damageInstance.damage[0]! >= damage!) {
                game.gainCoins(data.issuer, coins!, data.it);
                return true;
            }
            return false;
        }
        game.entityHandler.takeDamage(data.issuer, data.cardAndBox, damage, callback);
        return true;
    };
}

export function dataNextIsIssuerEffect(game: Game, effects: EffectFunction[]): AsyncEffectFunction {
    return async (data: EffectData) => {
        const issuer = data.next;
        if(issuer instanceof Player === false) return false;
        let result = true;
        for(const effect of effects) {
            result = result && await effect(new EffectData(data.it, () => issuer as Player, data.targets, data.visualEffectBox));
        }
        return result; 
    };
}

export function killTargetEffect(game: Game, selectors: TargetsSelector[] = [], selectionOnResolve: boolean = false, issuerIsCurrentPlayer=false): AsyncEffectFunction {
    return async (data: EffectData) => {
        const issuer = issuerIsCurrentPlayer ? game.currentPlayer : data.issuer;
        if(selectionOnResolve && selectors.length > 0) {
            if(issuer instanceof Player === false) 
                throw new GameError("Issuer should be a player to select target for killTargetEffect.", toSerializedTranslation("error.behaviorError", { error: "Issuer should be a player to select target for killTargetEffect."}));
            const target = await data.selectAndRecord(game, issuer as Player, 1, 1, selectors[0]!.selector(issuer, data.it), qq("pending.targetToKill"), data.serializedCardAndBox, true, true);
            if(target.selected.length === 0) return false;
            game.entityHandler.kill(issuer, target.selected[0] as Entity, data.cardAndBox);
            return true;
        }
        let target = data.next;
        if (target instanceof DiceRoll) target = target.issuer; // "that player": who rolled
        if (!(target instanceof Entity)) return false; // no one to kill (e.g. "give an item to another player, then that player dies" gave none)
        game.entityHandler.kill(issuer, target, data.cardAndBox);
        return true;
    };
}

export function makePlayerPutRandomLootUnderThisEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if(data.issuer instanceof Player === false) return false;
        const target = data.next as Player;
        if(target instanceof Player === false) return false;
        if(target.hand.length === 0) return false;
        const randomIndex = Math.floor(game.random() * target.hand.length);
        const lootToPutUnder = target.hand.cards[randomIndex] as LootCard;
        game.cardHandler.removeCardFromHand(target, lootToPutUnder);
        game.cardHandler.putXUnderY(data.it, lootToPutUnder);
        const copy = game.cardHandler.copyCard(lootToPutUnder) as LootCard;
        const removeFunction = game.cardHandler.addFreeCard(data.issuer, copy, data.it);
        let offEndTurn: (() => void) | null = null;
        offEndTurn = game.emitter.on("till:turn:end", () => {
            removeFunction();
            offEndTurn?.();
            offEndTurn = null;
        });
        return true;
    };
}

export function makePlayerLoseAllAbilitiesExceptEternalEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const target = data.next as Player;
        if(!(target instanceof Player))
            throw new GameError("makePlayerLoseAllAbilitiesExceptEternalEffect can only be applied to Players.", toSerializedTranslation("error.behaviorError", {error: "makePlayerLoseAllAbilitiesExceptEternalEffect can only be applied to Players."}));

        const regains: (() => void)[] = [];
        const unnames: (() => void)[] = [];
        target.changeName(qq("name.cow"), data.it);
        regains.push(target.character.loseAllAbilities());

        // "except eternal": eternal items are trash too, but keep being eternal.
        const trash = (item: ItemCard): void => {
            const regain = item.loseAllAbilities();
            item.changeName("Trash", data.it);
            const unname = () => item.removeName(data.it);
            regains.push(regain);
            unnames.push(unname);
            // Also when the item leaves play; a change of control keeps it, like the loss of its abilities.
            item.pushCopyCleaner(unname);
        };
        for(const item of target.inPlay)
            trash(item);

        // Items gained during the effect are controlled by the target too.
        const offEnterPlay = game.emitter.on("on:enter:play:after", ({ eventIssuer, card }) => {
            if(eventIssuer === target && card instanceof ItemCard)
                trash(card);
        });
        const offStartTurn = game.emitter.on("on:turn:start", ({ eventIssuer }) => {
            if(eventIssuer !== target) return;
            offEnterPlay();
            offStartTurn();
            target.removeName(data.it);
            // Every name first: an ability regained checks the names of the others (Cube Of Meat: "while you control
            // another item named Cube Of Meat").
            for(const unname of unnames)
                unname();
            for(const regain of regains)
                regain();
        });
        return true;
    };
}

export function revealTopLootDeckAndEachPlayerMayPlayFreeCopyEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        const target = game.decks.loot.cards[0] as LootCard;
        if(target === undefined) return false;
        
        await data.selectMultipleAndRecord(game, game.players.filter(p => p !== data.issuer).map(p => ({
            player: p,
            min: 0,
            max: 0,
            options: [target],
            reason: data.serializedCardAndBox,
            description: qq("pending.cardRevealedFromDeck", {deck: qq("startStep.gameParams.decks.loot")}),
            canUseOnBoardSelection: false,
        })));
        if(target.trinket || target.effectOutcomes.some(outcome => outcome.includes("Ambush")))
            return false;
        for(const player of game.eachPlayerOrder(data.issuer)) {
            const copy = game.cardHandler.copyCard(target) as LootCard;
            // A player who can't play it (can't play loot now, e.g. Shadow of Famine, or no legal target) or declines doesn't play the copy.
            // Nor can anyone while replacement effects wait to be ordered (this card's own discards may have made some):
            // nothing goes above them.
            if(!player.canIUseLootThisTurn || game.isGameOver || game.assert.noReplacementsToOrder(false) !== true
                || TargetBuilder.validTargetExists(game, player, copy, "tap") !== true) continue;
            const playCopy = await data.selectAndRecord(game, player, 0, 1, [target], qq("pending.playFreeCopyOfCard", {card: translationKeyFromCardSlug(target.slug)}), data.serializedCardAndBox, true, true);
            if(playCopy.selected.length === 0) continue;
            const targetTargets = await TargetBuilder.buildTargetsOnResolve(game, player, copy, "tap");
            game.cardHandler.addFreeCard(player, copy, data.it);
            await game.actions.playCard(player, player.hand.playableCards.length - 1, targetTargets);
        }
        return true;
    };
}

/**
 * choose a non-active player. 
 * the next time the active player declares an attack this turn, 
 * the chosen player must make an attack roll after each attack roll the active player makes for the attack. 
 * if that monster dies this attack, the chosen player also gains the rewards.
 */
export function nonActivePlayerHelpFight(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        // The chosen player is read now: what follows reads its own targets ("If you do, choose a player. …").
        const helper = data.next;
        if (!(helper instanceof Player))
            return false;
        let offDeclareAttack: (() => void) | null = null;
        let offEndTurn: (() => void) | null = null;
        let offDeath: (() => void) | null = null;
        let offAttackRoll: (() => void) | null = null;
        let offCombatEnd: (() => void) | null = null;
        let attackedEntity: Entity | null = null;
        const cleanup = (): void => {
            offDeclareAttack?.();
            offDeclareAttack = null;
            offEndTurn?.();
            offEndTurn = null;
            offDeath?.();
            offDeath = null;
            offAttackRoll?.();
            offAttackRoll = null;
            offCombatEnd?.();
            offCombatEnd = null;
        };
        offDeclareAttack = game.emitter.on("on:attack:declared", (eventData: OnAttackDeclaredData) => {
            const newData = new EffectData(data.it, () => helper, [], data.visualEffectBox);
            room.makeAnAttackRollAfterEachAttackRollEffect(game)(newData);

            // Record the monster attacked by the active player (also covers top-deck attacks).
            offAttackRoll = game.emitter.on("on:attack:roll", (rollData: OnRollData) => {
                if (attackedEntity !== null || rollData.eventIssuer !== game.currentPlayer) return;
                attackedEntity = rollData.dice.attackTarget;
            });
            // If that monster dies this attack, regardless of whose roll killed it, the helper also gains the rewards.
            offDeath = game.emitter.on("on:death:monster", (eventData: OnDeathMonsterData) => {
                const { eventIssuer, target } = eventData;
                if (!(eventIssuer instanceof Monster) || attackedEntity === null || eventIssuer !== attackedEntity) return;
                
                // Add all effects as a single stack element
                const effect = async (effectData: EffectData): Promise<boolean> => {
                    // "other": the helper already gained any "each player gains" reward.
                    await game.entityHandler.entityRewards(eventIssuer, helper, false, "other");
                    return true;
                };
                passive.addPassiveEffectToStack(game, effect, data, `${helper.id} also gains rewards from killing ${target === "game" ? "it" : target.id}.`);
                cleanup();
            });
            // resolveDeath marks the monster dead before ending combat, so a dead monster is handled by offDeath.
            offCombatEnd = game.emitter.on("on:combat:end", () => {
                if (attackedEntity !== null && attackedEntity.isDead) return;
                cleanup();
            });
            offDeclareAttack?.();
            offDeclareAttack = null;
            return true;
        });
        // Backstop: never outlive the turn.
        offEndTurn = game.emitter.on("on:turn:start", () => {
            cleanup();
        });
        return true;
    };
}

export function issuerSkipNextTurnEffect(game: Game, issuerIsCurrentPlayer: boolean = false): SyncEffectFunction {
    return (data: EffectData) => {
        const issuer = issuerIsCurrentPlayer ? game.currentPlayer : data.issuer;
        if(issuer instanceof Player === false) 
            return false;
        game.playerSkipNextTurn(issuer);
        return true;
    };
}


export function revealHandAndAddFreeCopyEffect(game: Game, issuerIsCurrentPlayer: boolean = false): AsyncEffectFunction {
    return async (data: EffectData) => {
        const target = data.next as Player;
        const issuer = issuerIsCurrentPlayer ? game.currentPlayer : data.issuer;
        if(issuer instanceof Player === false) 
            return false;
        // The hand is revealed to every other player; the issuer chooses once they have seen it, while the others may still look at it.
        const viewers = game.players.filter(p => p !== target);
        const revealPromises = game.cardHandler.reveal(target.hand.cards, data.serializedCardAndBox, viewers);
        if(viewers.includes(issuer))
            await revealPromises[viewers.indexOf(issuer)];
        const possibleCards = target.hand.cards.filter(c => c instanceof LootCard && !c.trinket && !c.effectOutcomes.some(outcome => outcome.includes("Ambush")));
        const selectedCard = possibleCards.length === 0 ? undefined
            : (await data.selectAndRecord(game, issuer, 1, 1, possibleCards, qq("pending.freeCopyOfCard"), data.serializedCardAndBox, true, true)).selected[0] as LootCard;
        await Promise.all(revealPromises);
        if(!selectedCard) return false;
        const copy = game.cardHandler.copyCard(selectedCard) as LootCard;
        const removeFunction = game.cardHandler.addFreeCard(issuer, copy, data.it);
        let offEndTurn: (() => void) | null = null;
        offEndTurn = game.emitter.on("till:turn:end", () => {
            removeFunction();
            offEndTurn?.();
            offEndTurn = null;
        });
        return true;
    };
}

/** Rounds in a row without any change after which a "repeat this process" effect stops (prevention may be random, so not only 1). */
const MAX_UNCHANGED_ROUNDS = 3;

export function eachPlayerMayDiscardOrTakeDamageEffect(game: Game, damage: number, repeatUntil: number, previousState: string | null = null, unchangedRounds: number = 0): AsyncEffectFunction {

    return async (data: EffectData) => {
        // Check before each round (the previous round's damage has resolved by now), so no round runs with too few players left.
        if(game.players.filter(p => !p.isDead).length <= repeatUntil)
            return true;
        // Stop if rounds keep changing nothing (e.g. players without cards whose damage is prevented), or this would never end.
        const state = game.players.map(p => `${p.isDead}:${p.currentHealthPoints}:${p.hand.cards.length}`).join(",");
        unchangedRounds = state === previousState ? unchangedRounds + 1 : 0;
        if(unchangedRounds >= MAX_UNCHANGED_ROUNDS)
            return true;
        passive.addPassiveEffectToStack(game, eachPlayerMayDiscardOrTakeDamageEffect(game, damage, repeatUntil, state, unchangedRounds), data, `Each player may discard a card or take ${damage} damage until there are ${repeatUntil} players left alive.`);
        let choices = [];
        for (const player of game.eachPlayerOrder(data.issuer)) {
            if (player.isDead) continue;
            choices.push(
                {
                    player: player,
                    promise: data.selectAndRecord(game, player, 0, 1, player.hand.cards, qq("pending.lootCardToDiscard"), data.serializedCardAndBox, true, true)
                });
        }
        await Promise.all(choices.map(async (c) => c.promise));
        // Damage resolves in turn order: put on the stack in reverse.
        for (const { player, promise } of choices.toReversed()) {
            if ((await promise).selected.length === 0) {
                game.entityHandler.takeDamage(player, {card: data.cardAndBox.card, visualEffectBox: null as any}, damage);
            }else{
                game.cardHandler.discardFromHandAtIndex(player, player.hand.cards.indexOf((await promise).selected[0] as LootCard));
            }
        }
        return true;
    };
}

export function deathTargetEffect(game: Game, sets: ("player" | "monster")[][] = [], alivePlayersOnly: boolean = false): AsyncEffectFunction {
    return async (data: EffectData) => {
        const selectionOnResolve = sets.length > 0;
        if(selectionOnResolve === false){    
            const target = data.next as Entity;
            if(!target) 
                throw new GameError("No target for deathTargetEffect", toSerializedTranslation("error.behaviorError", { error: "No target for deathTargetEffect"}));
            game.entityHandler.death(data.next, data.issuer,data.cardAndBox);
        }
        else{
            const issuer = data.issuer instanceof Player ? data.issuer : game.currentPlayer;
            for (const setText of sets){
                const set = [];
                if(setText.includes("player")) set.push(...game.players.filter((p) => !alivePlayersOnly || p.isDead === false));
                if(setText.includes("monster")) set.push(...game.monsters.filter((m) => m.isDead === false));
                const target = await data.selectAndRecord(game, issuer as Player, 1, 1, set, qq("pending.targetToKill"), data.serializedCardAndBox, true, true);
                if(target.selected.length === 0) return false;
                game.entityHandler.death(target.selected[0] as Entity, "game", data.cardAndBox); // "that player dies": the game kills them
            }
            return true;
        }
        
        return true;
    };
}

export function dieEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        game.entityHandler.death(data.issuer, "game", data.cardAndBox); // "you die": the game kills you
        return true;
    };
}

export function gainTreasuresEffect(game: Game, amount: number, issuerType: "issuer" | "next" = "issuer"): SyncEffectFunction {
    return (data: EffectData) => {
        const issuer = issuerType === "issuer" ? data.issuer : data.next;
        if (issuer instanceof Player === false) return false;
        game.gainTreasure(issuer, amount);
        return true;
    };
}

export function payHealthEffect(game: Game, amount: number): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer.currentHealthPoints < amount) return false;
        return game.entityHandler.healthLoss(data.issuer, data.issuer,data.cardAndBox, amount, true, false);
    };
}

export function payCoinsEffect(game: Game, amount: number): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        return game.loseCoins(data.issuer, amount, false, "paiement") >= 0;
    };
}

export function putCountersBasedOnLootCardsInHandEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const countersToAdd = data.issuer.hand.length;
        game.cardHandler.addToCounter(data.issuer, data.it, "normal", countersToAdd);
        return true;
    };
}

export function conditionalLootBasedOnCountersEffect(game: Game, amountToLoot: number): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const counters = data.it.counters.value("normal") || 0;
        if(counters > data.issuer.hand.length) {
            game.loot(data.issuer, amountToLoot);
        }
        return true;
    };
}

export function eachPlayerGainsCoinsEffect(game: Game, amount: number): SyncEffectFunction {
    return (data: EffectData) => {
        for (const player of game.eachPlayerOrder(data.issuer)) {
            game.gainCoins(player, amount, data.it);
        }
        return true;
    };
}

export function eachPlayerLootsEffect(game: Game, amount: number, includeIssuer: boolean = true): SyncEffectFunction {
    return (data: EffectData) => {
        for (const player of game.eachPlayerOrder(data.issuer)) {
            if(includeIssuer || player !== data.issuer)
                game.loot(player, amount);
        }
        return true;
    };
}

export function putXCardFromYourHandOnTopOfLootDeck(game: Game, x: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const cardsToPutBack = (await data.selectAndRecord(game, data.issuer, x, x, data.issuer.hand.cards, 
            x > 1 ?
            qq("pending.cardsToPutOnTopOfLootDeck", { value: x }) :
            qq("pending.cardToPutOnTopOfLootDeck"), data.serializedCardAndBox, true, false)).selected as Card[];
        for (let i = cardsToPutBack.length - 1; i >= 0; i--) {
            const card = game.cardHandler.getCardFromHand(data.issuer, cardsToPutBack[i]! as LootCard);
            game.decks["loot"]!.addTopPosition(card);
        }
        return true;
    };
}

export function rechargeUpToXChara(game: Game, x: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        if(data.issuer instanceof Player === false)
            return false;
        const charas = game.players.map(p=>p.character);
        const toRecharge = (await data.selectAndRecord(game, data.issuer, 0, x, charas, qq("pending.upToXCharacters", {value: x}), data.serializedCardAndBox, true, true, true)).selected;
        game.cardHandler.rechargeMultiple(data.issuer, data.it, toRecharge);
        return true;
    };
}

export function addOrRemoveCounterOnCardEffect(game: Game, amount: number, type: "any" | "alreadyOnIt", target: "next" | "selectionOnResolve", youMayEffectHanging: boolean[], targetSelector: TargetsSelector[]=[]): AsyncEffectFunction {
    const youMay = youMayEffectHanging[0];
    youMayEffectHanging[0] = false;
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        if(target === "selectionOnResolve" && targetSelector.length === 0)
            return false;
        const card = target === "next" ? data.next as Card : (await data.selectAndRecord(game, data.issuer, youMay ? 0 : 1, 1, targetSelector[0]!.selector(data.issuer, data.it), 
            qq("pending.cardToAddOrRemoveCountersFrom"), data.serializedCardAndBox, true, true)).selected[0] as Card;
        youMayEffectHanging[0] = false;
        if(!card)
            return false;
        // "Put a counter" (Playdough Cookie) puts a generic counter; "remove one" may remove any counter on it (rules, Counters).
        const counterTypes: CounterType[] = type === "alreadyOnIt"
            ? card.counters.counterOwned
            : ["normal", ...card.counters.counterOwned.filter(t => t !== "normal")];
        const selectedType = (await data.selectAndRecord(game, data.issuer, 1, 1, counterTypes, 
            qq("pending.counterTypeToAddOrRemoveCountersFrom"), data.serializedCardAndBox, true, true)).selected[0];
        if(selectedType === undefined)
            return false;
        const canAdd = type === "alreadyOnIt" || selectedType === "normal";
        const toAdd = (await data.selectAndRecord(game, data.issuer, 1, 1, canAdd ? [-amount, amount] : [-amount], qq("pending.doYouWantToAddOrRemoveCounters", { value: amount, CounterType: selectedType }), data.serializedCardAndBox, true, true)).selected[0] as number;
        if(toAdd === undefined)
            return false;
        if (card.counters.value(selectedType) > 0 || (type === "any" && toAdd > 0)) {
            game.cardHandler.addToCounter(data.issuer, card, selectedType, toAdd);
        }
        return true;
    };
}

/** @param byGame "each player takes x damage": dealt by the game (rules, Damage), not by the ability's controller. */
export function dealDamageToEachPlayerEffect(game: Game, amount: number, includeActivePlayer: boolean = true, byGame: boolean = false): SyncEffectFunction {
    return (data: EffectData) => {
        for (const player of game.eachPlayerStackOrder(data.issuer)) {
            if (!includeActivePlayer && player === game.currentPlayer) continue;
            game.entityHandler.dealDamage(byGame ? "game" : data.issuer, player, data.cardAndBox, amount);
        }
        return true;
    };
}

/** @param byGame "each monster takes x damage": dealt by the game (rules, Damage). */
export function dealDamageToEachMonsterEffect(game: Game, amount: number, byGame: boolean = false): SyncEffectFunction {
    return (data: EffectData) => {
        for (const monster of [...game.monsters]) {
            game.entityHandler.dealDamage(byGame ? "game" : data.issuer, monster, data.cardAndBox, amount);
        }
        return true;
    };
}

export function dealDamageToEachMonsterAndPlayerEffect(game: Game, amount: number, includeActivePlayer: boolean = true): SyncEffectFunction {
    return (data: EffectData) => {
        // Monsters first, then players in turn order (rules, Each): put on the stack in reverse.
        for (const player of game.eachPlayerStackOrder(data.issuer)) {
            if (!includeActivePlayer && player === game.currentPlayer) continue;
            game.entityHandler.dealDamage(data.issuer, player, data.cardAndBox, amount);
        }
        for (const monster of [...game.monsters]) {
            game.entityHandler.dealDamage(data.issuer, monster, data.cardAndBox, amount);
        }
        return true;
    };
}

/** Chooses the targets of `parsed` as it resolves, adding them to the data it then reads them from. */
export function selectTargetsOnResolveEffect(game: Game, parsed: ParsedEffect): AsyncEffectFunction {
    return async (data: EffectData) => {
        const issuer = data.issuer instanceof Player ? data.issuer : game.currentPlayer;
        const selectors = [...parsed.targetSelectors];
        // The effect reads the targets of this part, put after the others: not what the earlier part left unread (e.g. the
        // damage amount a "each time you take damage" trigger carries: Curse of the Tower's "1-4" and "4-6" both apply on a 4).
        // A valid target given as the ability was put on the stack is used (rules, targets are chosen then); otherwise
        // the player chooses now.
        const given = [...data.remaining];
        const chosenFrom = data.targets.length;
        while (selectors.length > 0) {
            const selector = selectors.shift()!;
            const options = selector.selector(issuer, data.it);
            const preset = given.filter(t => options.includes(t)).slice(0, selector.max);
            if (preset.length > 0 && preset.length >= selector.min) {
                for (const target of preset) {
                    given.splice(given.indexOf(target), 1);
                    data.addTarget(target);
                }
                if (preset.length < selector.max && selectors.length > 0) data.addTarget(END_OF_TARGETS);
                continue;
            }
            if (options.length < selector.min)
                return false;
            const { selected } = await data.selectAndRecord(game, issuer, selector.min, selector.max, options, selector.description, data.serializedCardAndBox, selector.min === 0);
            for (const target of selected) {
                if (isChooseOneOptions(target)) { // a "choose one-" option is followed by its own targets
                    data.addTarget(target.description);
                    selectors.unshift(...target.admissibleTargets);
                } else
                    data.addTarget(target);
            }
            // Fewer than the maximum ("up to 3"): what follows reads its own targets, not more of these (takeUpTo).
            if (selected.length < selector.max && !selected.some(isChooseOneOptions) && selectors.length > 0)
                data.addTarget(END_OF_TARGETS);
        }
        if (parsed.targetSelectors.length > 0) data.readFrom(chosenFrom);
        return parsed.effectFunction(data);
    };
}

export function chooseOneOfListEffect(game: Game, selectors: TargetsSelector, selectionOnResolve: false): SyncEffectFunction
export function chooseOneOfListEffect(game: Game, selectors: TargetsSelector, selectionOnResolve: boolean): AsyncEffectFunction
export function chooseOneOfListEffect(game: Game, selectors: TargetsSelector, selectionOnResolve: boolean): EffectFunction {
    return async (data: EffectData) => {
        const issuer = data.issuer instanceof Player ? data.issuer : game.currentPlayer;
        const selection = selectionOnResolve ? (await data.selectAndRecord(game, issuer, 1, 1, selectors.selector(issuer, data.it), qq("pending.option"), data.serializedCardAndBox, true, true)).selected[0] : data.next;
        if(selection === undefined)
            return false;
        // The chosen one is what the rest reads next ("they", "them"), not a value an earlier effect left unread (e.g. "put a
        // shop item into discard. If you do, choose a player. They take 3 damage.": the number of items discarded).
        data.putNext(selection);
        return true;
    };
}

export function takeDamageEffect(game: Game, amount: number, CurrentPlayerIfIssuerIsMonster: boolean = false): SyncEffectFunction {
    return (data: EffectData) => {
        const issuer = CurrentPlayerIfIssuerIsMonster && data.issuer instanceof Monster ? game.currentPlayer : data.issuer;
        game.entityHandler.takeDamage(issuer, data.cardAndBox, amount);
        return true;
    };
}

export function ifActivePlayedLootCardDealDmg(game: Game, amount: number): SyncEffectFunction {
    return (data: EffectData) => {
        if(game.currentPlayer.cardsPlayedThisTurn.length === 0) return false;
        // "this deals": the monster is the source, not the trigger's issuer (the active player).
        game.entityHandler.dealDamage(data.it.entity ?? data.issuer, game.currentPlayer, data.cardAndBox, amount);
        return true;
    };
}

export function discardHandEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const handSize = data.issuer.hand.length;
        let success = true;
        for (let idx = handSize - 1; idx >= 0; idx--) {
            if (idx >= 0) {
                success = success && game.cardHandler.discardFromHandAtIndex(data.issuer, idx, data.isPayment ? "paiement" : "effect");
            }
        }
        data.addTarget(handSize);
        return success;
    };
}

/** @param byGame "that player takes x damage": dealt by the game (rules, Damage), not by the ability's controller. */
export function dealDamageToTargetEffect(game: Game, amount: number, selectionOnResolve: false, selectors: TargetsSelector[], issuerType: "issuer" | "current", byGame?: boolean): SyncEffectFunction
export function dealDamageToTargetEffect(game: Game, amount: number, selectionOnResolve: boolean, selectors: TargetsSelector[], issuerType: "issuer" | "current", byGame?: boolean): AsyncEffectFunction
export function dealDamageToTargetEffect(game: Game, amount: number, selectionOnResolve: boolean = false, selectors: TargetsSelector[] = [], issuerType: "issuer" | "current" = "issuer", byGame: boolean = false): EffectFunction {
    return async (data: EffectData) => {
        let target = data.next;
        const issuer = issuerType === "current" ? game.currentPlayer : data.issuer;
        if(target instanceof DiceRoll)
            target = target.issuer;
        if(selectionOnResolve){
            if(issuer instanceof Player === false) 
                throw new GameError("Issuer should be a player to select target for dealDamageToTargetEffect.", toSerializedTranslation("error.behaviorError", { error: "Issuer should be a player to select target for dealDamageToTargetEffect."}));
            const targets = selectors[0]!.selector(issuer, data.it);
            if(targets.length === 0)
                return false;
            let sentence = qq("pending.targetToDealDamageTo", { value: amount });
            if(targets.every(e => e instanceof Monster) ) // all monsters
                sentence = qq("pending.monsterToDealXDamageTo", { value: amount });
            else if(targets.every(e => e instanceof Player)) // all players
                sentence = qq("pending.playerToDealXDamageTo", { value: amount });
            const selectionResult = (await data.selectAndRecord(game, issuer, 1, 1, targets, sentence, data.serializedCardAndBox, true, true));
            target = selectionResult.selected[0];
        }
        if(!(target instanceof Entity))
            throw new GameError(`Invalid target for dealDamageToTargetEffect (${target}), all: ${data.targets}, source: ${data.it.slug}, issuer: ${issuer.id}, resolve on: ${selectionOnResolve}, selectors: ${selectors.length}`, toSerializedTranslation("error.behaviorError", { error: `Invalid target for dealDamageToTargetEffect (${target}), all: ${data.targets}, source: ${data.it.slug}, issuer: ${issuer.id}, resolve on: ${selectionOnResolve}, selectors: ${selectors.length}`}));
        game.entityHandler.dealDamage(byGame ? "game" : data.issuer, target, data.cardAndBox, amount);
        return true;
    };
}

export function activePlayerChoosePlayerMustAttackThisAfterEachAttackRollEffect(game: Game, nbTreasureCompensation: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        const issuer = game.currentPlayer;
        const target = (await data.selectAndRecord(game, issuer, 1, 1, game.players.filter(p => p !== issuer && !p.isDead), qq("pending.playerThatMustAttackThisMonster"), data.serializedCardAndBox, true, true)).selected[0] as Player;
        if(!target)
            return false;
        // If the current player dies in the mean time or is not in combat anymore, we can end the effect immediately.
        if(issuer.isEngagedInCombat === false)
            return false;
        // Nor if this already left its slot (it died, or was put away, before this resolved): its cleaners already ran,
        // and nothing would remove what is registered below before the end of the turn.
        const monster = data.it.entity;
        if (!(monster instanceof Monster) || monster.isDead || !game.monsters.includes(monster))
            return false;
        room.makeAnAttackRollAfterEachAttackRollEffect(game)(new EffectData(data.it, () => target, [], data.visualEffectBox));
        let offEndTurn: (() => void) | null = null;
        let offDeath: (() => void) | null = null;

        // Everything goes at the end of the turn, or as this dies or leaves play (its cleaners), whichever comes first;
        // the cleaner too, so the card keeps nothing.
        const cleanup = (): void => {
            offEndTurn?.();
            offEndTurn = null;
            offDeath?.();
            offDeath = null;
            data.it.removeCleaner(cleanup);
        }
        offDeath = game.emitter.on("on:death:monster", (eventData: OnDeathMonsterData) => {
            const { eventIssuer } = eventData;
            if(eventIssuer !== data.it.entity)
                return;
            game.gainTreasure(target, nbTreasureCompensation);
            cleanup();
        });

        // "If this dies this turn": the end phase included.
        offEndTurn = game.emitter.on("till:turn:end", () => {
            cleanup();
        });

        data.it.cleaners.push(cleanup);
        return true;
    };
}

export function giveItemToAnotherPlayerEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const itemToGive = data.next as ItemCard;
        if(itemToGive === undefined || itemToGive === data.it)
            return false;
        const targetPlayer = data.next as Player;
        // "Another non-eternal item you control to another player" (a cost, Donation Machine): without a player to give
        // it to, the item left play and the give threw midway (the item was lost).
        if (!(targetPlayer instanceof Player) || targetPlayer === data.issuer || !(itemToGive instanceof ItemCard) || itemToGive.eternal || !data.issuer.inPlay.includes(itemToGive))
            return false;
        return game.cardHandler.give(data.issuer, targetPlayer, itemToGive);
    };
}

/** "This" in an ability: for an ability granted by another card (Glitch, Golden Trinket), the card that has it. */
export function holderOf(data: EffectData): Card {
    let card = data.it;
    for (let i = 0; i < 10 && card.tags.grantedTo !== undefined; i++) card = card.tags.grantedTo as Card;
    return card;
}

export function putMonsterUnderThisEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const holder = holderOf(data);
        const monster = data.next as Monster;
        if(!(monster instanceof Monster))
            throw new GameError("Invalid target for putMonsterUnderThisEffect", toSerializedTranslation("error.behaviorError", { error: "Invalid target for putMonsterUnderThisEffect"}));
        // A target no longer valid as this resolves (attacked since, gone, dead) is left where it is.
        if(monster.isEngagedInCombat || !game.monsters.includes(monster) || monster.isDead || (holder.tags.underThis?.length ?? 0) > 0)
            return false;
        // Under a card not in a slot, it is outside the game (rules, Outside the Game).
        if(game.encounters.removeCard(monster.card))
            game.cardHandler.putXUnderY(holder, monster.card);
        return true;
    };
}

export function putMonsterFromUnderThisIntoSlotEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        const holder = holderOf(data);
        // Only a monster: other cards may be under it too (a loot card, Rusty Spoons' ability copied by the same card).
        const monsters = ((holder.tags.underThis ?? []) as Card[]).filter((c) => c instanceof MonsterCard);
        if(monsters.length === 0)
            return false;
        const monsterCard = (await data.selectAndRecord(game, data.issuer as Player, 1, 1, monsters, qq("pending.monsterToPutIntoSlot"), data.serializedCardAndBox, true, true)).selected[0] as MonsterCard;
        if(!monsterCard || !monsters.includes(monsterCard))
            return false;
        if(data.issuer instanceof Player === false)
            throw new GameError("Issuer should be a player for putMonsterFromUnderThisIntoSlotEffect", toSerializedTranslation("error.behaviorError", { error: "Issuer should be a player for putMonsterFromUnderThisIntoSlotEffect"}));
        if(game.encounters.coverableSlots.length === 0)
            return false;
        holder.tags.underThis = holder.tags.underThis.filter((c: Card) => c !== monsterCard);
        game.cardHandler.obtainCardFromOutsideGame(monsterCard.slug, monsterCard.globalId);
        game.decks.monster.addTopPosition(monsterCard);
        await game.encounters.selectValidIndexAndDraw(game, data.issuer, data);
        const placed = game.monsters.find(m => m.card === monsterCard);
        if(!placed)
            throw new GameError("Invalid number of monsters found for putMonsterFromUnderThisIntoSlotEffect", toSerializedTranslation("error.behaviorError", { error: "Invalid number of monsters found for putMonsterFromUnderThisIntoSlotEffect"}));
        game.entityHandler.playerMustAttack(game.currentPlayer, [placed], data.it, false);
        return true;
    };
}

export function lookAndReorderTopCardsEffect(game: Game, numberCards: number, deckNameParam: string | undefined, issuerType: "currentPlayer" | "dataIssuer" | "diceOwner"): SyncEffectFunction
export function lookAndReorderTopCardsEffect(game: Game, numberCards: number, deckNameParam: string | undefined | "selectOnResolve" = undefined, issuerType: "currentPlayer" | "dataIssuer" | "diceOwner" = "dataIssuer"): EffectFunction {
    return async (data: EffectData) => {
        let issuer = data.issuer;
        if(issuerType === "currentPlayer" || (issuerType === "dataIssuer" && data.issuer instanceof Player === false))
            issuer = game.currentPlayer;
        if(issuerType === "diceOwner") {
            const roll = data.next as DiceRoll;
            if(!roll || !(roll instanceof DiceRoll) || !roll.issuer)
                throw new GameError("Invalid dice roll for lookAndReorderTopCardsEffect", toSerializedTranslation("error.behaviorError", { error: "Invalid dice roll for lookAndReorderTopCardsEffect"}));
            issuer = roll.issuer;
        }
        if (issuer instanceof Player === false) return false;
        let deckName = deckNameParam;
        if(deckName === undefined) {
            const deck = data.next as Deck<Card>;
            if(!deck)
                throw new GameError("No deck provided for lookAndReorderTopCardsEffect", toSerializedTranslation("error.behaviorError", { error: "No deck provided for lookAndReorderTopCardsEffect"}));
            deckName = deck._type;
        }
        if(deckNameParam === "selectOnResolve")
            deckName = (await data.selectAndRecord(game, issuer, 1, 1, deckSelector(undefined, game)(issuer), qq("pending.deckToLookAtTopCardOf"), data.serializedCardAndBox, true, true)).selected[0]!._type as DeckType;
        if(!isDeckType(deckName))
            throw new GameError(`Invalid deck type: ${deckName}`, toSerializedTranslation("error.invalidDeckType", { deckType: deckName }));
        const deck = game.decks[deckName];
        const count = Math.min(numberCards, deck.length + deck.discard.length); // the room deck can have fewer
        const topCards = game.cardHandler.getFirstCardsOfDeck(deckName, count);
        const selectionResult = await data.selectAndRecord(game, issuer, count, count, topCards, qq("pending.orderToPutBackCards"), data.serializedCardAndBox, false, false);
        for (let i = selectionResult.selected.length - 1; i >= 0; i--) {
            game.cardHandler.addTopPosition(deckName, selectionResult.selected[i]!);
        }
        return true;
    };
}

export function addOrSubtractXFromRollEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const chosenDiceRoll: DiceRoll = data.next as DiceRoll;
        const value = data.next as number;
        if (value > 0) 
            chosenDiceRoll.add(value);
        else if (value < 0)
            chosenDiceRoll.subtract(Math.abs(value));
        return true;
    };
}

/**
 * Ambush (rules, Keyworded Abilities): when this loot resolves, choose a monster slot not being attacked. This becomes a
 * monster in that slot. The active player must make an additional attack against it this turn.
 */
export function ambushEffect(game: Game): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.it instanceof LootCard === false) return true; // only functions while the loot is on the stack
        // A loot card that became an item ("This becomes an item with \"Each time a monster dies, ambush.\"") is in play,
        // not being played: it doesn't become a monster (killed, that monster put the item into the loot discard).
        if (game.cardHandler.isInPlay(data.it)) return true;
        const chooser = data.issuer instanceof Player ? data.issuer : game.currentPlayer;
        const slot = (await data.selectAndRecord(game, chooser, 1, 1, game.encounters.coverableSlots, toSerializedTranslation("pending.slot"), data.serializedCardAndBox, true, true)).selected[0];
        if (!(slot instanceof MonsterCard)) return false;
        data.it.afterEffect = "nothing"; // the loot card is the monster now.
        const monster = game.cardHandler.ambush(slot, data.it);
        if (monster?.attackable)
            game.entityHandler.playerMustAttack(game.currentPlayer, [monster], data.it, false);
        return true;
    };
}

export function returnThisLootToHand(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if(data.issuer instanceof Player === false) return false;
        if(data.it instanceof LootCard === false) return false;
        // A trinket in play leaves play first, so its cleaners (end-of-turn listeners...) run.
        if(data.issuer.inPlay.includes(data.it))
        {
            game.cardHandler.removeInPlay(data.issuer, data.it);
            game.cardHandler.addCardToHand(data.issuer, data.it);
            return true;
        }
        // Anywhere else (given to another player, or a copy of another card meanwhile, while this waited on the stack):
        // nothing to return. Not taken from the loot discard then: a card that is now a copy of an eternal item isn't a loot card there.
        if(data.it.isIn("discard", game.decks.loot) && game.decks.loot.getFromDiscard(data.it))
        {
            game.cardHandler.addCardToHand(data.issuer, data.it);
            return true;
        }
        return false;
    };
}

export function eachOtherPlayerLootsGivesYouOneEffect(game: Game, amount: number): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        for (const player of game.eachPlayerOrder(data.issuer)) {
            if (player !== data.issuer) {
                const choice = (await data.selectAndRecord(game, player, 1, 1, [qq("common.yes"), qq("common.no")], qq("pending.doYouWantToLootCards", { value: amount, player: data.issuer.id }), data.serializedCardAndBox, true, true)).selected[0];
                if(choice !== undefined && choice.key === "common.yes")
                {
                    game.loot(player, amount);
                    const cardToGive = (await data.selectAndRecord(game, player, 1, 1, player.hand.cards, qq("pending.cardToGiveTo", { player: data.issuer.id }), data.serializedCardAndBox, true, false)).selected[0] as LootCard;
                    if(!cardToGive)
                        throw new GameError("No card selected to give.", toSerializedTranslation("capability.noCardToGive"));
                    game.cardHandler.giveCard(player, data.issuer, cardToGive);
                }
            }
        }

        return true;
    };
}

export function putThisIntoDiscardEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if(data.it instanceof MonsterCard === false && data.it instanceof RoomCard === false)
            throw new GameError("Card is not a monster card for putThisIntoDiscardEffect", toSerializedTranslation("error.behaviorError", { error: "Card is not a monster card for putThisIntoDiscardEffect"}));
        const before = data.it instanceof MonsterCard ? data.it.afterEffect : undefined;
        if(data.it instanceof MonsterCard)
            data.it.afterEffect = "nothing"; // card placement is handled by the effect itself.
        game.cardHandler.discard(data.it);
        // Not put there (an eternal event in its slot can't be discarded by an effect): where it goes once it resolved is
        // as before (it would have been taken out of its slot and put nowhere).
        if (data.it instanceof MonsterCard && !data.it.isIn("discard")) {
            data.it.afterEffect = before!;
            return false;
        }
        return true;
    };
}

export function killMonsterEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const targetMonster = data.next as Monster;
        if(!targetMonster || !(targetMonster instanceof Monster) || targetMonster.isDead)
            return false;
        game.entityHandler.kill(data.issuer, targetMonster, data.cardAndBox);
        return true;
    };
}

export function enterPlayBecomeSoulEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        if(!game.cardHandler.removeInPlay(data.issuer, data.it as ItemCard))
            return false;
        if(data.it instanceof LootCard === true)
            data.it.afterEffect = "nothing"; // card placement is handled by the effect itself.
        data.it.soul = 1;
        game.cardHandler.addSoul(data.issuer, data.it);
        return true;
    };
}

export function playUnlimitedLootCardsThisTurnEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        game.entityHandler.addLootPlay(data.issuer, INFINITY, data.it);
        return true;
    };
}

export function dealDamageNotEngagedInCombatEffect(game: Game, amount: number, targetType: "aPlayerOrMonster" | "eachMonster"): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const feasibleTargets = game.playersAndMonsters.filter(e => e.isEngagedInCombat === false || e === data.issuer);
        if (feasibleTargets.length === 0) return false;
        const targetsSelected = targetType === "aPlayerOrMonster" 
                ? (await data.selectAndRecord(game, data.issuer, 1, 1, feasibleTargets, qq("pending.targetToDealDamageTo", { value: amount }), data.serializedCardAndBox, true, true)).selected as Entity[]
                : game.encounters.monstersNotBeingAttacked;
        for(const target of targetsSelected)
            game.entityHandler.dealDamage(data.issuer, target, data.cardAndBox, amount);
        return true;
    }
}


export function putThisOnBottomOfLootDeckEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if(data.it instanceof LootCard === false)
            throw new GameError("Card is not a loot card for putThisOnBottomOfLootDeckEffect", toSerializedTranslation("error.behaviorError", { error: "Card is not a loot card for putThisOnBottomOfLootDeckEffect"}));
        if(data.it.parentCard)
            return false; // a copy (e.g. Blank Card) can't be put in a deck, so "if you do" fails.
        const it = data.it;
        // Put into a hand or a soul since it was played, it is another card now ("Give this to the player to your left.
        // Put this on the bottom …", "This becomes a soul. Gain it, then put this on the bottom …", or looted again before
        // "At the end of the turn, put this on the bottom …"): "this" is gone.
        if (it.heldBy("hand", "soul"))
            return false;
        data.it.afterEffect = "nothing"; // card placement is handled by the effect itself.
        // A trinket in play leaves play first: its abilities stop ("each time you would die, put this on the bottom …").
        const holder = it.heldBy("inplay");
        if (holder !== undefined)
            game.cardHandler.removeInPlay(holder, it);
        // Already moved, it is taken from there: discarded once resolved ("Roll-\n2-6: Put this on the bottom …" and
        // "At the end of the turn this was played, …" resolve after it), or put there by a roll made 3 times.
        game.decks.loot.getFromDiscard(it);
        game.decks.loot.getCard(c => c === it);
        game.cardHandler.addBottomPosition("loot", data.it);
        
        return true;
    };
}

export function takeExtraTurnEffect(game: Game, onlyIfItsYourTurn: boolean = true, targetType: "issuer" | "current"= "issuer"): SyncEffectFunction {
    return (data: EffectData) => {
        const target = targetType === "current" ? game.currentPlayer : data.issuer;
        if (target instanceof Player === false) return false;
        if (game.currentPlayer === target || !onlyIfItsYourTurn) {
            game.addExtraTurn(target);
            return true;
        }
        return false;
    };
}

export function gaineLootPlayPerSoul(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if(data.issuer instanceof Player === false) return false;
        game.entityHandler.addLootPlay(data.issuer, data.issuer.totalSouls, data.it);
        return true;
    }
}

export function giveThisToPlayerOnLeftEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const targetPlayer = game.turnHandler.getPlayerTo(data.issuer, "left")!;
        if(data.it instanceof LootCard === false)
            throw new GameError("Card is not a loot card for giveThisToPlayerOnLeftEffect", toSerializedTranslation("error.behaviorError", { error: "Card is not a loot card for giveThisToPlayerOnLeftEffect"}));
        if(!targetPlayer || !(targetPlayer instanceof Player))
            throw new GameError("Target player is not valid for giveThisToPlayerOnLeftEffect", toSerializedTranslation("error.behaviorError", { error: "Target player is not valid for giveThisToPlayerOnLeftEffect"}));
        // A copy of a loot card (e.g. played with Strange Marble; copies can't be discarded) ceases to exist as it
        // leaves the stack (Rulebook, Copying a Loot): there is no card to give.
        if (!data.it.canBeDiscarded)
            return false;
        if (!game.decks.loot.getFromDiscard(data.it)) {
            if (game.cardHandler.movedSincePlayed(data.it)) return false; // e.g. put back into a hand by Hallowed Ground
            data.it.afterEffect = "discardNextTime"; // still resolving: it goes to the hand instead of the discard
        }
        game.cardHandler.addCardToHand(targetPlayer, data.it);
        return true;
    };
}

export function rerollDiceByControllerEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const chosenDiceRoll: DiceRoll = data.next as DiceRoll;
        chosenDiceRoll.roll();
        return true;
    };
}

export function thisBecomeSoulGainItEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        // A card that changed zones since is another card (e.g. Experimental Treatment, destroyed as the cost, shuffled
        // back into the treasure deck and gained again): "this" is gone. It was taken from wherever it was, even a soul.
        const it = data.it;
        // A hand too: a loot card given away first ("Give this to the player to your left. This becomes a soul. Gain it.").
        if (it.heldBy("soul", "inplay", "hand") || it.isIn("deck")
            || (it.isIn("slot", game.shop) && game.shop.cardsOnTop[it.zone.index!] === it))
            return false;
        if(data.it instanceof ItemCard === true || data.it instanceof MonsterCard === true)
            game.obtainCard(data.it.slug, data.it.globalId);
        // Or from a discard pile: destroyed as the cost (Pandora's Box), or a loot card discarded once played, before
        // the roll that says it (obtainCard doesn't look there).
        if (it.isIn("discard"))
            (it.zone.holder as unknown as { getFromDiscard(c: Card): boolean }).getFromDiscard(it);
        data.it.soul = 1;
        if(data.it instanceof MonsterCard)
            data.it.afterEffect = "handled";
        // A loot card being played is the soul now: it isn't discarded once it resolves (as Ambush, the monster).
        if(data.it instanceof LootCard)
            data.it.afterEffect = "nothing";
        // A curse becoming a soul (a custom curse's "each time …, this becomes a soul. Gain it.") leaves its player's curses.
        const cursed = it.heldBy("curse");
        if (cursed !== undefined)
            game.cardHandler.removeCurse(cursed, it as MonsterCard);
        game.cardHandler.addSoul(data.issuer, data.it);
        return true;
    };
}
