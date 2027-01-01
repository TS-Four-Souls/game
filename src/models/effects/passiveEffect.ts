import { type TriggerEvent } from '@/models/types/eventTypes';
import type { SerializedTranslation, TemporaryEffect, VisualEffectBox, CounterType } from "@/shared/api";
import { Card, ItemCard, LootCard, MonsterCard, RoomCard, TreasureCard } from "../cards";
import { DamageOnStack, DiceWillRoll, EffectOnStack, LootCardEffect } from '../stackElement';
import { Entity } from "../entities/entity";
import { Monster } from "../entities/monster";
import { Player } from "../entities/player";
import { Game } from "../game";
import { GameError } from "@/models/GameError";
import { DiceRoll } from "../stackElement";
import { TargetBuilder } from "../targetBuilder";
import { EffectData, type EffectFunction, type SyncEffectFunction, type AsyncEffectFunction, type TargetsSelector } from "../types/cardTypes";
import type {
    OnRollData,
    OnCardFlippedData,
    OnCoinsLostBeforeData,
    OnCounterModifiedData,
    OnCardDiscardBeforeData,
    OnDamageTakenData,
    OnDamageWouldTakeData,
    OnCoinWouldGainData,
    Replacement,
    GainReplacementEvent,
    TriggerEventDataMap,
    AsTurnStepData,
    OnDeathBeforePenaltyData,
    OnDeathMonsterData,
    OnDeathPenaltyData,
    OnDiceBeingRolledData,
    OnDiceWouldRollData,
    OnItemDestroyedData,
    OnItemGainedData,
    OnLootPlayedData,
    OnLootStepData,
    OnLootWouldData,
    OnLootWouldDiscardData,
    OnRechargeData,
    OnTurnEndData,
    OnTurnStartData,
    OnDeathWouldDeathData,
    OnSoulGainedOrRemovedData,
    OnDeathRewardsData,
    OnItemActivatedData,
    OnCardActivatedData
} from "../types/eventTypes";
import * as active from "./activeEffect";
import * as monster from "./monsterEffects";
import { type ParsedEffect, type SyncParsedEffect } from "./parsing/effectParser";
import {selectPlayerOrMonster} from "@/models/effects/parsing/selectors.ts";
import { noTargetEffect } from './parsing/logicParsers';
import { toSerializedTranslation } from '@/utils/translation';
import { Animated } from '../entities/animated';
import { shuffle } from '@/utils/auxiliary';
import { vote } from './vote';

function getTemporaryEffect(data: EffectData): TemporaryEffect {
    return{
            card: data.it.jsonAPI,
            issuer: data.issuer.id,
            targets: TargetBuilder.convertToSelectionItems(data.targets),
            visualEffectBox: data.visualEffectBox
        };
}
/**
 * Who an effect applies to: the player or monster chosen for it if one is left, otherwise its issuer. A target already
 * used (the option chosen in "choose one-", the target of an earlier effect of the ability) or of another kind (the
 * amount of damage a trigger passes on) is not it.
 */
function chosenEntityOrIssuer(data: EffectData): any {
    const next = data.peek();
    return next instanceof Entity ? next : data.issuer;
}

export function addPassiveEffectToStack(
    game: Game,
    effectFunction: EffectFunction,
    data: EffectData,
    description: string,
    visualEffectBox?: VisualEffectBox,
    onCancel?: () => void
): number {
    // What was chosen as an earlier time it triggered resolved is not this one's: a trigger's data is kept by its ability,
    // and the record of every choice grew with each time (the state sent to every player, a loop's signature).
    data.clearSelectionRecord();
    const effectOnStack = new EffectOnStack(withTargetsKept(effectFunction), data, description, "passive", data.visualEffectBox, onCancel);
    game.addAnimation({
        id: game.nextAnimationId,
        type: "activateInPlay",
        card: data.it.jsonAPI,
    });
    return game.addToStack(effectOnStack);
}

/**
 * A trigger's resolution leaves its data's targets as long as it found them: what it added as it resolved (e.g. "discard
 * any number of loot cards" adds the number discarded, for an "if you do") is this time's. The data is kept by the
 * ability, so each time added to it: the state sent to every player grew, and the loop vote never saw the same
 * resolution twice. The targets a trigger adds before it is put on the stack are still read on from.
 */
function withTargetsKept(effectFunction: EffectFunction): EffectFunction {
    return (data: EffectData) => {
        const length = data.targets.length;
        const trim = (): void => {
            if (data.targets.length <= length) return;
            const read = data.targets.length - data.remaining.length;
            data.targets.splice(length);
            data.readFrom(Math.min(read, length));
        };
        let result: boolean | Promise<boolean>;
        try {
            result = effectFunction(data);
        } catch (error) {
            trim();
            throw error;
        }
        if (result instanceof Promise) return result.finally(trim);
        trim();
        return result;
    };
}

/** Adds `effect` to the replacement effects on the event, applied as it happens (rules, Replacement Effects; see `Game.emitReplaceable`). */
export function addReplacement(game: Game, event: { replacements: Replacement[] }, data: EffectData, effect: EffectFunction): void {
    event.replacements.push({
        data,
        listener: game.emitter.getCurrentEmissionContext(),
        apply: async () => {
            if (await effect(data))
                game.addAnimation({ id: game.nextAnimationId, type: "activateInPlay", card: data.it.jsonAPI });
        },
    });
}

/** Listens to a gain with replacement effects (see `Game.emitGain`); each player then under two or more of them orders them. */
export function onGainReplacement<E extends GainReplacementEvent>(game: Game, event: E, listener: (eventData: TriggerEventDataMap[E]) => void): () => void {
    const off = game.emitter.on(event, listener);
    game.probeGainReplacements(event);
    return off;
}

/** "As your turn starts/ends, ...": a replacement effect, done with that step of your turn (rules, Replacement Effects). */
export function asYourTurnEffect(game: Game, step: "as:turn:start" | "as:turn:end", effect: EffectFunction): SyncEffectFunction {
    return (data: EffectData) => {
        const off = game.emitter.on(step, (event: AsTurnStepData) => {
            if (event.eventIssuer !== data.issuer) return;
            data.targets = [];
            data.clearSelectionRecord();
            addReplacement(game, event, data, effect);
        });
        data.it.cleaners.push(off);
        return true;
    };
}

// REPLACEMENT EFFECT: Uses "prevent" - does not use the stack.
// Card text: "Prevent the first X damage you would take each turn."
export function preventFirstDamageEachTurnEffect(amount: number, game: Game): SyncEffectFunction {
    return (data:EffectData) => {
        let offDamage: (() => void) | null = null;
        let offTurn: (() => void) | null = null;
        
        let target = data.issuer;
        if(data.targets.length == 0)
            target = data.issuer;
        // Gained after taking damage this turn: the first damage is already past, nothing to prevent until next turn.
        let remainingDamageToPrevent = data.issuer.hadDamageInstanceThisTurn() ? 0 : amount;
        if(remainingDamageToPrevent > 0)
            for(let i = game.stack.size - 1; i >= 0; i--)
                if(game.stack.elements[i] instanceof DamageOnStack)
                {
                    const damageOnStack = game.stack.elements[i] as DamageOnStack;
                    if(damageOnStack.damage[0]! <= 0)
                        continue;
                    if( damageOnStack.receiver === target)
                    {
                        const current = damageOnStack.damage[0] ?? 0;
                        const prevented = Math.min(current, remainingDamageToPrevent);
                        remainingDamageToPrevent -= prevented;
                        damageOnStack.damage[0] = current - prevented;
                    }
                }

        // Listen for the next damage event on this player
        offDamage = game.emitter.on("on:damage:would-take", (eventData: OnDamageWouldTakeData) => {
            const { eventIssuer, damageArray } = eventData;
            if (target !== eventIssuer) return;
            if( remainingDamageToPrevent <= 0) return;
            const current = damageArray[0] ?? 0;
            if( current <= 0) return false;
            const effect: EffectFunction = () => {
                const current = damageArray[0] ?? 0;
                if( current <= 0) return false;
                const prevented = Math.min(current, remainingDamageToPrevent);
                remainingDamageToPrevent -= prevented;
                damageArray[0] = current - prevented;
                return true;
            }
            addReplacement(game, eventData, data, effect);
        });

        // Expire at end of turn if unused
        offTurn = game.emitter.on("on:turn:start", () => {
            remainingDamageToPrevent = amount;
        });

        const cleanup = (): void => {
            offDamage?.();
            offTurn?.();
            offDamage = null;
            offTurn = null;
        };
        data.it.cleaners.push(cleanup);
        return true;
    };
}

// REPLACEMENT EFFECT: Uses "prevent" - does not use the stack.
// Card text: "Prevent the next instance of up to X damage they would take this turn."
// cleanupWithCard: the prevention also ends when the card leaves play (static abilities such as Mom's Heels).
// onIssuer: "you would take", always its issuer, never a target (one chosen for another effect of the ability).
export function preventNextDamageUpToEffect(amount: number, game: Game, type: "combat" | "any" = "any", cleanupWithCard: boolean = false, onIssuer: boolean = false): SyncEffectFunction {
    return (data:EffectData) => {
        let offDamage: (() => void) | null = null;
        let offTurn: (() => void) | null = null;
        const temp: TemporaryEffect = getTemporaryEffect(data);
        const target = onIssuer ? data.issuer : chosenEntityOrIssuer(data);

        for(let i = game.stack.size - 1; i >= 0; i--)
            if(game.stack.elements[i] instanceof DamageOnStack)
            {
                const damageOnStack = game.stack.elements[i] as DamageOnStack;
                if(type === "combat" && damageOnStack._source instanceof DiceRoll === false)
                    continue;
                if(damageOnStack.damage[0]! <= 0)
                    continue;
                if( damageOnStack.receiver === target)
                {
                    const current = damageOnStack.damage[0] ?? 0;
                    const prevented = Math.min(current, amount);
                    // An instance the player would take, though prevented before it resolves (with 0 damage left, it isn't noted then).
                    target.noteDamageInstance(damageOnStack._source);
                    damageOnStack.damage[0] = current - prevented;
                    return true;
                }
            }

        target.addTemporaryEffect(temp);

        const cleanup = (): void => {
            target.removeTemporaryEffect(temp);
            offDamage?.();
            offTurn?.();
            offDamage = null;
            offTurn = null;
        };
        if (cleanupWithCard)
            data.it.cleaners.push(cleanup);

        // Listen for the next damage event on this player
        offDamage = game.emitter.on("on:damage:would-take", (eventData: OnDamageWouldTakeData) => {
            const { eventIssuer, damageArray, source } = eventData;
            // let target = data.peek();
            // if(data.targets.length == 0)
            //     target = data.issuer;
            // const target = data.targets.length > 0 ? data.peek() : data.issuer;
            if (target !== eventIssuer) return;
            if(type === "combat" && source instanceof DiceRoll === false)
                    return;
            const current = damageArray[0] ?? 0;
            if( current <= 0) {
                // "The first instance ... each turn" (Mom's Heels, Focus): an instance already prevented by another effect
                // (Cube Of Meat on a roll of 2) is still the first one: this shield is spent, it doesn't wait for the next.
                if (cleanupWithCard) {
                    // Noted as this turn's first instance (it isn't, with 0 damage left): otherwise the ability, subscribed
                    // again by a change of control and back, saw no instance this turn and gave a new shield.
                    target.noteDamageInstance(source);
                    cleanup();
                }
                return false;
            }
            const effect: EffectFunction = () => {
                cleanup(); // One-shot: used by this instance even if another effect already prevented it
                const current = damageArray[0] ?? 0;
                if( current <= 0) return false;
                const prevented = Math.min(current, amount);
                damageArray[0] = current - prevented;
                return true;
            }
            addReplacement(game, eventData, data, effect);
        });

        // Expire at end of turn if unused
        offTurn = game.emitter.on("till:turn:end", cleanup); // the end of the turn: it may be played after the "at the end of turn" triggers

        return true;
    };
}

export function preventDamageToCurrentPlayerAndDealToRandomPlayerEffect(game: Game, damage: number): SyncEffectFunction {
    return (data:EffectData) => {
        let offDamage: (() => void) | null = null;

        offDamage = game.emitter.on("on:damage:would-take", (eventData: OnDamageWouldTakeData) => {
            const { eventIssuer, target, source } = eventData;
            if (data.issuer !== target) return;
            if( source instanceof DiceRoll === false) return;
            if(game.currentPlayer !== eventIssuer) return;
            const effect: EffectFunction = (effectData: EffectData) => {
                eventData.damageArray[0] = 0;
                const target = game.players[Math.floor(game.random() * game.players.length)]!;
                game.entityHandler.dealDamage(data.issuer, target, data.cardAndBox, damage);
                return true;
            };
            addReplacement(game, eventData, data, effect);
        });

        data.it.cleaners.push(() => {
            offDamage?.();
            offDamage = null;
        });
        return true;
    };
}

/**
 *each living player votes either whip or whiff-
 * if whip wins, prevent the damage this would take and each non-active player takes x damage.
 * if whiff wins or there is a tie, the active player loots x.":
 * @param game 
 * @param damageIfWhipWins 
 * @param lootIfWhiffWins 
 * @returns 
 */

export function preventDeathAndAddCounterAndGainRewardsEffect(game: Game, dieAtXCounters: number): SyncEffectFunction {
    return (data: EffectData) => {
        let offWouldDeath: (() => void) | null = null;
        
        offWouldDeath = game.emitter.on("on:death:would-death", (eventData: OnDeathWouldDeathData) => {
            const issuer = data.issuer;
            if(!(issuer instanceof Animated) && !(issuer instanceof Monster)) return false;
            if(eventData.eventIssuer !== issuer) return false;
            addReplacement(game, eventData, data, async () => {
                game.entityHandler.preventDeath(issuer);
                game.entityHandler.heal(issuer, issuer.healthPoints);
                game.entityHandler.endCombat();
                await game.entityHandler.entityRewards(issuer, game.currentPlayer);
                game.cardHandler.addToCounter(issuer, data.it, "normal", 1);
                if(data.it.counters.value("normal") >= dieAtXCounters)
                    game.cardHandler.discard(data.it);
                return true;
            });
        });

        data.it.cleaners.push(() => {
            offWouldDeath?.();
            offWouldDeath = null;
        });
        return true;
    };
}


export function voteOnWhipOrWhiffEffect(game: Game, damageIfWhipWins: number, lootIfWhiffWins: number): SyncEffectFunction {
    return (data: EffectData) => {
        let offWouldTakeDamage: (() => void) | null = null;

        offWouldTakeDamage = game.emitter.on("on:damage:would-take", (eventData: OnDamageWouldTakeData) => {
            if(eventData.eventIssuer !== data.it.entity) return false;
            const effect: EffectFunction = async (data: EffectData) => {
                const whip = `WHIP! (prevent the damage this would take and each non-active player takes ${damageIfWhipWins} damage)`;
                const whiff = `WHIFF! (the active player loots ${lootIfWhiffWins})`;
                const { winner } = await vote(game, data, {
                    voters: game.players.filter(p => !p.isDead),
                    options: [whip, whiff],
                    description: toSerializedTranslation("pending.voteOne"),
                });
                if(winner === whip) {
                    eventData.damageArray[0] = 0; // prevent the damage this would take
                    for(const player of game.eachPlayerStackOrder(data.issuer)) {
                        if(player !== game.currentPlayer && !player.isDead) {
                            game.entityHandler.takeDamage(player, data.cardAndBox, damageIfWhipWins); // "takes x damage": dealt by the game
                        }
                    }
                } else {
                    game.loot(game.currentPlayer, lootIfWhiffWins);
                }
                return true;
            };
            addReplacement(game, eventData, data, effect);
        });

        data.it.cleaners.push(() => {
            offWouldTakeDamage?.();
            offWouldTakeDamage = null;
        });
        return true;
    };
}

export function extraAttackAndDeathTriggerEffect(game: Game, dc: number): AsyncEffectFunction {
    return async (data:EffectData) => {
        let offDeath: (() => void) | null = null;
        let offTurnEnd: (() => void) | null = null;
        const issuer = game.currentPlayer;
        const target = (await data.selectAndRecord(game, issuer as Player, 1, 1, game.players.filter(p => p !== issuer && !p.isDead), toSerializedTranslation("pending.playerToAttack"), data.serializedCardAndBox, true, true)).selected[0];
        if(!target) return false;
        game.entityHandler.makePlayerAttackable(target, dc, data.cardAndBox);
        game.entityHandler.playerMustAttack(issuer, [target], data.it, false);
        offDeath = game.emitter.on("on:death:penalty", (eventData: OnDeathPenaltyData) => {
            if(eventData.eventIssuer !== target) return;
            eventData.itemsLost.forEach(item => {
                game.cardHandler.give(target, issuer, item);
            });
            eventData.itemsLost = [];
        });
        offTurnEnd = game.emitter.on("till:turn:end", ({ eventIssuer }) => {
                offDeath?.();
                offTurnEnd?.();
                offDeath = null;
                offTurnEnd = null;
        });

        return true;
    }
}

export function onlyRechargeableByOwnAbilitiesEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offRecharge: (() => void) | null = null;

        offRecharge = game.emitter.on("on:recharge", (eventData: OnRechargeData) => {
            if (data.it !== eventData.card) return;
            if(eventData.reason === data.it) return;
            eventData.shouldRecharge = false;
        });
        data.it.cleaners.push(() => {
            offRecharge?.();
            offRecharge = null;
        });
        return true;
    };
}

// NOT a triggered effect. This effect is always activated through the stack.
// Card text examples: "+X [stat] till end of turn" or "Gain +X [stat] this turn."
// This modifies the stat value directly rather than replacing an event.
export function temporaryStatModifierEffect(
    adders: ((entity: Entity, value: number, source: Card) => void)[],
    amount: number,
    game: Game,
    targetType: "selectionOnResolve",
    onResolveTargets?: TargetsSelector
): AsyncEffectFunction 
export function temporaryStatModifierEffect(
    adders: ((entity: Entity, value: number, source: Card) => void)[],
    amount: number,
    game: Game,
    targetType: "current" | "next" | "issuer" | "thisMonster",
    onResolveTargets?: TargetsSelector
): SyncEffectFunction 
export function temporaryStatModifierEffect(
    adders: ((entity: Entity, value: number, source: Card) => void)[],
    amount: number,
    game: Game,
    targetType: "current" | "next" | "issuer" | "thisMonster" | "selectionOnResolve",
    onResolveTargets?: TargetsSelector
): EffectFunction 
{
    return async (data:EffectData) => {
        let target = null;
        switch(targetType)
        {
            case "current":
                target = game.currentPlayer;
                break;
            case "next":
                target = data.next;
                if(target instanceof DiceRoll)
                    target = target.issuer;

                break;
            case "issuer":
                target = data.issuer;
                break;
            case "thisMonster": // "it" on a monster: the monster, even when a player is the issuer ("When an attack is declared on this, the active player …")
                target = data.issuer instanceof Monster ? data.issuer : game.monsters.find(m => m.card === data.it) ?? null;
                break;
            case "selectionOnResolve":
                if(!onResolveTargets)
                    throw new GameError("selectionOnResolve targetType requires an onResolveTargets function.", toSerializedTranslation("error.behaviorError", {error: "selectionOnResolve targetType requires an onResolveTargets function."}));
                if(data.issuer instanceof Player === false)
                    throw new GameError("selectionOnResolve targetType can only be used when issuer is a Player.", toSerializedTranslation("error.behaviorError", {error: "selectionOnResolve targetType can only be used when issuer is a Player."}));
                target = (await data.selectAndRecord(game, data.issuer, 1, 1, onResolveTargets.selector(data.issuer, data.it), toSerializedTranslation("pending.targetForThisEffect"), data.serializedCardAndBox, true, true)).selected[0];
                break;
            default:
                throw new GameError(`Invalid targetType ${targetType} for temporaryStatModifierEffect.`, toSerializedTranslation("error.behaviorError", {error: `Invalid targetType ${targetType} for temporaryStatModifierEffect.`}));
        }
        if(!target || !(target instanceof Entity))
            return false;
        const temp: TemporaryEffect = getTemporaryEffect(data);
        target.addTemporaryEffect(temp);

        for(const adder of adders)
            adder(target, amount, data.it);
        
        // Register cleanup to reverse at end of turn
        const offTurn = game.emitter.on("till:turn:end", () => {
            for(const adder of adders)
                adder(target, -amount, data.it);
            target.removeTemporaryEffect(temp);
            offTurn();
        });
        
        return true;
    };
}

export function rechargeCharacterOnFirstActivationEachRoundEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offUseChara: (() => void) | null = null;
        offUseChara = game.emitter.on("on:card:activated", (eventData: OnCardActivatedData) => {
            if(eventData.eventIssuer !== data.issuer) return;
            if(eventData.effectId !== "tap") return;
            if(data.issuer instanceof Player === false) return;
            if(eventData.item !== data.issuer.character) return;
            // Kept on the card: a level lost and regained (or a change of control) subscribes this again.
            const round = `${game.turnHandler.roundOf(data.issuer)}:${data.issuer.id}`;
            if(data.it.abilityUses.get("rechargeCharacterFirstActivation") === round) return;
            data.it.abilityUses.set("rechargeCharacterFirstActivation", round);
            game.cardHandler.recharge(data.issuer.character);
        });
        data.it.cleaners.push(() => {
            offUseChara?.();
            offUseChara = null;
        });
        return true;
    }
}            

export function randomDeathPenaltyItemEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offDeath: (() => void) | null = null;
        offDeath = game.emitter.on("on:death:penalty", (eventData: OnDeathPenaltyData) => {
            if(eventData.eventIssuer !== data.issuer) return;
            if(data.issuer instanceof Player === false) return;
            if(eventData.itemsLost.length === 0) return;
            const losableItems = data.issuer.inPlay.filter(card => card.eternal === false) as ItemCard[];
            shuffle<ItemCard>(game.random, losableItems);
            eventData.itemsLost = losableItems.slice(0, eventData.itemsLost.length);
        });
        data.it.cleaners.push(() => {
            offDeath?.();
            offDeath = null;
        });
        return true;
    }
}            

/**
 * "While you control this soul, …": the soul gives the player who controls it a lasting ability or a trigger. It is a
 * lasting ability (rules, static abilities don't use the stack): it starts as the soul is gained, as the abilities of a
 * card entering play do, so nothing can cancel it (a cancelled one left the player with the soul but not its ability).
 * What it sets up is in the card's cleaners: it ends as the soul is lost (removeSoul cleans the card up). A soul stolen
 * or given is lost, then gained: its new controller has the ability.
 * @param lasting false for an ability read by effectParser only (no lasting ability or trigger, e.g. "loot 1"): it
 * is put on the stack each time the soul is gained.
 */
export function whileYouControlThisSoulEffect(effectFunctions: EffectFunction[], game: Game, lasting: boolean = true): SyncEffectFunction {
    // The listener of the previous subscription: it is kept when the monster dies (its soul is gained afterwards),
    // so it must go when the card is subscribed again (e.g. drawn again), or the ability would apply twice.
    let stopPrevious: (() => void) | null = null;
    return (data: EffectData) => {
      if(data.it instanceof MonsterCard === false) return false;
        const soul = data.it;
        stopPrevious?.();
        let offGained: (() => void) | null = null;
        stopPrevious = () => { offGained?.(); offGained = null; };
        // The player who gained it, also as what it set up is undone once the soul is lost (they no longer have it).
        const dataFor = (gainer: Player) => new EffectData(soul, () => gainer, data.targets, data.visualEffectBox);
        const setUp = (gainer: Player): void => {
            // Pushed before what the ability sets up: cleanup() runs it once that is undone. removeSoul takes the soul
            // from the player before it cleans the card up: if they still have it, the card was cleaned up for another
            // reason, its monster's slot being refilled after its soul was gained (rules, Monster Death). They keep it.
            soul.cleaners.push(() => {
                if(gainer.souls.includes(soul)) setUp(gainer);
            });
            const newData = dataFor(gainer);
            for (const func of effectFunctions)
                void func(newData); // a lasting ability or a trigger: read by syncEffectParser
        };
        offGained = game.emitter.on("on:soul:gained", (eventData: OnSoulGainedOrRemovedData) => {
            if(eventData.soul !== soul) return;
            const gainer = eventData.eventIssuer;
            if(lasting) {
                setUp(gainer);
                return;
            }
            addPassiveEffectToStack(game, async () => {
                // Lost before this resolved (stolen, destroyed): the ability is no longer theirs.
                if(!gainer.souls.includes(soul)) return false;
                const newData = dataFor(gainer);
                for (const func of effectFunctions)
                    await func(newData);
                return true;
            }, data, "", data.visualEffectBox);
        });

        data.it.cleaners.push(() => {
            if(data.issuer.isDead) return;
            offGained?.();
            offGained = null;
        });


        return true;
    }
}

export function atStartAndDamageGivenDealDamageToRandomPlayerEffect(damage: number, game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offTurn: (() => void) | null = null;
        let offDamage: (() => void) | null = null;

        offTurn = game.emitter.on("on:turn:start", () => {
            const effect:EffectFunction = () => 
                {
                    const id = Math.floor(game.random() * game.players.length);
                    const target = game.players[id]!;
                    game.entityHandler.dealDamage(game.currentPlayer, target, data.cardAndBox, damage);
                    return true;
                }
            addPassiveEffectToStack(game, effect, data, "", data.visualEffectBox);
        });

        offDamage = game.emitter.on("on:damage:taken", (eventData: OnDamageTakenData) => {
            if (eventData.target !== data.issuer) return;
            if (eventData.damage === 0) return;
            if(eventData.source instanceof DiceRoll === false) return;
            const effect:EffectFunction = () => 
                {
                    const id = Math.floor(game.random() * game.players.length);
                    const target = game.players[id]!;
                    game.entityHandler.dealDamage(game.currentPlayer, target, data.cardAndBox, damage);
                    return true;
                }
            addPassiveEffectToStack(game, effect, data, "", data.visualEffectBox);
        });

        data.it.cleaners.push(() => {
            offTurn?.();
            offDamage?.();
            offTurn = null;
            offDamage = null;
        });

        return true;
    };
}
export function playersWithGutCountersHaveDCAndCanBeAttackedEffect(game: Game, dc: number): SyncEffectFunction {
    return (data: EffectData) => {
        let offCounterModified: (() => void) | null = null;
        const attackablePlayers: Set<Player> = new Set();

        for(const p of game.players) {
            if((p.counters.getIfDefined("gut") ?? 0) <= 0) continue;
            game.entityHandler.makePlayerAttackable(p, dc, data.cardAndBox);
            attackablePlayers.add(p);
        }

        offCounterModified = game.emitter.on("on:counter:modified", (eventData: OnCounterModifiedData) => {
            if(eventData.counterName !== "gut") return;
            if(eventData.receiver instanceof Player === false) return;
            if(eventData.newValue > 0 && eventData.previousValue <= 0) {
                game.entityHandler.makePlayerAttackable(eventData.receiver, dc, data.cardAndBox);
                attackablePlayers.add(eventData.receiver);
            }
           if(eventData.newValue <= 0 && eventData.previousValue > 0) {
                game.entityHandler.makePlayerUnattackable(eventData.receiver, data.cardAndBox);
                attackablePlayers.delete(eventData.receiver);
           }
        });

        data.it.cleaners.push(() => {
            offCounterModified?.();
            offCounterModified = null;
            for(const p of attackablePlayers)
                game.entityHandler.makePlayerUnattackable(p, data.cardAndBox);
            attackablePlayers.clear();
        });
        return true;
    }
}
export function onFirstKillMonsterYourTurnEffect(effectFunctions: EffectFunction[], game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offKill: (() => void) | null = null;
        let offTurnStart: (() => void) | null = null;

        offKill = game.emitter.on("on:death:monster", (eventData: OnDeathMonsterData) => {
            if(game.currentPlayer !== data.issuer) return;
            if (eventData.target !== data.issuer) return;
            // Kept on the card: a change of control and back (or a flip) subscribes this again.
            const turn = `${game.turnHandler.turnId}:${data.issuer.id}`;
            if(data.it.abilityUses.get("firstKillYourTurn") === turn) return;
            data.it.abilityUses.set("firstKillYourTurn", turn);
            const effect:EffectFunction = async (effectData: EffectData) => {
                let success = true;
                for (const func of effectFunctions)
                    success = success && await func(effectData);
                return success;
            };
            addPassiveEffectToStack(game, effect, data, "First time you kill a monster on your turn.");
        });

        data.it.cleaners.push(() => {
            offKill?.();
            offTurnStart?.();
            offKill = null;
            offTurnStart = null;
        });

        return true;
    }
}

export function preventDamageNotOnYourTurnEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offDamage: (() => void) | null = null;

        offDamage = game.emitter.on("on:damage:would-take", (eventData: OnDamageWouldTakeData) => {
            const { eventIssuer, damageArray } = eventData;
            if (data.issuer !== eventIssuer) return;
            if(game.currentPlayer === data.issuer) return;
            const effect:EffectFunction = () => 
                {
                    eventData.damageArray[0] = 0;
                    return true;
                }
            addReplacement(game, eventData, data, effect);
        });
        data.it.cleaners.push(() => {
            offDamage?.();
            offDamage = null;
        });
        return true;
    };
}

export function cancelLootCardThatTargetsYouEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offLoot: (() => void) | null = null;
        let offTurnEnd: (() => void) | null = null;
        // Kept on the card: a change of control and back (or a flip) subscribes this again.
        const thisTurn = (): string => `${game.turnHandler.turnId}:${String((data.issuer as { id?: string }).id)}`;

        offLoot = game.emitter.on("on:loot:played", (eventData: OnLootPlayedData) => {
            const { eventIssuer, card, targets, stackId } = eventData;
            if (data.issuer === eventIssuer) return;
            if (data.it.abilityUses.get("cancelLootTargetingYou") === thisTurn()) return;
            if (!targets.some(target => target.id === data.issuer?.id || (target instanceof Card && game.getOwner(target) === data.issuer))) return;
            const effect = async (effectData: EffectData): Promise<boolean> => {
                const element = game.stack.elements.find(el => el.stackId === stackId);
                if(element === undefined) return false;
                if (!(effectData.issuer instanceof Player)) return false;
                // "you may cancel it"
                const selection = await effectData.selectAndRecord(game, effectData.issuer, 0, 1, [data.it], toSerializedTranslation("pending.useItemEffect", { card: data.it.nameKey }), data.serializedCardAndBox, false, true, false);
                if (selection.selected.length === 0) return false;
                game.cancelStackElement(element);
                return true;
            }
            addPassiveEffectToStack(game, effect, data, "Cancel the first loot card that targets you each turn.");
            data.it.abilityUses.set("cancelLootTargetingYou", thisTurn());
        });
        data.it.cleaners.push(() => {
            offLoot?.();
            offLoot = null;
            offTurnEnd?.();
            offTurnEnd = null;
        });
        return true;
    };
}

/**
 * Set coin gain to 0, but add it as a target for other effects to reference.
 * @param effectFunctions 
 * @param game 
 * @param description 
 * @returns 
 */
export function interceptFirstGainCoinYourTurnEffect(effectFunctions: EffectFunction[],
    game: Game, description: string): SyncEffectFunction {
    return (data: EffectData) => {
        let offDamage: (() => void) | null = null;
        let offTurn: (() => void) | null = null;

        // Kept on the card: a change of control and back (or a flip) subscribes this again.
        const thisTurn = (): string => `${game.turnHandler.turnId}:${String((data.issuer as { id?: string }).id)}`;
        const used = (): boolean => data.it.abilityUses.get("firstCoinGainYourTurn") === thisTurn();
        offDamage = onGainReplacement(game, "on:coin:gained", (eventData: OnCoinWouldGainData) => {
            if (data.issuer !== eventData.eventIssuer) return;
            if (game.currentPlayer !== data.issuer) return;
            if(used()) return;
            addReplacement(game, eventData, data, () => {
                const coinGained = eventData.coinGained;
                if(coinGained[0]! <= 0) return false;
                data.it.abilityUses.set("firstCoinGainYourTurn", thisTurn());
                const newData: EffectData = new EffectData(data.it, data.issuerProvider, [[coinGained[0]]], data.visualEffectBox);
                coinGained[0] = 0;
                // The roll uses the stack: the ¢ are gained when it resolves.
                addPassiveEffectToStack(game, active.combineEffectFunctions(effectFunctions), newData, description);
                return true;
            });
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offDamage?.();
            offTurn?.();
            offDamage = null;
            offTurn = null;
        });
        return true;
    };
}

// Associated with the coin gained replacement effect. It is therefore also considered as a replacement effect.
export function lvlXaddListenerEffect(
    functions: SyncEffectFunction[],
    lvl: number,
    game: Game): SyncEffectFunction {

    // LV abilities are abilities the object has at that level (rules, Levels), not triggers: they apply as soon as
    // the level is reached, without using the stack (they can't be cancelled).
    return (data: EffectData) => {
        let active = false;
        // Cleaners registered by the level effects themselves, owned here so they can be run when the level drops.
        let levelCleaners: (() => void)[] = [];

        const activate = (): void => {
            if (active) return;
            const before = data.it.cleaners.length;
            for (const func of functions)
                func(data);
            levelCleaners = data.it.cleaners.splice(before);
            active = true;
        };

        const deactivate = (): void => {
            if (!active) return;
            for (const cleaner of levelCleaners.toReversed())
                cleaner();
            levelCleaners = [];
            active = false;
        };

        if (data.it.counters.value("normal") >= lvl)
            activate();

        const offCounter = game.emitter.on("on:counter:modified", (eventData: OnCounterModifiedData) => {
            if (data.issuer !== eventData.eventIssuer && data.it !== eventData.receiver) return;
            if (data.it.counters.value("normal") >= lvl)
                activate();
            else
                deactivate();
        });

        data.it.cleaners.push(() => {
            offCounter();
            deactivate();
        });
        return true;
    };
}

// REPLACEMENT EFFECT: Continuous stat modification - does not use the stack.
export function permanentStatModifierEffect(
    adders: ((player: Player, value: number, source: Card) => void)[],
    amount: number,
    game: Game
): SyncEffectFunction {
    return (data: EffectData) => {
        if (amount < 0)
            throw new GameError("permanentStatModifierEffect amount must be non-negative.", toSerializedTranslation("error.behaviorError", {error: "permanentStatModifierEffect amount must be non-negative."}));
        // Apply the stat modification
        const target = chosenEntityOrIssuer(data);
        // A monster that left its slot before this resolved ("Each time this kills a player, … This gains +1 [atk]", on the
        // stack as it is put into discard): it gains nothing, as its cleaners already ran and none would undo the gain.
        // By its card: put in the monster deck meanwhile ("When this dies, repeat 3 times: This gains +3 [atk]. … put this
        // in the monster deck …"), the card no longer names that monster as its entity.
        if (target instanceof Monster && (target === data.it.entity || target.card === data.it) && !game.monsters.includes(target))
            return false;
        for (const adder of adders)
            adder(target, amount, data.it);

        data.it.cleaners.push(() => {
            for (const adder of adders)
                adder(target, -amount, data.it);
        });

        return true;
    };
}

export function rollAndMayChangeNextRollForThis(game: Game): SyncParsedEffect {
    return {
        effectFunction:(data: EffectData): boolean => {
            if(!(data.issuer instanceof Player))
                throw new GameError("rollAndMayChangeNextRollForThis issuer should be a player.", toSerializedTranslation("error.behaviorError", {error: "rollAndMayChangeNextRollForThis issuer should be a player."}));
            let offEndTurn: (() => void) | null = null;
            let offRoll: (() => void) | null = null;

            const savedRoll = game.rollDice(data.issuer, data.it);
            const effect = (effectData: EffectData): boolean => {
                offRoll = game.emitter.on("on:dice:being-rolled", ({ diceRoll }) => {
                    if(diceRoll.card === data.it || diceRoll.issuer !== data.issuer)
                        return; // only your own next roll uses it up
                    const effect:EffectFunction = async (effectData: EffectData): Promise<boolean> => {
                        if(!(data.issuer instanceof Player))
                            throw new GameError("rollAndMayChangeNextRollForThis issuer should be a player.", toSerializedTranslation("error.behaviorError", {error: "rollAndMayChangeNextRollForThis issuer should be a player."}));
                        if (diceRoll.issuer !== data.issuer) return false;
                        if( savedRoll === diceRoll) return false;
                        if(savedRoll.value !== diceRoll.value)
                        {
                            const newValue = (await data.selectAndRecord(game, data.issuer, 1, 1, [diceRoll.value, savedRoll.value], toSerializedTranslation("pending.resultOfDiceRoll"), data.serializedCardAndBox, true, true)).selected[0]!;
                            diceRoll.value = newValue;
                        }
                        return true;
                    }
                    addPassiveEffectToStack(game, effect, data, "Choose the result of this dice roll.");
                    offRoll!();
                    offRoll = null;
                    offEndTurn!();
                    offEndTurn = null;
                });
                return true;
            };
            savedRoll.attachEffect(effect, data.it, data.targets, data.issuer);

            offEndTurn = game.emitter.on("till:turn:end", ({ eventIssuer }) => {
                offRoll?.();
                offRoll = null;
                offEndTurn?.();
                offEndTurn = null;
            });
            return true;
        }, targetSelectors: []
    };
}

export function combatDamageModifierOnAttackRollEffect(game: Game, attackRolls: number[], modifier: number | "double", side: "taken" | "dealt"): SyncEffectFunction {
    return (data: EffectData) => {
        let offDamage: (() => void) | null = null;

        offDamage = game.emitter.on("on:attack:roll:modifier", (eventData: OnRollData) => {
            const { eventIssuer, dice} = eventData;
            if (eventIssuer !== data.issuer) return;
            if (!attackRolls.includes(dice.value)) return;
            if(side === "taken"){
                if (modifier === "double") {
                    dice.damageReceivedMultiplier! *= 2;
                } else {
                    dice.additionalDamageReceived += modifier;
                }
            }
            if(side === "dealt"){
                if (modifier === "double") {
                    dice.damageDealtMultiplier! *= 2;
                } else {
                    dice.additionalDamageDealt += modifier;
                }
            }
        });

        data.it.cleaners.push(() => {
            offDamage?.();
        });
        return true;
    };
}

export function endTurnOnAttackRollXEffect(game: Game, rollValue: number) {
    return (data: EffectData): boolean => {
        let offDamage: (() => void) | null = null;

        offDamage = game.emitter.on("on:attack:roll", (eventData: OnRollData) => {
            const { eventIssuer, dice } = eventData;
            if (eventIssuer !== data.issuer) return;
            if (dice.value !== rollValue) return;
            addPassiveEffectToStack(game, active.endTurnAndResetStackEffect(game), data, `End your turn on attack roll of ${rollValue}.`);
        });

        data.it.cleaners.push(() => {
            offDamage?.();
        });
        return true;
    };
}

export function cancelNextDeathOfAPlayer(game: Game, description: string): AsyncEffectFunction{
    return async (data: EffectData) => {
        const target = data.next;

        if(game.entityHandler.preventDeath(target) && game.currentPlayer === target)
        {
            await active.endTurnAndResetStackEffect(game)(data);
            return true;
        }
        let offDeath: (() => void) | null = null;
        let offEndTurn: (() => void) | null = null;
        const temp: TemporaryEffect = getTemporaryEffect(data);
        target.addTemporaryEffect(temp);

        const clean: ()=> void =()=>
        {
            target.removeTemporaryEffect(temp);
            offDeath?.();
            offDeath = null;
            offEndTurn?.();
            offEndTurn = null;
        }
        offDeath = game.emitter.on("on:death:would-death", (eventData) => {
            const eventIssuer = eventData.eventIssuer;
            if(eventIssuer !== target)
                return false;
            addReplacement(game, eventData, data, async () => {
                game.entityHandler.preventDeath(target);
                if(game.currentPlayer === target)
                    await active.endTurnAndResetStackEffect(game)(data);
                clean();
                return true;
            });
        });
        offEndTurn = game.emitter.on("till:turn:end", ()=>{clean();});
        return true;
    };
}

export function chooseMonsterWhenAnotherPlayerAttacksMonsterEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offAttack: (() => void) | null = null;
        offAttack = game.emitter.on("on:attack:declared:monster", ({ eventIssuer, monster }) => {
            if (eventIssuer === data.issuer) return;
            const effect: EffectFunction = async (effectData: EffectData) => {
                const monsters = game.encounters.monsters.filter(m => game.actions.canDeclareAttackOnEntity(eventIssuer, m, false) === true);
                if(monsters.length === 0) return false;
                if(!data.issuer || !(data.issuer instanceof Player))
                    throw new GameError("chooseMonsterWhenAnotherPlayerAttacksMonsterEffect issuer should be a player.", toSerializedTranslation("error.behaviorError", {error: "chooseMonsterWhenAnotherPlayerAttacksMonsterEffect issuer should be a player."}));
                const selected = (await data.selectAndRecord(game, data.issuer, 0, 1, monsters, toSerializedTranslation("pending.monsterToBeAttacked"), data.serializedCardAndBox, true, true)).selected;
                if(selected.length === 0) return false;
                const newMonster = selected[0]!;
                monster[0] = newMonster;
                return true;
            }             
            addPassiveEffectToStack(game, effect, data, `Choose which monster ${eventIssuer.id} attacks.`);
        });
        data.it.cleaners.push(() => {
            offAttack?.();
            offAttack = null;
        });
        return true;
    };
}


export function rollXChoose1Effect(game: Game, x: number, exactlyOnce: boolean, chooserType: "issuer" | "left"): SyncEffectFunction {
    return (data: EffectData) => {
        let offRoll: (() => void) | null = null;
        offRoll = game.emitter.on("on:dice:being-rolled", ({ eventIssuer, diceRoll }) => {
            const effect:EffectFunction = async (effectData: EffectData) => {
                const values = [diceRoll.value];
                for(let i = 0; i < x - 1; i++)
                    values.push(new DiceRoll(game.random, eventIssuer, diceRoll.data).value); // not an additional roll
                // "You" on a monster's card is the active player.
                const chooser = chooserType === "issuer" ? (data.issuer instanceof Player ? data.issuer : game.currentPlayer) : game.turnHandler.getPlayerTo(eventIssuer, "left");
                if(!(chooser instanceof Player))
                    throw new GameError("rollXChoose1Effect issuer should be a player.", toSerializedTranslation("error.behaviorError", {error: "rollXChoose1Effect issuer should be a player."}));
                const newValue = (await data.selectAndRecord(game, chooser, 1, 1, values, toSerializedTranslation("pending.resultOfDiceRoll"), data.serializedCardAndBox, true, true)).selected[0]!;
                diceRoll.value = newValue;
                return true;
            }

            addPassiveEffectToStack(game, effect, data, "Choose the result of the next dice roll among four results.");
            if(exactlyOnce)
            {
                offRoll?.();
                offRoll = null;
            }
        });
        // "The next time …" lasts till that roll, its card in play or not (an effect that resolved): no cleaner on it.
        if(!exactlyOnce)
            data.it.cleaners.push(() => {
                offRoll?.();
                offRoll = null;
            });
        return true;
    };
}

/**
 * "The next shop item you purchase this turn costs x¢" (anyPlayer: "the first shop item a player purchases this turn").
 * A price for that player only, not the shop's price: the next shop item they purchase (not the top of the treasure
 * deck, which isn't a shop item) costs x. It ends with this turn even when given during the end phase (e.g. Credit
 * Card activated after the end of turn triggers), at the latest step of the turn.
 */
export function nextShopItemThisTurnCosts(game: Game, cost: number, anyPlayer: boolean = false): SyncEffectFunction {
    return (data: EffectData) => {
        const player = anyPlayer || !(data.issuer instanceof Player) ? null : data.issuer;
        const override = { player, price: cost, turnId: game.turnHandler.turnId };
        game.shop.priceOverrides.push(override);
        let offPurchase: (() => void) | null = null;
        let offEndTurn: (() => void) | null = null;

        const clean = (): void => {
            const index = game.shop.priceOverrides.indexOf(override);
            if (index >= 0) game.shop.priceOverrides.splice(index, 1);
            offPurchase?.();
            offEndTurn?.();
            offPurchase = null;
            offEndTurn = null;
        };
        offPurchase = game.emitter.on("on:purchase:success", ({ eventIssuer, index }) => {
            if (index === "top") return;
            if (player !== null && eventIssuer !== player) return;
            clean();
        });
        offEndTurn = game.emitter.on("till:turn:end", clean);
        return true;
    };
}

// REPLACEMENT EFFECT: Continuous priority modification - does not use the stack.
export function noPriorityPassesOnYourTurnEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const issuer = data.issuer;
        if(!(issuer instanceof Player))
            throw new GameError("noPriorityPassesOnYourTurnEffect can only be applied to Players.", toSerializedTranslation("error.behaviorError", {error: "noPriorityPassesOnYourTurnEffect can only be applied to Players."}));

        // Apply immediately if this effect starts during issuer's turn.
        if (game.currentPlayer === issuer) {
            game.entityHandler.applyLootOrActivateRestrictionForCurrentTurn(issuer);
        }

        const offStartTurn = game.emitter.on("on:turn:start", ({ eventIssuer }) => {
            if (eventIssuer !== issuer) return;
            game.entityHandler.applyLootOrActivateRestrictionForCurrentTurn(issuer);
        });
        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            if(game.currentPlayer === issuer)
                game.entityHandler.applyLootOrActivateRestrictionForCurrentTurn(issuer, -1);
            offStartTurn();
        });
        return true;
    };
}

// REPLACEMENT EFFECT: Continuous priority modification - does not use the stack.
export function noPriorityPassesTillEndOfTurnEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const offEndTurn: (() => void) | null = null;
        const issuer = data.issuer;
        if(!(issuer instanceof Player))
            throw new GameError("noPriorityPassesTillEndOfTurnEffect can only be applied to Players.", toSerializedTranslation("error.behaviorError", {error: "noPriorityPassesTillEndOfTurnEffect can only be applied to Players."}));

        // Lasts till end of turn, when every player's turn flags are reset; no card cleaner: the effect of the
        // resolved loot doesn't end when the card leaves the discard (rule 351), and a -1 then would lift another restriction.
        game.entityHandler.applyLootOrActivateRestrictionForCurrentTurn(issuer);
        return true;
    };
}

/** The "each item has ↷ … and loses all other abilities" effects in play, by game: each makes its missing D6s again. */
const isaacEffectsByGame = new WeakMap<Game, Set<() => void>>();
function activeIsaacEffects(game: Game): Set<() => void> {
    let set = isaacEffectsByGame.get(game);
    if (set === undefined) { set = new Set(); isaacEffectsByGame.set(game, set); }
    return set;
}

/**
 * Makes one of those effects' D6s (again), one at a time. Making an item a D6 ends its own abilities: one saying it too
 * gives back the abilities of the items it made D6s, and those saying it want their D6s again. What is wanted meanwhile
 * is made after it, for a few rounds: cards saying it make each other D6s, which could go on forever (four of them
 * overflowed the call stack).
 */
const isaacWanted = new WeakMap<Game, Set<() => void>>();
function makeIsaacD6s(game: Game, make: () => void): void {
    const wanted = isaacWanted.get(game);
    if (wanted !== undefined) { wanted.add(make); return; }
    const asked = new Set<() => void>();
    isaacWanted.set(game, asked);
    try {
        make();
        for (let round = 0; round < 8 && asked.size > 0; round++) {
            const now = [...asked];
            asked.clear();
            for (const other of now) other();
        }
    } finally { isaacWanted.delete(game); }
}

export function isaacEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        // A change of control isn't leaving play (rules): the D6s it made stay D6s. Undoing them meanwhile would give
        // another card saying it its abilities back, which then makes this one a D6 (it is no source of its own D6s).
        // Subscribed again for the new controller, it takes what it kept.
        const kept = data.it.tags.isaacKept as { cleaner: () => void, consumed: boolean } | undefined;
        if (kept !== undefined) {
            delete data.it.tags.isaacKept;
            kept.consumed = true;
            data.it.cleaners.push(kept.cleaner);
            return true;
        }
        let offAddInPlay: (() => void) | null = null;
        // done is set when the item leaves play (its cleaners ran): nothing is left to restore then.
        const restores: { item: ItemCard, restore: () => boolean, done: boolean }[] = []
        // make a copy of b2-the_d6 card, even if it is not in the game.
        const d6 = game.decks.eternal._set.cards.find(c => c.slug === "b2-the_d6");
        if( d6 === undefined)
            return false;
        // Only the reroll ability, not "At the end of your turn, recharge this."
        const rerollOutcome = d6.effectOutcomes.find(o => o.includes("[Tap Effect]"));
        if (rerollOutcome === undefined)
            return false;

        // Turns the item into a D6 with only the reroll ability, and makes it eternal.
        // The item's own effects must already be unsubscribed; the caller subscribes the new ones.
        // Not the card saying it (an item: as it entered play it wasn't in play; once its abilities are subscribed again,
        // by a copy ending, it would be a D6 without them), nor one leaving play (two cards saying it: the one leaving
        // gives the other its abilities back, which would make the one leaving a D6 as it is discarded).
        const affected = (item: ItemCard): boolean => item !== data.it && !item.tags.leavingPlay;
        const transform = (item: ItemCard): void => {
            if (!affected(item)) return;
            // Already a D6: it stays one when it changes control.
            if (restores.some(entry => entry.item === item && !entry.done)) return;
            const wasEternal = item.eternal;
            item.setEternal(true);
            const { restore } = item.becomesCopyOf(d6, (card) => {
                card.effectOutcomes = [rerollOutcome];
                game.cardHandler.attachEffectsToCard(card, true);
            }, () => game.emit("on:card:copy:changed", { eventIssuer: game.getOwner(item), card: item }, false));
            const entry = { item, restore, done: false };
            // Part of the copy: kept when the item changes control.
            item.pushCopyCleaner(() => {
                item.setEternal(wasEternal);
                entry.done = true;
            });
            restores.push(entry);
        };

        for (const player of game.players)
            player.changeName(toSerializedTranslation( "common.content", { content: "Isaac" }), data.it);
        // Made now, or after the D6s being made (see makeIsaacD6s), if this is still in play then.
        let ended = false;
        makeIsaacD6s(game, () => {
            if (ended) return;
            for (const player of game.players)
                for(const item of [...player.inPlay])
                {
                    if (!player.inPlay.includes(item) || !affected(item)) continue;
                    if (restores.some(entry => entry.item === item && !entry.done)) continue;
                    // Unsubscribe the item's own abilities, like loseAllAbilities does. It may stay a copy (e.g. Modeling Clay) under the D6.
                    item.unsubscribeOwnAbilities(); // a loss of all abilities (Cow on a Trash Farm) goes on
                    transform(item);
                    item.resubscribe(() => player);
                }
        });

        // Entering items are subscribed by addInPlay right after this event.
        offAddInPlay = game.emitter.on("on:enter:play", ({ card }) => {
            if (!(card instanceof ItemCard)) return;
            transform(card);
        });
        // A copy the item was before the D6 ending also ends the D6 made on top of it (Is You's gained abilities ending
        // as its controller's turn starts): it becomes a D6 again.
        const reapplyNow = (): void => {
            if (ended) return;
            for (const player of game.players)
                for (const item of [...player.inPlay]) {
                    if (!player.inPlay.includes(item)) continue;
                    if (!affected(item) || restores.some(entry => entry.item === item && !entry.done)) continue;
                    item.unsubscribeOwnAbilities();
                    transform(item);
                    item.resubscribe(() => player);
                }
        };
        const reapply = (): void => makeIsaacD6s(game, reapplyNow);
        let offTurnStart: (() => void) | null = game.emitter.on("on:turn:start", reapply);
        activeIsaacEffects(game).add(reapply);

        // Store cleanup function on the card for when it's removed/destroyed
        const cleaner = (): void => {
            if (data.it.tags.changingControl === true) {
                const keep = { cleaner, consumed: false };
                data.it.tags.isaacKept = keep;
                // Not subscribed again (its abilities lost meanwhile): it ends as the item arrives.
                const previous = data.it.tags.controlChangeCleanup as (() => void) | undefined;
                data.it.tags.controlChangeCleanup = (): void => {
                    previous?.();
                    if (keep.consumed) return;
                    keep.consumed = true;
                    delete data.it.tags.isaacKept;
                    cleaner();
                };
                return;
            }
            ended = true;
            for (const player of game.players)
                player.removeName(data.it);
            offAddInPlay?.();
            offAddInPlay = null;
            offTurnStart?.();
            offTurnStart = null;
            activeIsaacEffects(game).delete(reapply);
            for(const entry of restores)
            {
                if (entry.done) continue;
                if (entry.restore()) continue; // subscribed the item's abilities again itself
                const owner = game.getOwner(entry.item, "inplay");
                if (owner !== null)
                    entry.item.resubscribe(() => owner);
            }
            // Another card saying it (given its abilities back by the restores above, as it was one of these D6s) made
            // D6s of items not restored yet: restoring them took those off too. Each other one makes its D6s again.
            for (const other of [...activeIsaacEffects(game)])
                if (activeIsaacEffects(game).has(other)) other();
        };
        data.it.cleaners.push(cleaner);
        return true;
    };
}

export function chickenEffect(game: Game, evasion: number): SyncEffectFunction {
    return (data: EffectData) => {
        let offStartTurn: (() => void) | null = null;
        
        const target = data.next as Player;
        if(!(target instanceof Player))
            throw new GameError("chickenEffect can only be applied to Players.", toSerializedTranslation("error.behaviorError", {error: "chickenEffect can only be applied to Players."}));

        target.changeName(toSerializedTranslation( "name.chicken"), data.it);
        game.entityHandler.makePlayerAttackable(target, evasion, data.cardAndBox);
        if(target !== game.currentPlayer)
            game.entityHandler.playerMustAttack(game.currentPlayer, [target], data.it, true);
        
        offStartTurn = game.emitter.on("on:turn:start", ({ eventIssuer }) => {
            if (eventIssuer !== target){
                game.entityHandler.playerMustAttack(eventIssuer, [target], data.it, true);

            }else{
                game.entityHandler.makePlayerUnattackable(target, data.cardAndBox);
                target.removeName(data.it);
                offStartTurn?.();
                offStartTurn = null;
            }
        });
        return true;
    };
}

// REPLACEMENT EFFECT: Modifies damage before it's taken - does not use the stack.
// Replaces damage amount with a specific value.
export function setNextDamageToXEffect(setTo: number, game: Game): SyncEffectFunction {
    return (data:EffectData) => {
        let offDamage: (() => void) | null = null;
        let offTurn: (() => void) | null = null;
        const temp: TemporaryEffect = getTemporaryEffect(data);
        const target = chosenEntityOrIssuer(data);
        target.addTemporaryEffect(temp);

        const cleanup = (): void => {
            target.removeTemporaryEffect(temp);
            offDamage?.();
            offTurn?.();
            offDamage = null;
            offTurn = null;
        };
        // Listen for the next damage event on this player
        offDamage = game.emitter.on("on:damage:would-take", (eventData: OnDamageWouldTakeData) => {
            const { eventIssuer, damageArray } = eventData;
            if (target !== eventIssuer) return;
            addReplacement(game, eventData, data, () => {
                damageArray[0] = Math.min(damageArray[0] ?? 0, setTo); // reduced to, never raised to
                cleanup(); // one-shot
                return true;
            });
        });
        // Expire at end of turn if unused
        offTurn = game.emitter.on("till:turn:end", cleanup);
        return true;
    };
}

// REPLACEMENT EFFECT: Continuous stat modification on your turn - does not use the stack.
export function onYourTurnModifier(
    adders: ((player: Player, value: number, source: Card) => void)[],
    amount: number,
    game: Game
): SyncEffectFunction {
    return (data: EffectData) => {
        let active = false;
        // Not while the game is being set up (starting items): the first turn's counters are set as it starts, which
        // would wipe the bonus; on:turn:start applies it then.
        if(game.currentPlayer === data.issuer && game.turnStep !== "settingUp") {
            // Apply the stat modification
            const target = chosenEntityOrIssuer(data);
            active = true;
            for (const adder of adders)
                adder(target, amount, data.it);
        }

        let offTurn = game.emitter.on("on:turn:start", (eventData: OnTurnStartData) => {
            const { eventIssuer } = eventData;
            // Already applied if this entered play on its owner's turn before on:turn:start (e.g. starting treasure).
            if (eventIssuer !== data.issuer || active) return;
            const target = chosenEntityOrIssuer(data);
            active = true;
            for (const adder of adders)
                adder(target, amount, data.it);
        });
        let offTurnEnd = game.emitter.on("till:turn:end", (eventData: OnTurnEndData) => {
            const { eventIssuer } = eventData;
            if (eventIssuer !== data.issuer) return;
            const target = chosenEntityOrIssuer(data);
            
            if(active)
            {
                active = false;
                for (const adder of adders)
                    adder(target, -amount, data.it);
            }
        });

        // Store cleanup function on the card for when it's removed/destroyed

        data.it.cleaners.push(() => { 
            if (game.currentPlayer === data.issuer && active) {
                const target = chosenEntityOrIssuer(data);
                active = false;
                for (const adder of adders)
                    adder(target, -amount, data.it);
            }
            offTurn();
            offTurn = (): null => null;
            offTurnEnd();
            offTurnEnd = (): null => null;
        });

        return true;
    };
}

export function preventAllDamageAndEndTurnOnRollEffect(game: Game, rollValues: number[]): SyncEffectFunction {
    if(rollValues.length !== 2)
        throw new GameError("preventAllDamageAndEndTurnOnRollEffect requires exactly 2 roll values.", toSerializedTranslation("error.behaviorError", {error: "preventAllDamageAndEndTurnOnRollEffect requires exactly 2 roll values."}));
    const minValue = Math.min(...rollValues);
    const maxValue = Math.max(...rollValues);
    return (data: EffectData) => {
        let offDamageWouldBeTaken: (() => void) | null = null;
        let offRoll: (() => void) | null = null;
        let offEndTurn: (() => void) | null = null;

        offRoll = game.emitter.on("on:dice:resolved", (eventData: OnRollData) => {
            const { eventIssuer, dice } = eventData;
            if (eventIssuer !== data.issuer) return;
            if(dice.value < minValue || dice.value > maxValue) return;
            addPassiveEffectToStack(game, active.endTurnAndResetStackEffect(game), data, `End your turn on dice roll of ${dice.value}.`);
        });

        offDamageWouldBeTaken = game.emitter.on("on:damage:would-take", (eventData: OnDamageWouldTakeData) => {
            if (eventData.eventIssuer !== data.issuer) return;
            addReplacement(game, eventData, data, () => {
                eventData.damageArray[0] = 0;
                return true;
            });
        });

        offEndTurn = game.emitter.on("till:turn:end", ({ eventIssuer }) => {
            offRoll?.();
            offEndTurn?.();
            offDamageWouldBeTaken?.();
            offEndTurn = null;
            offRoll = null;
            offDamageWouldBeTaken = null;
        });

        return true;
    };
}

export function firstAttackRollsModifierEffect(game: Game, modifier: number, rollNumbers: number[]): SyncEffectFunction {
    return (data: EffectData) => {
        let offAttackRoll: (() => void) | null = null;
        let offTurnStart: (() => void) | null = null;
        let active = false;
        const issuer = data.issuer;
        if(!(issuer instanceof Player))
            return false;
        function activate() {
            if(active) return;
            if(!(issuer instanceof Player))
                return false;
            active = true;
            issuer.addAttackDiceModifier(modifier);
        }
        function deactivate() {
            if(!active) return;
            if(!(issuer instanceof Player))
                return false;
            active = false;
            issuer.addAttackDiceModifier(-modifier);
        }
        if(rollNumbers.includes(issuer.attackRollThisTurn + 1)) // may enter play after some attack rolls this turn
            activate()

        offTurnStart = game.emitter.on("on:turn:start", (eventData: OnTurnStartData) => {
            const { eventIssuer } = eventData;
            activate();
            if (eventIssuer !== data.issuer) return;
        });

        offAttackRoll = game.emitter.on("on:dice:resolved", (eventData: OnRollData) => {
            const { eventIssuer, dice } = eventData;
            if (eventIssuer !== data.issuer) return;
            if(dice.attackData === null) return;
            if(eventIssuer instanceof Player === false) return;
            activate();
            if(rollNumbers.includes(eventIssuer.attackRollThisTurn + 1) === false) deactivate();
        });
        // A roll removed before resolving (cancelled, fizzled) still counts: set the modifier for the roll being made.
        const offBeingRolled = game.emitter.on("on:dice:being-rolled", ({ eventIssuer, diceRoll }) => {
            if (eventIssuer !== data.issuer || !diceRoll.attackRoll) return;
            if(rollNumbers.includes(issuer.attackRollThisTurn)) activate();
            else deactivate();
        });

        data.it.cleaners.push(() => {
            deactivate();
            offAttackRoll?.();
            offAttackRoll = null;
            offTurnStart?.();
            offTurnStart = null;
            offBeingRolled();
        });
        return true;
    };
}

export function attackRollCountsAsMissEffect(game: Game, rollValues: number[]): SyncEffectFunction {
    return (data: EffectData) => {
        let offAttackRoll: (() => void) | null = null;

        offAttackRoll = game.emitter.on("on:attack:roll:modifier", (eventData: OnRollData) => {
            const { eventIssuer, dice } = eventData;
            if (eventIssuer !== data.issuer) return;
            if(dice.attackData === null) return;
            for (const value of rollValues)
                dice.attackData.forcedMisses.add(value);
        });
        data.it.cleaners.push(() => {
            offAttackRoll?.();
            offAttackRoll = null;
        });
        return true;
    };
}

export async function giveCurseToEffect(restEffectFunction: EffectFunction, game: Game, data: EffectData, giveTo: Player): Promise<void> {
    if(!(data.it instanceof MonsterCard))
            throw new GameError("Curse effect can only be applied by MonsterCards.", toSerializedTranslation("error.behaviorError", {error: "Curse effect can only be applied by MonsterCards."}));
            
    // Add the curse to their in play area.
    await game.cardHandler.addCurse(giveTo, data.it);
    // Apply the rest of the effect.
    await restEffectFunction(new EffectData(data.it, () => giveTo, [], data.visualEffectBox));
    discardCurseWhenOwnerDies(game, data, giveTo);
}

/**
 * Curse: "When you die, put this into discard." A triggered ability (rules, Keyworded Abilities): it goes on the stack,
 * before the death penalty (no timing given, rules, Player Death). Listens until the curse leaves play.
 */
function discardCurseWhenOwnerDies(game: Game, data: EffectData, owner: Player): void {
    if(!(data.it instanceof MonsterCard))
        throw new GameError("Curse effect can only be applied by MonsterCards.", toSerializedTranslation("error.behaviorError", {error: "Curse effect can only be applied by MonsterCards."}));
    const curse = data.it;
    data.it.cleaners.push(game.emitter.on("on:death:before-penalty", (eventData: OnDeathBeforePenaltyData) => {
        if (eventData.eventIssuer !== owner) return;
        const effect = (): boolean => {
            if (!owner.curses.includes(curse)) return false; // already gone
            game.cardHandler.discard(curse); // first: "if this would be put into discard, instead..." (Curse Of The Soulless) still applies
            if (owner.curses.includes(curse)) game.cardHandler.removeCurse(owner, curse); // not discarded (discard takes it out of its curses)
            return true;
        };
        addPassiveEffectToStack(game, effect, new EffectData(curse, () => owner, [], data.visualEffectBox), "Curse: when you die, put this into discard.");
    }));
}

export function playWithTopLootRevealedAndCanPlayTopEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offTurnEnd: (() => void) | null = null;
        const issuer = data.issuer;
        if(!(issuer instanceof Player))
            return false;
        issuer.addCanPlayTopOfLootDeck(1);
        for (const player of game.players) {
            player.addCanSeeTopOfLootDeck(1);
        }
        offTurnEnd = game.emitter.on("till:turn:end", ({ eventIssuer }) => {
            for (const player of game.players) {
                player.addCanSeeTopOfLootDeck(-1);
            }
            issuer.addCanPlayTopOfLootDeck(-1);
            offTurnEnd?.();
            offTurnEnd = null;
        });
        return true;
    };
}

export function curseEffect(restEffectFunction: SyncEffectFunction, game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if(!(data.issuer instanceof Player))
            throw new GameError("Curse effect can only be applied to Players.", toSerializedTranslation("error.behaviorError", {error: "Curse effect can only be applied to Players."}));

        discardCurseWhenOwnerDies(game, data, data.issuer);

        restEffectFunction(new EffectData(data.it, () => data.issuer, [], data.visualEffectBox));
        return true;
    }
}

// REPLACEMENT EFFECT: Continuous stat modification on your turn - does not use the stack.
export function firstRollDiceModifier(
    amount: number,
    game: Game,
    type: "attack" | "any"
): SyncEffectFunction {
    const modifier = type === "any" ? game.entityHandler.addDiceModifier : game.entityHandler.addAttackDiceModifier;
    const event = type === "any" ? "on:roll:modifier" : "on:attack:roll:modifier";
    const rollThisTurn = type === "any" ? "rollThisTurn" : "attackRollThisTurn";
    return (data: EffectData) => {
        if (amount < 0)
            throw new GameError("firstRollDiceModifier amount must be non-negative.", toSerializedTranslation("error.behaviorError", {error: "firstRollDiceModifier amount must be non-negative."}));
        const issuer = data.issuer;
        if(!(issuer instanceof Player))
            throw new GameError("firstRollDiceModifier can only be applied to Players.", toSerializedTranslation("error.behaviorError", {error: "firstRollDiceModifier can only be applied to Players."}));
        let active = issuer[rollThisTurn] ===  0;
        if(active)
            modifier(issuer, amount, data.it);

        // "each turn": every turn, not only yours (roll counts are reset at each turn start).
        const offTurn = game.emitter.on("on:turn:start", () => {
            if(active) return;
            modifier(issuer, amount, data.it);
            active = true;
        });

        const offEvent = game.emitter.on(event, (eventData: OnRollData) => {
            const { eventIssuer } = eventData;
            if (eventIssuer !== issuer) return;
            if(!active) return
            if(issuer[rollThisTurn] > 1)
            {
                active = false;
                modifier(issuer, -amount, data.it);
            }
        });

        const offDiceBeingRolled = game.emitter.on("on:dice:being-rolled", () => {
            if(!active) return
            if(issuer[rollThisTurn] > 1)
            {
                active = false;
                modifier(issuer, -amount, data.it);
            }
        });

        // Store cleanup function on the card for when it's removed/destroyed

        data.it.cleaners.push(() => {            
            if(active)
            {
                active = false;
                modifier(data.issuer, -amount, data.it);
            }
            offTurn();
            offEvent();
            offDiceBeingRolled();
        });

        return true;
    };
}

// Continuous effect, no stack.
// First attack roll stat modifier: adds value to a stat until end of turn
export function firstAttackRollStatModifierEffect(
    damageDealtModifier: number=0,
    damageReceivedModifier: number=0,
    evasionModifier: number=0,
    game: Game
): SyncEffectFunction {
    return (data:EffectData) => {
        let offAttack: (() => void) | null = null;

        const cleanup = (): void => {
            offAttack?.();
            offAttack = null;
        };
        // Register cleanup to reverse at end of turn
        offAttack = game.emitter.on("on:attack:roll:first-time-each-turn", (eventData: OnRollData) => {
            const { eventIssuer, dice} = eventData;
            if (data.issuer !== eventIssuer) return;
            dice.additionalDamageDealt += damageDealtModifier;
            dice.additionalDamageReceived += damageReceivedModifier;
            dice.additionalEvasionModifier(evasionModifier);
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push( () => {
            cleanup();
        });
        return true;
    };
}

/*
TRIGGERED EFFECT: Uses the stack.
Each time you take damage, [do something].
*/
export function onDamageTakenEffect(
    // callbacks: ((player: Player, dmg: number) => void)[],
    effectFunctions: EffectFunction[],
    // amount: number,
    game: Game
): SyncEffectFunction {
    return (data: EffectData) => {
        // if (amount < 0)
        //     throw new GameError("permanentStatModifierEffect amount must be non-negative.", toSerializedTranslation("error.behaviorError", {error: "permanentStatModifierEffect amount must be non-negative."}));
        let offDamage: (() => void) | null = null;

        offDamage = game.emitter.on("on:damage:taken", (eventData: OnDamageTakenData) => {
            const { eventIssuer, target: dealer, source, damage } = eventData;
            if (data.issuer !== eventIssuer) return;
            // Each trigger gets its own data: two triggers waiting on the stack (damage taken twice)
            // must each resolve with their own damage amount.
            const triggerData = data.withIssuer(data.issuerProvider);
            triggerData.targets = [];
            triggerData.addTarget(damage);

            // Add all effects as a single stack element
            const effect = async (effectData: EffectData): Promise<boolean> => {
                for (const func of effectFunctions) {
                    await func(effectData);
                }
                return true;
            };
            // Should not work if damage is 0 or less
            if(damage != null && damage > 0)
                addPassiveEffectToStack(game, effect, triggerData, "On damage taken effect");
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offDamage?.();
            offDamage = null;
        });
        return true;
    };
}

// TRIGGERED EFFECT: Uses the stack.
// Executes effects before death penalty is applied.
export function beforeDeathPenaltyEffect(
    // callbacks: ((player: Player, dmg: number) => void)[],
    effectFunctions: EffectFunction[],
    // amount: number,
    game: Game
): SyncEffectFunction {
    return (data: EffectData) => {
        // if (amount < 0)
        //     throw new GameError("permanentStatModifierEffect amount must be non-negative.", toSerializedTranslation("error.behaviorError", {error: "permanentStatModifierEffect amount must be non-negative."}));
        let offDamage: (() => void) | null = null;

        offDamage = game.emitter.on("on:death:before-penalty", (eventData: OnDeathBeforePenaltyData) => {
            const { eventIssuer, target: dealer, source } = eventData;
            if (data.issuer !== eventIssuer) return;
            
            // Add all effects as a single stack element
            const effect = async (effectData: EffectData): Promise<boolean> => {
                for (const func of effectFunctions) {
                    await func(effectData);
                }
                return true;
            };
            addPassiveEffectToStack(game, effect, data, "Before death penalty effect");
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offDamage?.();
            offDamage = null;
        });
        return true;
    };
}

export function gainEternalTillEndOfTurnEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offTurn: (() => void) | null = null;

        let turnedEternal: ItemCard[] = [];
        const target = data.next;
        if(!target || !(target instanceof Player))
            throw new GameError("gainEternalTillEndOfTurnEffect can only target Players.", toSerializedTranslation("error.behaviorError", {error: "gainEternalTillEndOfTurnEffect can only target Players."}));
        for(const inPlay of target.inPlay)
            if(!inPlay.eternal)
            {
                inPlay.setEternal(true);
                turnedEternal.push(inPlay);
            }
        // Abilities that count non-eternal items check again (Tony: "while you control no other non-eternal items").
        for(const card of turnedEternal)
            game.emit("on:card:eternal:changed", { eventIssuer: game.getOwner(card), card }, false);
        // Till end of turn: the end phase included (an item destroyed by an end of turn effect is still eternal).
        // A continuous effect of a resolved ability (Algiz): it lasts till then even if the card leaves its zone meanwhile
        // (no card cleaner: the items stayed eternal for good).
        offTurn = game.emitter.on("till:turn:end", () => {
            for(const card of turnedEternal)
                card.setEternal(false);
            for(const card of turnedEternal)
                game.emit("on:card:eternal:changed", { eventIssuer: game.getOwner(card), card }, false);
            turnedEternal = [];
            offTurn?.();
            offTurn = null;
        });
        return true;
    };
}

export function offerHighFiveEffect(game: Game, rolls: number[]): SyncEffectFunction {
    return (data: EffectData) => {
        let offTurnStart: (() => void) | null = null;
        const issuer = data.issuer;
        if(!(issuer instanceof Player))
            throw new GameError("offerHighFiveEffect can only be applied to Players.", toSerializedTranslation("error.behaviorError", {error: "offerHighFiveEffect can only be applied to Players."}));

        offTurnStart = game.emitter.on("on:turn:start", (eventData: OnTurnStartData) => {
            if (data.issuer === eventData.eventIssuer) return;
            const effect:EffectFunction = async (effectData: EffectData): Promise<boolean> => {
                const choice = await data.selectAndRecord(game, issuer, 1, 1, [toSerializedTranslation("common.highfive"), toSerializedTranslation("common.no")], toSerializedTranslation("pending.highFiveOffer", {player: eventData.eventIssuer.id}), data.serializedCardAndBox, true, true);
                if(choice.selected[0]?.key === "common.highfive")
                {
                     const choice2 = await data.selectAndRecord(game, eventData.eventIssuer, 1, 1, [toSerializedTranslation("common.highfive"), toSerializedTranslation("common.no")], toSerializedTranslation("pending.highFiveOffer", {player: issuer.id}), data.serializedCardAndBox, true, true);
                    if(choice2.selected[0]?.key === "common.highfive")
                    {
                        const newData = new EffectData(data.it, () => eventData.eventIssuer, [], data.visualEffectBox);
                        // The protection only lasts till end of turn: take its cleaners back and run them then.
                        const before = data.it.cleaners.length;
                        monster.noCombatDamageOnAttackRollEffect(game, rolls)(newData);
                        const highFiveCleaners = data.it.cleaners.splice(before);
                        const offTurnEnd = game.emitter.on("till:turn:end", () => {
                            for(const cleaner of highFiveCleaners.toReversed())
                                cleaner();
                            offTurnEnd();
                        });
                    }
                }
                return true;
            }
            addPassiveEffectToStack(game, effect, data, "High-five offer effect");
        });

        data.it.cleaners.push(() => {
            offTurnStart?.();
            offTurnStart = null;
        });
        return true;
    };
}

export function gainTreasureOnDestroyEffect(game: Game, amount: number): SyncEffectFunction {
    return (data: EffectData) => {
        let offDestroy: (() => void) | null = null;

        offDestroy = game.emitter.on("on:item:destroyed", (eventData: OnItemDestroyedData) => {
            if (!eventData.cards.includes(data.it)) return;
            if(!data.issuer || !(data.issuer instanceof Player))
                return;
            game.gainTreasure(data.issuer, amount);
        });

        data.it.cleaners.push(() => {
            offDestroy?.();
            offDestroy = null;
        });
        return true;
    };
}

export function gainCoinsAndLootOnDestroyBasedOnCountersEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offDestroy: (() => void) | null = null;

        offDestroy = game.emitter.on("on:item:destroyed", (eventData: OnItemDestroyedData) => {
            if (!eventData.cards.includes(data.it)) return;
            if(!data.issuer || !(data.issuer instanceof Player))
                return;
            const counters = data.it.counters.value("normal");
            game.gainCoins(data.issuer, counters, data.it);
            game.loot(data.issuer, counters, "other");

        });

        data.it.cleaners.push(() => {
            offDestroy?.();
            offDestroy = null;
        });
        return true;
    };
}

export function preventNonCombatDamageEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offDamage: (() => void) | null = null;
        
        offDamage = game.emitter.on("on:damage:would-take", (eventData: OnDamageWouldTakeData) => {
            if (data.issuer !== eventData.eventIssuer) return;
            if (eventData.source !instanceof DiceRoll ) return;
            const effect:EffectFunction = () => 
                {
                    eventData.damageArray[0] = 0;
                    return true;
                }
            addReplacement(game, eventData, data, effect);
        });
        data.it.cleaners.push(() => {
            offDamage?.();
            offDamage = null;
        });
        return true;
    };
}

export function chosenumberDamageOnRollThisTurnEffect(game: Game, damageAmount: number): SyncEffectFunction {
    return (data: EffectData) => {
        let offDamage: (() => void) | null = null;
        let offTurn: (() => void) | null = null;
        const nextRoll = data.next as DiceWillRoll;
        
        const nb = data.next as number;
        if ([1,2,3,4,5,6].includes(nb) === false) {
            throw new GameError("chosenumberDamageOnRollThisTurnEffect: nb must be a number between 1 and 6.", toSerializedTranslation("error.behaviorError", {error: "chosenumberDamageOnRollThisTurnEffect: nb must be a number between 1 and 6."}));
        }
        const previouslyRolledDices = game.stack.elements.filter(e => e instanceof DiceRoll);
        offDamage = game.emitter.on("on:dice:resolved", (eventData: OnRollData) => {
            const { eventIssuer, dice } = eventData;
            if(previouslyRolledDices.includes(dice))
                return;
            if (dice.value !== nb) return;
            const effect = active.dealDamageToTargetEffect(game, damageAmount, true, selectPlayerOrMonster(game), "issuer");
            addPassiveEffectToStack(game, effect, data, `Deal ${damageAmount} damage to a target because a ${nb} was rolled.`);
        });

        offTurn = game.emitter.on("till:turn:end", ({ eventIssuer }) => {
            offDamage?.();
            offDamage = null;
            offTurn?.();
            offTurn = null;
        });
        return true;
    };
}

export function WouldDieYourTurnEffect(
    effectFunctions: EffectFunction[],
    game: Game,
    description: string,
    duringYourTurnOnly: boolean = false
): SyncEffectFunction {
    return (data: EffectData) => {
        let offDeath: (() => void) | null = null;
        
        offDeath = game.emitter.on("on:death:would-death", (eventData: OnDeathWouldDeathData) => {
            if (data.issuer !== eventData.eventIssuer) return;
            if (duringYourTurnOnly && game.currentPlayer !== data.issuer) return;
            addReplacement(game, eventData, data, active.combineEffectFunctions(effectFunctions));
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offDeath?.();
            offDeath = null;
        });
        return true;
    };
}



/*
TRIGGERED EFFECT: Uses the stack.
Each time triggerEvent triggers, if you are the eventIssuer, call effectFunctions.
*/
export function syncOnYourEventEffect(
    triggerEvent: TriggerEvent,
    effectFunctions: ((effectData: EffectData, eventData: any) => boolean)[],
    game: Game,
    description: string,
    duringYourTurnOnly: boolean = false,
    condition: (effectData: EffectData, eventData: any) => boolean = () => true,
    andNow: boolean = false
): SyncEffectFunction {
    return (data: EffectData) => {
        let offEvent: (() => void) | null = null;
        
        if(andNow && condition(data, null)) {
            data.targets = [];
            data.clearSelectionRecord();
            // Add all effects as a single stack element
            for (const func of effectFunctions) {
                func(data, null);
            }
        }

        offEvent = game.emitter.on(triggerEvent, (eventData) => {
            const eventIssuer = eventData.eventIssuer;
            if (data.issuer !== eventIssuer) return;
            if (duringYourTurnOnly && game.currentPlayer !== data.issuer) return;
            if(!condition(data, eventData)) return;
            data.targets = [];
            data.clearSelectionRecord();
            // Add all effects as a single stack element
            for (const func of effectFunctions) {
                func(data, eventData);
            }
            return true;
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offEvent?.();
            offEvent = null;
        });
        return true;
    };
}
/*
TRIGGERED EFFECT: Uses the stack.
Each time triggerEvent triggers, if you are the eventIssuer, call effectFunctions.
*/
export function onYourEventEffect(
    triggerEvent: TriggerEvent,
    effectFunctions: ((effectData: EffectData, eventData: any) => boolean | Promise<boolean>)[],
    game: Game,
    description: string,
    duringYourTurnOnly: boolean = false,
    condition: (effectData: EffectData, eventData: any) => boolean = () => true,
    andNow: boolean = false
): SyncEffectFunction {
    return (data: EffectData) => {
        let offEvent: (() => void) | null = null;
        
        if(andNow && condition(data, null) && effectFunctions.length > 0) {
            data.targets = [];
            data.clearSelectionRecord();
            // Add all effects as a single stack element
            const effect = async (effectData: EffectData): Promise<boolean> => {
                for (const func of effectFunctions) {
                    await func(effectData, null);
                }
                return true;
            };
            addPassiveEffectToStack(game, effect, data, description);
        }

        offEvent = game.emitter.on(triggerEvent, (eventData) => {
            const eventIssuer = eventData.eventIssuer;
            if (data.issuer !== eventIssuer) return;
            if (duringYourTurnOnly && game.currentPlayer !== data.issuer) return;
            if(!condition(data, eventData)) return;
            if(effectFunctions.length === 0) return;
            // Each trigger gets its own data: another trigger already on the stack (or resolving and
            // waiting for a choice) keeps its targets and recorded selections.
            const triggerData = data.withIssuer(data.issuerProvider);
            triggerData.targets = [];
            // Add all effects as a single stack element
            const effect = async (effectData: EffectData): Promise<boolean> => {
                for (const func of effectFunctions) {
                    await func(effectData, eventData);
                }
                return true;
            };
            addPassiveEffectToStack(game, effect, triggerData, description);
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offEvent?.();
            offEvent = null;
        });
        return true;
    };
}

/**
 * TRIGGERED EFFECT (the custom cards' triggers): each time `event` happens for "you" (`who`: "you"; "another" player;
 * "any"), when `condition` holds, effectFunctions go on the stack. Ignored while its own effect resolves: "each time you
 * loot, loot 1" loots once, not forever.
 */
export function onEventOnceEffect(
    event: TriggerEvent,
    effectFunctions: EffectFunction[],
    game: Game,
    description: string,
    who: "you" | "another" | "any",
    condition: (data: EffectData, eventData: any) => boolean = () => true,
): SyncEffectFunction {
    return (data: EffectData) => {
        let resolving = 0;
        let off: (() => void) | null = game.emitter.on(event, (eventData: any) => {
            if (resolving > 0) return;
            const issuer = eventData.eventIssuer;
            if (who === "you" && issuer !== data.issuer) return;
            if (who === "another" && (issuer === data.issuer || !(issuer instanceof Player))) return;
            if (!condition(data, eventData)) return;
            const triggerData = data.withIssuer(data.issuerProvider);
            triggerData.targets = [];
            addPassiveEffectToStack(game, async (effectData: EffectData): Promise<boolean> => {
                resolving++;
                try {
                    for (const func of effectFunctions) await func(effectData);
                } finally {
                    resolving--;
                }
                return true;
            }, triggerData, description);
        });
        data.it.cleaners.push(() => {
            off?.();
            off = null;
        });
        return true;
    };
}

/**
 * LASTING EFFECT "while …, A" (a custom card's lasting ability with a condition): A is set up while `holds`, and what it
 * set up (the cleaners it added to the card) is undone when it stops holding. Checked at each dispatch (Game.stateCheckers).
 */
export function whileConditionEffect(holds: (data: EffectData) => boolean, effectFunctions: EffectFunction[], game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const card = data.it;
        let mine: (() => void)[] | null = null;
        let busy = false;
        const turnOn = () => {
            const before = new Set(card.cleaners);
            for (const func of effectFunctions) void func(data); // a lasting ability: read by syncEffectParser
            mine = card.cleaners.filter(c => !before.has(c));
        };
        const turnOff = () => {
            const undo = mine ?? [];
            mine = null;
            // Taken out in place (cleanup won't run them again): copy restore points are addressed by index. Only those
            // still there: one no longer there already ran (set up during a copy of the card, undone as the copy ended).
            const list = card.cleaners;
            const left: (() => void)[] = [];
            for (const cleaner of undo) {
                const i = list.indexOf(cleaner);
                if (i < 0) continue;
                list[i] = () => {};
                left.push(cleaner);
            }
            for (const cleaner of left.toReversed()) cleaner();
        };
        const check = () => {
            // Not while the card's abilities are taken off (it leaves play, changes control): its cleaners run then, and
            // turned on again, it would keep what it set up (the next check after it settles is right).
            if (card.isCleaningUp || busy) return;
            // What it set up was undone meanwhile (a copy of the card ending ran what was set up during it, "+2 [hp]" taken
            // off then and again as it turned off): it is off, and on again if it still holds.
            if (mine !== null && mine.length > 0 && mine.every(c => !card.cleaners.includes(c))) mine = null;
            const should = holds(data);
            // Setting it up may emit an event, which checks again: not turned on twice.
            busy = true;
            try {
                if (should && mine === null) turnOn();
                else if (!should && mine !== null) turnOff();
            } finally {
                busy = false;
            }
        };
        game.stateCheckers.add(check);
        // Pushed before what the ability sets up: cleanup() runs it once that is undone.
        card.cleaners.push(() => {
            game.stateCheckers.delete(check);
            mine = null;
        });
        check();
        return true;
    };
}

export function OnMyKillShare(game: Game){
    return onAnyEventEffect("on:death:rewards", [], game, "OnOtherPlayersKillGetHalf", (ef, ev:OnDeathRewardsData) => {
        if( ev.eventIssuer !== ef.issuer) return false;
        if(ev.reason !== "kill") return false;
        if(ev.entity instanceof Monster === false) return false;
        const effect: EffectFunction = async (data: EffectData) =>
        {
            if(ev.entity instanceof Monster === false) return false;
            if(ef.issuer instanceof Player === false) return false;
            const target = (await data.selectAndRecord(game, ef.issuer, 1, 1, game.players.filter(p => p !== ef.issuer), toSerializedTranslation("selector.anotherPlayer"), ef.serializedCardAndBox, true, true)).selected[0]!;
            if(target instanceof Player === false) return false;
            await game.entityHandler.entityRewards(ev.entity, target, false, "other");
            return true;
        }
        addPassiveEffectToStack(game, effect, ef, "OnOtherPlayersKillGetHalf", ef.visualEffectBox);
    return true;
    }, false);
}

export function OnOtherPlayersKillGetHalf(game: Game){
    return onAnyEventEffect("on:death:rewards", [], game, "OnMyKillShare", (ef, ev:OnDeathRewardsData) => {
        if( ev.eventIssuer === ef.issuer) return false;
        if(ev.reason !== "kill") return false;
        if(ev.entity instanceof Monster === false) return false;
        if(ef.issuer instanceof Player === false) return false;
        const monster = ev.entity, gainer = ef.issuer;
        const effect = async (): Promise<boolean> => {
            await game.entityHandler.entityRewards(monster, gainer, true, "other");
            return true;
        };
        addPassiveEffectToStack(game, effect, ef, "OnMyKillShare", ef.visualEffectBox);
        return true;
    }, false);
}

export function aPlayerRollSameResTwiceInRow(effectFunctions: EffectFunction[],
    game: Game,
    description: string): SyncEffectFunction {
        return (data: EffectData) => {
        // Kept on the card for its controller: subscribing the ability again for the same controller keeps the streaks,
        // a new controller starts new ones.
        const memory = data.it.abilityMemory(`aPlayerRollSameResTwice:${description}`, data.issuer, () => ({ prevRoll: new Map<Entity, number>() }));
        let offTurnStart: (() => void) | null = null;
        let offRoll: (() => void) | null = null;
        
        offTurnStart = game.emitter.on("on:turn:start", (eventData: OnTurnStartData) => {
            memory.prevRoll.clear();
        });

        offRoll = game.emitter.on("on:dice:resolved", (eventData: OnRollData) => {
            const roll = eventData.dice;
            const issuer = eventData.eventIssuer;
            if(memory.prevRoll.get(issuer) === roll.value)
            {
                const effect = async (effectData: EffectData): Promise<boolean> => {
                    for (const func of effectFunctions) {
                        await func(effectData);
                    }
                    return true;
                };
                addPassiveEffectToStack(game, effect, data, description);
            }
            memory.prevRoll.set(issuer, roll.value);
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offTurnStart?.();
            offTurnStart = null;
            offRoll?.();
            offRoll = null;
        });
        return true;
    };
}

export function onYourKillEffect(
    effectFunctions: EffectFunction[],
    game: Game,
    description: string,
    condition: (effectData: EffectData, eventData: any) => boolean = () => true,
): SyncEffectFunction {
    return (data: EffectData) => {
        let offDamage: (() => void) | null = null;
        
        offDamage = game.emitter.on("on:death:before-penalty", (eventData: OnDeathBeforePenaltyData) => {
            if (data.issuer !== eventData.target) return;
            if(!condition(data, eventData)) return;
            // Add all effects as a single stack element
            const effect = async (effectData: EffectData): Promise<boolean> => {
                for (const func of effectFunctions) {
                    await func(effectData);
                }
                return true;
            };
            addPassiveEffectToStack(game, effect, data, description);
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offDamage?.();
            offDamage = null;
        });
        return true;
    };
}

export function noDeathPenaltyCoinsAndLootEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offDeath: (() => void) | null = null;
        
        offDeath = game.emitter.on("on:death:before-penalty", (eventData: OnDeathBeforePenaltyData) => {
            if (data.issuer !== eventData.eventIssuer) return;
            eventData.values.nbCoinsToLose = 0;
            eventData.values.nbLootCardsToLose = 0;
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offDeath?.();
            offDeath = null;
        });
        return true;
    };
}

export function onDamageYouDealtEffect(
    effectFunctions: EffectFunction[],
    game: Game,
    description: string
): SyncEffectFunction {
    return (data: EffectData) => {
        let offDamage: (() => void) | null = null;
        
        offDamage = game.emitter.on("on:damage:taken", (eventData: OnDamageTakenData) => {
            if (data.issuer !== eventData.target) return;
            
            // Add all effects as a single stack element
            const effect = async (effectData: EffectData): Promise<boolean> => {
                for (const func of effectFunctions) {
                    await func(effectData);
                }
                return true;
            };
            addPassiveEffectToStack(game, effect, data, description);
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offDamage?.();
            offDamage = null;
        });
        return true;
    };
}

export function noLootDiscardOrCoinLossEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offDeath: (() => void) | null = null;
        let offLoseCoins: (() => void) | null = null;
        let offLoseLoot: (() => void) | null = null;
        
        offDeath = game.emitter.on("on:death:before-penalty", (eventData: OnDeathBeforePenaltyData) => {
            if (data.issuer !== eventData.eventIssuer) return;
            eventData.values.nbCoinsToLose = 0;
            eventData.values.nbLootCardsToLose = 0;
        });

        offLoseCoins = game.emitter.on("on:coin:lost:before", (eventData: OnCoinsLostBeforeData) => {
            if (data.issuer !== eventData.eventIssuer) return;
            if(!["death", "effect"].includes(eventData.reason)) return
            eventData.coinToLose = 0;
        });

        offLoseLoot = game.emitter.on("on:loot:discard:before", (eventData: OnLootWouldDiscardData) => {
            if (data.issuer !== eventData.eventIssuer) return;
            if(!["death", "effect"].includes(eventData.reason)) return
            eventData.indice[0] = -1; // Prevent discarding any loot cards
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offDeath?.();
            offDeath = null;
            offLoseCoins?.();
            offLoseCoins = null;
            offLoseLoot?.();
            offLoseLoot = null;
        });
        return true;
    };
}


export function addToYourRollValueEffect(game: Game, values: number[], rollType: "attack" | "non-attack" | "any", youMayEffectHanging: boolean[]): SyncEffectFunction {
    const youMay = youMayEffectHanging[0];
    youMayEffectHanging[0] = false;
    return (data: EffectData) => {
        let offRoll: (() => void) | null = null;
        
        offRoll = game.emitter.on("on:dice:being-rolled", ({ diceRoll }) => {
            const eventIssuer = diceRoll.issuer;
            if(!(data.issuer instanceof Player)) {
                throw new GameError("addToYourRollValueEffect can only be applied to Players.", toSerializedTranslation("error.behaviorError", {error: "addToYourRollValueEffect can only be applied to Players."}));
            }
            if (data.issuer !== eventIssuer) return;
            if(rollType === "attack" && !diceRoll.attackRoll) return;
            if(rollType === "non-attack" && diceRoll.attackRoll) return;
            
            const effect = async (effectData: EffectData): Promise<boolean> => {
                if(!(data.issuer instanceof Player)) {
                    throw new GameError("addToYourRollValueEffect can only be applied to Players.", toSerializedTranslation("error.behaviorError", {error: "addToYourRollValueEffect can only be applied to Players."}));
                }
                const selected = (await data.selectAndRecord(game, data.issuer, (youMay ? 0 : 1), 1, values, toSerializedTranslation("pending.valueToAddToRoll"), data.serializedCardAndBox, true, true)).selected;
                if(selected.length === 0) return false; // Player chose not to select a value
                const toAdd = selected[0]!;
                diceRoll.value += toAdd;
                return true;
            };
            addPassiveEffectToStack(game, effect, data, `You may add or subtract 1 from any of your non-attack rolls.`);
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offRoll?.();
            offRoll = null;
        });
        return true;
    };
}

export function stealCoinOnGainEffect(amount: number, game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offCoinGain: (() => void) | null = null;
        
        offCoinGain = game.emitter.on("on:coin:gained:after", ({ eventIssuer, coinGained, source }) => {
            if(source === "gift") return;
            if (data.issuer === eventIssuer) return;
            // A listener throwing would stop what made the player gain ¢: a "you" that isn't a player gets nothing.
            if(!(data.issuer instanceof Player)) return;
            if(source.slug === data.it.slug && source.slug) return; // Avoid infinite loops.
            const effect = (effectData: EffectData): boolean => {
                if(!(data.issuer instanceof Player)) {
                    throw new GameError("stealCoinOnGainEffect can only be applied to Players.", toSerializedTranslation("error.behaviorError", {error: "stealCoinOnGainEffect can only be applied to Players."}));
                }
                const stealAmount = Math.min(coinGained[0] ?? 0, amount);
                if(stealAmount <= 0) return false;
                game.forceGiveCoins(eventIssuer, data.issuer, stealAmount, data.it);
                return true;
            }
            addPassiveEffectToStack(game, effect, data, `Steal ${amount}¢ from another player when they gain coins.`);
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offCoinGain?.();
            offCoinGain = null;
        });
        return true;
    };
}

export function statModifierBasedOnCountersEffect(game: Game,
    adders: ((entity: Entity, value: number, source: Card) => void)[],
    countersPerModifier: number, 
    modifier: number): SyncEffectFunction {
    return (data: EffectData) => {
        const issuer = data.issuer;
        // if(!(issuer instanceof Player))
        //     throw new GameError("statModifierBasedOnCountersEffect can only be applied to Players.", toSerializedTranslation("error.behaviorError", {error: "statModifierBasedOnCountersEffect can only be applied to Players."}));
        const toAdd = Math.floor((data.it.counters.value("normal") ?? 0) / countersPerModifier);
        for (const adder of adders) {
            adder(issuer, toAdd * modifier, data.it);
        }
        let offCounterModifier: (() => void) | null = null;
        offCounterModifier = game.emitter.on("on:counter:modified", ({ eventIssuer, receiver, counterName, previousValue, newValue }) => {
            if(receiver !== data.it) return;
            if(counterName !== "normal") return;
            const toAdd = Math.floor(newValue / countersPerModifier) - Math.floor(previousValue / countersPerModifier);
            if(toAdd === 0) return;
            for (const adder of adders) {
                adder(issuer, toAdd * modifier, data.it);
            }
        });

        data.it.cleaners.push(() => {
            for (const adder of adders) {
                adder(issuer, -Math.floor((data.it.counters.value("normal") ?? 0) / countersPerModifier) * modifier, data.it); // Remove all modifiers from this effect.
            }
            offCounterModifier?.();
            offCounterModifier = null;
        });
        return true;
    };
}

export function noRechargeCharaDuringRechargeStepEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offBeforeRechargeStep: (() => void) | null = null;
        offBeforeRechargeStep = game.emitter.on("on:turn:start:before:recharge:step", (eventData) => {
            const issuer = data.issuer;
            if (issuer !== eventData.eventIssuer) return;
            if(!(issuer instanceof Player)) {
                throw new GameError("noRechargeCharaDuringRechargeStepEffect can only be applied to Players.", toSerializedTranslation("error.behaviorError", {error: "noRechargeCharaDuringRechargeStepEffect can only be applied to Players."}));
            }
            eventData.charactersToRecharge = [];
        });

        data.it.cleaners.push(() => {
            offBeforeRechargeStep?.();
            offBeforeRechargeStep = null;
        });
        return true;
    };
}

export function maxHandSizeEffect(game: Game, newMaxHandSize:number): SyncEffectFunction{
    return (data: EffectData) => {
        const issuer = data.issuer;
        if(issuer instanceof Player === false)
            return false;
        // Ending it ends only this card's: another card saying it (Curse of Tiny Hands and an item) still applies.
        data.it.cleaners.push(issuer.overrideMaxHandSize(newMaxHandSize));
        return true;
    }
}

export function rechargeOneDuringRechargeStepEffect(game: Game, nb: number, target: "mostitems" | "issuer"): SyncEffectFunction {
    return (data: EffectData) => {
        let offBeforeRechargeStep: (() => void) | null = null;
        offBeforeRechargeStep = game.emitter.on("on:turn:start:before:recharge:step", ({ eventIssuer, itemsToRecharge }) => {
            const issuer = eventIssuer;
            if (!(issuer instanceof Player)) {
                throw new GameError("rechargeOneDuringRechargeStepEffect can only be applied to Players.", toSerializedTranslation("error.behaviorError", {error: "rechargeOneDuringRechargeStepEffect can only be applied to Players."}));
            }
            if(target === "issuer" && issuer !== data.issuer) return;
            if(target === "mostitems" && issuer.inPlay.length !== Math.max(...game.players.map(p => p.inPlay.length))) return;
            if (itemsToRecharge.length === 0) return;

            const currentOptions = [...itemsToRecharge];
            const effect = async (effectData: EffectData): Promise<boolean> => {
                // The limit always applies: exactly min(nb, options) items are recharged.
                const toPick = Math.min(nb, currentOptions.length);
                const selected = (await data.selectAndRecord(game, issuer, 0, toPick, currentOptions, toSerializedTranslation("pending.itemToRecharge"), data.serializedCardAndBox, false, true)).selected;
                itemsToRecharge.splice(0, itemsToRecharge.length, ...selected.slice(0, toPick));
                return true;
            }
            addPassiveEffectToStack(game, effect, data, `Recharge only one of your items during the recharge step.`);
        });

        data.it.cleaners.push(() => {
            offBeforeRechargeStep?.();
            offBeforeRechargeStep = null;
        });
        return true;
    };
}

/*
TRIGGERED EFFECT: Uses the stack.
Each time triggerEvent triggers, if you are the eventIssuer, call effectFunctions.
*/
export function onAnotherPlayerEventEffect(
    triggerEvent: TriggerEvent,
    effectFunctions: EffectFunction[],
    game: Game,
    description: string,
    condition: (effectData: EffectData, eventData: any) => boolean = () => true,
): SyncEffectFunction {
    return (data: EffectData) => {
        let offDamage: (() => void) | null = null;
        
        offDamage = game.emitter.on(triggerEvent, (eventData) => {
            const eventIssuer = eventData.eventIssuer;
            if (data.issuer === eventIssuer) return;
            if(!(eventIssuer instanceof Player)) return;
            if(!condition(data, eventData)) return;
            // Add all effects as a single stack element
            const effect = async (effectData: EffectData): Promise<boolean> => {
                for (const func of effectFunctions) {
                    await func(effectData);
                }
                return true;
            };
            addPassiveEffectToStack(game, effect, data, description);
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offDamage?.();
            offDamage = null;
        });
        return true;
    };
}

/*
TRIGGERED EFFECT: Uses the stack.
Each time triggerEvent triggers, if you are the eventIssuer, call effectFunctions.
*/
export function onAnyEventEffect(
    triggerEvent: TriggerEvent,
    effectFunctions: EffectFunction[],
    game: Game,
    description: string,
    condition: (effectData: EffectData, eventData: any) => boolean = () => true,
    issuerIsEventIssuer: boolean = true,
    andNow: boolean = false
): SyncEffectFunction {
    return (data: EffectData) => {
        let offDamage: (() => void) | null = null;
        if(andNow)
        {
            // Add all effects as a single stack element
            const effect = async (effectData: EffectData): Promise<boolean> => {
                for (const func of effectFunctions) {
                    await func(effectData);
                }
                return true;
            };
            if(condition(data, null))
                if(effectFunctions.length > 0)
                    addPassiveEffectToStack(game, effect, data, description);   
        }
        offDamage = game.emitter.on(triggerEvent, (eventData) => {
            const eventIssuer = eventData.eventIssuer;
            if(!condition(data, eventData)) return;
            // Each trigger gets its own data so the card's issuer is not overwritten.
            const triggerData = issuerIsEventIssuer && eventIssuer instanceof Entity
                ? data.withIssuer((): Entity => eventIssuer)
                : data;
            
            // Add all effects as a single stack element
            const effect = async (effectData: EffectData): Promise<boolean> => {
                for (const func of effectFunctions) {
                    await func(effectData);
                }
                return true;
            };
            if(effectFunctions.length > 0)
                addPassiveEffectToStack(game, effect, triggerData, description);
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offDamage?.();
            offDamage = null;
        });
        return true;
    };
}

export function copyAbilitiesFromGoldCounterItemsEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if(!(data.it instanceof ItemCard)) return false;
        if(!data.issuer || !(data.issuer instanceof Player)) return false;
        const issuer = data.issuer;
        // This ability gained from an item (an item with a gold counter that has it, copied by a Golden Trinket): "this"
        // is the card that gained it, and the cards it was gained through. None of them is copied (each copy would
        // have this ability again, endlessly), and if one of them has this ability already, it has the abilities of
        // every item with a gold counter: nothing more.
        const chain: Card[] = [];
        for (let c: unknown = data.it; c instanceof Card && !chain.includes(c); c = c.tags.grantedTo) {
            chain.push(c);
            if (c.tags.copiedFrom instanceof Card) chain.push(c.tags.copiedFrom);
        }
        if (chain.some(c => c !== data.it && c.tags.goldenAbilityRunning === true)) return true;
        const copiable = (item: ItemCard) => !chain.includes(item);
        data.it.tags.goldenAbilityRunning = true;
        // "Other items with gold counters on them": any item in play, whoever controls it.
        const goldenItems = game.inPlayItems.map(({ card }) => card).filter(item => copiable(item) && item.counters.value("golden") > 0);
        // The copies' counters (levels...) when this changed control: the same gains go on, they don't start again.
        // A copy cleaner forgets them, as when this leaves play (cleanup() runs it after the cleaner below saved them).
        const saved = data.it.tags.goldenCopyCounters as Map<ItemCard, Map<CounterType, number>> | undefined;
        data.it.tags.goldenCopyCounters = undefined;
        if (data.it.tags.goldenCopyCountersForgotten !== true) {
            data.it.tags.goldenCopyCountersForgotten = true;
            const it = data.it;
            it.pushCopyCleaner(() => {
                it.tags.goldenCopyCounters = undefined;
                it.tags.goldenCopyCountersForgotten = undefined;
            });
        }
        data.it.swapEffectInterfaces();
        let goldenCopies: ItemCard[] = [];
        for (const item of goldenItems) {
            goldenCopies.push(game.cardHandler.gainAbilities(issuer, data.it, item, false, saved?.get(item)));
        }
        let offCounterChange: (() => void) | null = null;

        offCounterChange = game.emitter.on("on:counter:modified", ({ eventIssuer, receiver, counterName, previousValue, newValue }) => {
            if (counterName !== "golden") return;
            if(!(data.it instanceof ItemCard)) return;
            if(!(receiver instanceof ItemCard)) return;
            if (!copiable(receiver)) return;
            if (receiver.counters.value("golden") > 0 && previousValue === 0) {
                if (!game.cardHandler.isInPlay(receiver)) return;
                goldenCopies.push(game.cardHandler.gainAbilities(issuer, data.it, receiver));
            }
            else if(newValue === 0 && previousValue > 0) {
                const copiedCards = (data.it.tags.copiedCards as ItemCard[] | undefined) ?? [];
                const toRemove = copiedCards.find(c => c.tags.copiedFrom === receiver);
                if (toRemove) {
                    game.cardHandler.removeGainedAbilities(toRemove);
                    goldenCopies = goldenCopies.filter(c => c !== toRemove);
                }
            }
        });
        // An item with a gold counter whose abilities change (it becomes a copy or its copy ends: Undefined, Modeling
        // Clay...): this has its new abilities, not those it had when they were copied.
        let offCopyChanged: (() => void) | null = game.emitter.on("on:card:copy:changed", ({ card }) => {
            if (!(card instanceof ItemCard) || !(data.it instanceof ItemCard) || !copiable(card)) return;
            const old = goldenCopies.find(c => c.tags.copiedFrom === card);
            if (old === undefined) return;
            game.cardHandler.removeGainedAbilities(old);
            goldenCopies = goldenCopies.filter(c => c !== old);
            if (game.cardHandler.isInPlay(card) && card.counters.value("golden") > 0)
                goldenCopies.push(game.cardHandler.gainAbilities(issuer, data.it, card));
        });
        // An item with a gold counter coming into play, or back under someone's control: when two items are swapped
        // (Decoy...), both leave before either comes back, so this one may come back first, without the other in play.
        let offEnterPlay: (() => void) | null = game.emitter.on("on:enter:play:after", ({ card }) => {
            if (!(card instanceof ItemCard) || !(data.it instanceof ItemCard) || !copiable(card)) return;
            if (card.counters.value("golden") <= 0 || !game.cardHandler.isInPlay(card)) return;
            const copiedCards = (data.it.tags.copiedCards as ItemCard[] | undefined) ?? [];
            if (copiedCards.some(c => c.tags.copiedFrom === card)) return;
            goldenCopies = goldenCopies.filter(c => c.tags.copiedFrom !== card);
            goldenCopies.push(game.cardHandler.gainAbilities(issuer, data.it, card, false, saved?.get(card)));
        });

        data.it.cleaners.push(() => {
            data.it.tags.goldenAbilityRunning = undefined;
            offCopyChanged?.();
            offCopyChanged = null;
            offEnterPlay?.();
            offEnterPlay = null;
            // Some copies may be torn down already (their cleaners may run before this one): their counters stay readable.
            const counters = new Map<ItemCard, Map<CounterType, number>>();
            for (const copied of goldenCopies)
                counters.set(copied.tags.copiedFrom as ItemCard, new Map(copied.counters.counterOwned.map(t => [t, copied.counters.value(t)] as [CounterType, number])));
            data.it.tags.goldenCopyCounters = counters;
            data.it.swapEffectInterfaces();
            offCounterChange?.();
            offCounterChange = null;
        });
        return true;
    };
}

export function giveCounterToAnotherItemOnEnterPlayEffect(game: Game, counterType: CounterType): AsyncEffectFunction {
    return async (data: EffectData) => {
        if (data.issuer instanceof Player === false) return false;
        const itemToGiveCounter = (await data.selectAndRecord(game, data.issuer, 1, 1, data.issuer.inPlay.filter(item => item !== data.it && !item.eternal && item.slug !== "r-golden_trinket"), toSerializedTranslation("pending.itemToGiveGoldCounterTo"), data.serializedCardAndBox, true)).selected[0]!;
        if(!itemToGiveCounter)
            return false;
        game.cardHandler.addToCounter(data.issuer, itemToGiveCounter, counterType, 1);
        return true;
    };
}


// Reduces any damage to a maximum of x.
export function reduceDamageToXEffect(game: Game, maxDamage: number): SyncEffectFunction {
    return (data: EffectData) => {
        let offDamage: (() => void) | null = null;
        // Listen for the next damage event on this player
        offDamage = game.emitter.on("on:damage:would-take", (eventData: OnDamageWouldTakeData) => {
            const { eventIssuer, damageArray } = eventData;
            if (data.issuer !== eventIssuer) return;
            const effect = (effectData: EffectData): boolean => {
                damageArray[0] = Math.min(damageArray[0] ?? 0, maxDamage);
                return true;
            };
            addReplacement(game, eventData, data, effect);
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offDamage?.();
            offDamage = null;
        });
        return true;
    };
}

export function redirectSoulGainEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offSoulGain: (() => void) | null = null;
        
        offSoulGain = game.emitter.on("on:soul:gained:before", (eventData) => {
            const { eventIssuer, soul } = eventData;
            if (eventData.given) return; // "would gain this soul": not when given or stolen
            if (eventIssuer !== game.currentPlayer) return;
            if(data.issuer.card !== soul) return;
            eventData.soul = null; // Prevent the soul from being gained by the original target for now.
            game.cardHandler.removeSoul(eventIssuer, soul);
            const effect = async (effectData: EffectData): Promise<boolean> => {
                const target = (await data.selectAndRecord(game, eventIssuer, 1, 1, game.players.filter(p => p !== eventIssuer), toSerializedTranslation("pending.playerToGainSoulInstead"), data.serializedCardAndBox, true)).selected[0]!;
                if(!(target instanceof Player)) return false;
                game.cardHandler.addSoul(target, soul);
                return true;
            };
            // Cancelled: nothing replaces the gain, so the active player gains the soul.
            addPassiveEffectToStack(game, effect, data, `Redirect soul gain to this card.`, undefined, () => game.cardHandler.addSoul(eventIssuer, soul));
            offSoulGain?.();
            offSoulGain = null;
        });

        // // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            // This monster died: its soul will be gained, and that removes the listener. Not a player whose card this is.
            if(data.issuer.card === data.it && data.issuer.isDead)
                return;
            offSoulGain?.();
            offSoulGain = null;
        });
        return true;
    };
}

// REPLACEMENT EFFECT: Starts with "this enters play" - does not use the stack.
// Card text: "This enters play deactivated."
export function enterPlayDeactivatedEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        if (data.it.resubscribing) return true; // it doesn't enter play (e.g. stolen): it stays as it is
        data.it.charged = false;
        return true;
    };
}

export function lootOnNextRollEffect(game: Game, x: number): SyncEffectFunction {
    return (data: EffectData) => {
        let offRoll: (() => void) | null = null;
        let offTurn: (() => void) | null = null;

        const willRoll = data.next as DiceWillRoll;
        if(willRoll === undefined || !(willRoll instanceof DiceWillRoll))
            return false;
        const guess = data.next;
        if(guess < 1 || guess > 6) {
            throw new GameError("lootOnNextRollEffect target must be a number between 1 and 6.", toSerializedTranslation("error.behaviorError", {error: "lootOnNextRollEffect target must be a number between 1 and 6."}));
        }
        // Listen for the next roll event on this player
        const previouslyRolledDices = game.stack.elements.filter(e => e instanceof DiceRoll);
        offRoll = game.emitter.on("on:dice:resolved", (eventData: OnRollData) => {
            const { dice } = eventData;
            if(willRoll.diceRoll !== dice)
                return;
            
            if(dice.value === guess) {
                // Create the effect that will execute when the stack resolves
                const effect = (effectData: EffectData): boolean => {
                    if (!(effectData.issuer instanceof Player)) return false;
                    game.loot(effectData.issuer, x, "other");
                    return true;
                };
                
                // Add to stack instead of executing immediately
                addPassiveEffectToStack(game, effect, data, `Loot ${x} from correct roll`);
            }
            offRoll?.();
            offRoll = null;
            offTurn?.();
            offTurn = null;
        });
        offTurn = game.emitter.on("till:turn:end", ({ eventIssuer }) => {
            offRoll?.();
            offRoll = null;
            offTurn?.();
            offTurn = null;
        });
        return true;
    };
}

export function soulDiffDCModifierOnYourTurnEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offTurn: (() => void) | null = null;
        let offEndTurn: (() => void) | null = null;
        let offGainSoul: (() => void) | null = null;
        let diff = 0;
        if(game.currentPlayer === data.issuer) {
            diff = Math.max(...game.players.map((p) => p.totalSouls)) - game.currentPlayer.totalSouls;
            game.entityHandler.addDCToEachMonster(data.issuer, -diff, data.it);
        }

        offTurn = game.emitter.on("on:turn:start", (eventData: OnTurnStartData) => {
            const { eventIssuer } = eventData;
            if (data.issuer !== eventIssuer) return;
            if(!(data.issuer instanceof Player)) return;
            // Revert what was applied if this entered play on its owner's turn before on:turn:start.
            if(diff !== 0) game.entityHandler.addDCToEachMonster(data.issuer, diff, data.it);

            // Calculate the difference in souls
            diff = Math.max(...game.players.map((p) => p.totalSouls)) - data.issuer.totalSouls;
            game.entityHandler.addDCToEachMonster(data.issuer, -diff, data.it);
        });

        // The difference changes when any player gains or loses a soul during your turn.
        const updateDiff = (): void => {
            if(!(data.issuer instanceof Player)) return;
            if(game.currentPlayer !== data.issuer) return;
            const newDiff = Math.max(...game.players.map((p) => p.totalSouls)) - data.issuer.totalSouls;
            if(newDiff !== diff) {
                game.entityHandler.addDCToEachMonster(data.issuer, - newDiff + diff, data.it);
                diff = newDiff;
            }
        };
        offGainSoul = game.emitter.on("on:soul:gained", updateDiff);
        const offLoseSoul = game.emitter.on("on:soul:removed", updateDiff);


        // Once the end of the turn is over (till:turn:end): a soul gained or lost by an "at the end of your turn"
        // trigger still updates it, and it doesn't last into the next turn.
        offEndTurn = game.emitter.on("till:turn:end", (eventData: OnTurnEndData) => {
            const { eventIssuer } = eventData;
            if (data.issuer !== eventIssuer) return;
            if(!(data.issuer instanceof Player)) return;

            // Remove the DC modifier at the end of the turn
            game.entityHandler.addDCToEachMonster(data.issuer, diff, data.it);
            diff = 0;
        });
        data.it.cleaners.push(() => {
            // Revert the active DC modifier, if any
            if(diff !== 0) game.entityHandler.addDCToEachMonster(data.issuer, diff, data.it);
            diff = 0;
            offTurn?.();
            offTurn = null;
            offEndTurn?.();
            offEndTurn = null;
            offGainSoul?.();
            offGainSoul = null;
            offLoseSoul();
        });
        return true;
    };
}

export function gainAbilitiesUntilEffect(game: Game, triggerEvent: TriggerEvent, targetsSelector: TargetsSelector, recharge: boolean): AsyncEffectFunction {
    return async (data: EffectData) => {
        const issuer = data.issuer;
        if(data.it instanceof ItemCard === false)
            throw new GameError("gainAbilitiesUntilEffect card must be an ItemCard.", toSerializedTranslation("error.behaviorError", {error: "gainAbilitiesUntilEffect card must be an ItemCard."}));
        if(issuer instanceof Player === false)
            throw new GameError("gainAbilitiesUntilEffect issuer must be a Player.", toSerializedTranslation("error.behaviorError", {error: "gainAbilitiesUntilEffect issuer must be a Player."}));
        
        let offTrigger: (() => void) | null = null;
        // Out of play (its cost destroyed it: "[Paid Effect] Destroy an item you control: … This gains the abilities of
        // that item …"), it gains nothing: in the discard pile the gain would never end.
        if(!game.cardHandler.isInPlay(data.it))
            return false;
        if(targetsSelector.selector(issuer, data.it).length === 0)
            return false;
        const target = (await data.selectAndRecord(game, issuer, 1, 1, targetsSelector.selector(issuer, data.it), toSerializedTranslation("pending.cardToGainAbilities"), data.serializedCardAndBox, true)).selected[0]!;
        if(!target || !(target instanceof ItemCard)) {
            throw new GameError("gainAbilitiesUntilEffect target must be a Card.", toSerializedTranslation("error.behaviorError", {error: "gainAbilitiesUntilEffect target must be a Card."}));
        }
        const copiedRef = game.cardHandler.gainAbilities(issuer, data.it, target, true); // lasts till its end point
        
        if(recharge)
            game.cardHandler.recharge(data.it as ItemCard, data.it);

        offTrigger = game.emitter.on(triggerEvent, (eventData: any) => {
            if (data.issuer !== eventData.eventIssuer) return;
            // console.log("Cleaning up gainAbilitiesUntilEffect for", data.it.name);
            game.cardHandler.removeGainedAbilities(copiedRef);
            offTrigger?.();
            offTrigger = null;
        });

        return true;
    };
}

export function copyNextNonTrinketNonAmbushLootThisTurnEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offLoot: (() => void) | null = null;
        let offTurn: (() => void) | null = null;
        const temp: TemporaryEffect = getTemporaryEffect(data);
        data.issuer.addTemporaryEffect(temp);

        // Listen for the next loot event on this player
        offLoot = game.emitter.on("on:loot:played", (eventData: OnLootPlayedData) => {
            let { eventIssuer, card, targets } = eventData;
            card = card;
            if (data.issuer !== eventIssuer) return;
            if( card.trinket) return;
            if(card.effectOutcomes.includes("Ambush")) return;
            
            // Create the effect that will execute when the stack resolves
            const effect = async (effectData: EffectData): Promise<boolean> => {
                if (!(effectData.issuer instanceof Player)) return false;
                try{
                    const newTargets = await TargetBuilder.buildTargetsOnResolve(game, eventIssuer, card, "tap");
                    const copy = game.cardHandler.copyCard(card, eventIssuer) as LootCard; 
                    copy.parentCard = data.it.slug;
                    copy.afterEffect = "nothing";
                    const lootCardEffect = new LootCardEffect(eventIssuer, copy, newTargets);
                    game.addToStack(lootCardEffect);
                    return true;
                } catch (error) {
                    return false;
                }
            };
            
            // Add to stack instead of executing immediately
            addPassiveEffectToStack(game, effect, data, "Copy loot card effect");
            data.issuer.removeTemporaryEffect(temp);
            offLoot?.();
            offLoot = null;
            offTurn?.();
            offTurn = null;
        });
        
        offTurn = game.emitter.on("till:turn:end", () => {
            data.issuer.removeTemporaryEffect(temp);
            offLoot?.();
            offLoot = null;
            offTurn?.();
            offTurn = null;
        });
        return true;
    };
}


// REPLACEMENT EFFECT: Uses "instead" - does not use the stack.
// if another player would pay the death penalty, you choose what item they would destroy and you gain any loot cards and ¢ they would lose.
export function replaceDeathPenaltyEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offPenalty: (() => void) | null = null;
        // Listen for the next death penalty event on this player
        const issuer = data.issuer;
        if (!(issuer instanceof Player)) return false;
        // Overrides chain (e.g. Shadow and a copy of it): an inactive override falls through to the previous one.
        const previousDeathPenaltyItems = game.deathPenaltyItems.bind(game);
        let active = true;
        const deathPenaltyItems = async (player: Player, nbItemsToLose: number): Promise<ItemCard[]> => {
            if (!active || player === issuer)
                return previousDeathPenaltyItems(player, nbItemsToLose);
            const setOfLosableItems = player.inPlay.filter(
              (c) =>
                (c instanceof TreasureCard || (c instanceof LootCard && c.trinket)) &&
              c.eternal === false
            );
            if (nbItemsToLose > 0 && setOfLosableItems.length > 0) {
              const numberOfItemsToLose = Math.min(nbItemsToLose, setOfLosableItems.length);
              return (
                await game.select(issuer, numberOfItemsToLose, numberOfItemsToLose, setOfLosableItems, nbItemsToLose > 1
                    ? toSerializedTranslation("pending.destroyItems")
                    : toSerializedTranslation("pending.destroyItem"), data.serializedCardAndBox, true)
              ).selected;
            }
            return [];
          }
        game.deathPenaltyItems = deathPenaltyItems;

        offPenalty = game.emitter.on("on:death:penalty", (eventData: OnDeathPenaltyData) => {
            const { eventIssuer, coinsLost, itemsLost, lootCardsLost } = eventData;
            if (issuer === eventIssuer) return;
            if(!(eventIssuer instanceof Player))
                return;
            game.gainCoins(issuer, coinsLost, data.it);
            eventData.coinsLost = 0; // already redirected: another copy of this must not gain them again
            if(lootCardsLost === undefined)
                console.warn("replaceDeathPenaltyEffect: lootCardsLost is undefined. This should not happen.");
            for (const loot of lootCardsLost)
            {
                game.cardHandler.removeCardFromHand(eventIssuer, loot);
                game.cardHandler.addCardToHand(issuer, loot);
            }
            eventData.lootCardsLost = [];
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            active = false;
            if (game.deathPenaltyItems === deathPenaltyItems)
                game.deathPenaltyItems = previousDeathPenaltyItems;
            offPenalty?.();
            offPenalty = null;
        });
        return true;
    };
}

export function putCounterInsteadOfDestructionEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offDestroy: (() => void) | null = null;
        // Listen for the next destroy event on this card
        offDestroy = game.emitter.on("on:item:destroyed", (eventData: OnItemDestroyedData) => {
            if (!eventData.cards.includes(data.it)) return;
            // A monster's too (a custom monster's "If this would be destroyed, if it has no counters on it, …").
            if(!(data.issuer instanceof Entity))
                throw new GameError("putCounterInsteadOfDestructionEffect can only be applied to entities.", toSerializedTranslation("error.behaviorError", {error: "putCounterInsteadOfDestructionEffect can only be applied to entities."}));
            const item = data.it as ItemCard;
            if(item.counters.value("normal") === 0) 
                game.cardHandler.addToCounter(data.issuer, item, "normal", 1);
            else if(item.counters.value("normal") >= 1) return; // Max 1 counters, then the item is destroyed as normal.
            eventData.cards = eventData.cards.filter(c => c !== data.it); // Prevent destruction
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offDestroy?.();
            offDestroy = null;
        });
        return true;
    };
}

// [game.entityHandler.addAttackDiceModifier.bind(game.entityHandler)], 1, (player: Player) => player.coins === 0, ["on:coin:gained:after", "on:coin:lost:after"], game);
// HYBRID EFFECT: Can be either a replacement effect or triggered effect depending on useStack parameter.
// Modifies stats based on a condition (e.g., "while you have 0¢").
export function ConditionalStatModifierEffect(
    adders: ((entity: Entity, value: number, source: Card) => void)[],
    amount: number,
    condition: (entity: Entity, card: Card) => boolean,
    triggerEvents: TriggerEvent[],
    game: Game,
    useStack: boolean = true,
    onYourEventOnly: boolean = true
): SyncEffectFunction {
    return (data: EffectData) => {
        if (!(data.issuer instanceof Entity)) return false;
        let offEvents: (() => void)[] = [];
        
        let currentlyActive = false;
        let adderStackId: number | null = null;
        let removerStackId: number | null = null;
        // The entity the modifier was given to: it comes off that one, even if the issuer changed meanwhile (a room's
        // issuer is the active player: a +3 [hp] given on one player's turn taken off another player's maximum).
        let appliedTo: Entity | null = null;
        const apply = (entity: Entity): void => {
            currentlyActive = true;
            appliedTo = entity;
            for (const adder of adders)
                adder(entity, amount, data.it);
        };
        const unapply = (): void => {
            currentlyActive = false;
            const from = appliedTo;
            appliedTo = null;
            if (from)
                for (const adder of adders)
                    adder(from, -amount, data.it);
        };
        const applyModifierIfConditionMet = (entity: Entity): void => {
            // While on, it is about the entity it was given to.
            if (currentlyActive && appliedTo) entity = appliedTo;
            const shouldBeActive = condition(entity, data.it);

            if (shouldBeActive && !currentlyActive) {
                if (useStack) {
                    // Create the effect that will execute when the stack resolves
                    const effect = (effectData: EffectData): boolean => {
                        if(currentlyActive === true) return true; // Already applied by another trigger
                        // A static condition: checked again as it applies (a soul gained then removed before this resolved).
                        if (!condition(entity, data.it)) return true;
                        apply(entity);
                        return true;
                    };
                    adderStackId = addPassiveEffectToStack(game, effect, data, "Apply conditional stat modifier");
                } else {
                    apply(entity);
                }
            } else if (!shouldBeActive && currentlyActive) {
                if (useStack && removerStackId === null) {
                    // Create the effect that will execute when the stack resolves
                    const effect = (effectData: EffectData): boolean => {
                        removerStackId = null;
                        if(currentlyActive === false) return true; // Already removed by another trigger
                        if (condition(entity, data.it)) return true; // met again before this resolved
                        const index = game.stack.elements.findIndex(element => element.stackId === adderStackId);
                        if(index !== -1)
                        {
                            game.stack.removeAt(index);
                            adderStackId = null;
                        }
                        unapply();
                        return true;
                    };
                    removerStackId = addPassiveEffectToStack(game, effect, data, "Remove conditional stat modifier");
                } else {
                    unapply();
                }
            }
        };
        // Initial check
        applyModifierIfConditionMet(data.issuer);
        // Listen for the trigger events
        for (const triggerEvent of triggerEvents) {
            const offEvent = game.emitter.on(triggerEvent, ({ eventIssuer }) => {
                if (onYourEventOnly && data.issuer !== eventIssuer) return;
                // if(!(data.issuer instanceof Player)) 
                //     throw new GameError("ConditionalStatModifierEffect can only be applied to Players.", toSerializedTranslation("error.behaviorError", {error: "ConditionalStatModifierEffect can only be applied to Players."}));
                applyModifierIfConditionMet(data.issuer);
            });
            offEvents.push(offEvent);
        }
        // A room's "you" is the active player: as the turn changes, the one it was given to no longer has it, and the new
        // active player has it if the condition holds ("While you have 2 loot cards in your hand, you have +4 [atk].").
        if (data.it instanceof RoomCard)
            offEvents.push(game.emitter.on("on:turn:start", () => {
                if (currentlyActive && appliedTo !== data.issuer) unapply();
                applyModifierIfConditionMet(data.issuer);
            }));

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            // Remove modifier if still active
            const index = game.stack.elements.findIndex(element => element.stackId === adderStackId);
            if (index !== -1) {
                game.stack.removeAt(index);
                adderStackId = null;
            }
            if (currentlyActive) unapply();
            // Remove event listeners
            for (const offEvent of offEvents) {
                offEvent();
            }
            offEvents = [];
        });
        return true;
    };
}

// [game.entityHandler.addAttackDiceModifier.bind(game.entityHandler)], 1, (player: Player) => player.coins === 0, ["on:coin:gained:after", "on:coin:lost:after"], game);
// HYBRID EFFECT: Can be either a replacement effect or triggered effect depending on useStack parameter.
// Activates and deactivates based on a condition.
export function ConditionalEffect(
    effects: (SyncEffectFunction)[],
    condition: (player: Player, card: Card) => boolean,
    triggerEvents: TriggerEvent[],
    game: Game,
    useStack: boolean = true
): SyncEffectFunction {
    return (data: EffectData) => {
        if (!(data.issuer instanceof Player)) return false;
        let offEvents: (() => void)[] = [];
        
        let currentlyActive = false;
        let adderStackId: number | null = null;
        let removerStackId: number | null = null;
        let removers: (() => void)[] = [];

        const applyModifierIfConditionMet = (player: Player): void => {
            const shouldBeActive = condition(player, data.it);
            if (shouldBeActive && !currentlyActive) {
                if (useStack) {
                    // Create the effect that will execute when the stack resolves
                    const effect = (effectData: EffectData): boolean => {
                        if(currentlyActive === true) return true; // Already applied by another trigger
                        // A static condition: checked again as it applies (it stopped being met before this resolved).
                        if (!condition(player, data.it)) return true;
                        currentlyActive = true;
                        const firstRemoverIdx = data.it.cleaners.length;
                        for (const effect of effects)
                            effect(data);
                        removers = data.it.cleaners.slice(firstRemoverIdx); // Store the removers to call them later
                        return true;
                    };
                    adderStackId = addPassiveEffectToStack(game, effect, data, "Apply conditional stat modifier");
                } else {
                    currentlyActive = true;
                    const firstRemoverIdx = data.it.cleaners.length;
                    for (const effect of effects)
                            effect(data);
                    removers = data.it.cleaners.slice(firstRemoverIdx); // Store the removers to call them later
                }
            } else if (!shouldBeActive && currentlyActive) {
                if (useStack && removerStackId === null) {
                    // Create the effect that will execute when the stack resolves
                    const effect = (effectData: EffectData): boolean => {
                        removerStackId = null;
                        if(currentlyActive === false) return true; // Already removed by another trigger
                        if (condition(player, data.it)) return true; // met again before this resolved
                        currentlyActive = false;
                        const index = game.stack.elements.findIndex(element => element.stackId === adderStackId);
                        if(index !== -1)
                        {
                            game.stack.removeAt(index);
                            adderStackId = null;
                        }
                        else
                        {
                            for (const remover of removers)
                            {
                                if (data.it.removeCleaner(remover)) // false during cleanup(), which runs it itself
                                    remover();
                            }
                        }
                        return true;
                    };
                    removerStackId = addPassiveEffectToStack(game, effect, data, "Remove conditional stat modifier");
                } else {
                    currentlyActive = false;
                    for (const remover of removers)
                        {
                            if (data.it.removeCleaner(remover)) // false during cleanup(), which runs it itself
                                remover();
                        }
                }
            }
        };
        // Initial check
        applyModifierIfConditionMet(data.issuer);
        // Listen for the trigger events
        for (const triggerEvent of triggerEvents) {
            const offEvent = game.emitter.on(triggerEvent, ({ eventIssuer }) => {
                if (data.issuer !== eventIssuer) return;
                if(!(data.issuer instanceof Player)) 
                    throw new GameError("ConditionalStatModifierEffect can only be applied to Players.", toSerializedTranslation("error.behaviorError", {error: "ConditionalStatModifierEffect can only be applied to Players."}));
                applyModifierIfConditionMet(data.issuer);
            });
            offEvents.push(offEvent);
        }

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            // Remove modifier if still active
            const index = game.stack.elements.findIndex(element => element.stackId === adderStackId);
            if (currentlyActive || index !== -1) {
                currentlyActive = false; 
                if(index !== -1)
                    {
                        game.stack.removeAt(index);
                        adderStackId = null;
                    }
                else 
                    for (const remover of removers)
                    {
                        if (data.it.removeCleaner(remover)) // false during cleanup(), which runs it itself
                            remover();
                    }
            }
            // Remove event listeners
            for (const offEvent of offEvents) {
                offEvent();
            }
            offEvents = [];
        });
        return true;
    };
}

// REPLACEMENT EFFECT: Uses "prevent" - does not use the stack.
// Card text: "Prevent the next X damage you would take this turn. When you prevent damage this way, deal Y damage to another player."
// Note: The prevention is a replacement effect, but the damage dealt afterward is a triggered effect.
export function preventDamageAndDealDmgOnPreventEffect(prevent: number, deal: number | "prevented", protect: "issuer" | "next", game: Game, canTargetMonsters: boolean = false): SyncEffectFunction {
    return (data: EffectData) => {
        const protectedPlayer: Player = protect === "issuer" ? data.issuer : data.next;
        if(!(protectedPlayer instanceof Player)) return false;
        // Who can receive the damage: other living players, plus living monsters when canTargetMonsters.
        const retaliationTargets = (): Entity[] => [
            ...game.players.filter(p => p !== protectedPlayer && p.isDead === false),
            ...(canTargetMonsters ? game.monsters.filter(m => m.isDead === false) : []),
        ];
        const retaliationPrompt = (amount: number): SerializedTranslation => canTargetMonsters
            ? toSerializedTranslation("pending.targetToDealDamageTo", { value: amount })
            : toSerializedTranslation("pending.playerToDealDamageTo");
        for(let i = game.stack.size - 1; i >= 0; i--)
            if(game.stack.elements[i] instanceof DamageOnStack)
            {
                const damageOnStack = game.stack.elements[i] as DamageOnStack;
                if(damageOnStack.damage[0]! <= 0)
                    continue;
                if( damageOnStack.receiver === protectedPlayer)
                {
                    const current = damageOnStack.damage[0] ?? 0;
                    const prevented = Math.min(current, prevent);
                    damageOnStack.damage[0] = current - prevented;
                    const effect = async (data: EffectData): Promise<boolean> => {
                        if( prevented <= 0) return false;
                        if (!(data.issuer instanceof Player)) return false;
                        
                        // Deal 1 damage to another player
                        const otherPlayers = retaliationTargets();
                        if (otherPlayers.length === 0) return false;
                        const selection = await data.selectAndRecord(game, data.issuer, 1, 1, otherPlayers, retaliationPrompt(deal === "prevented" ? prevented : deal), data.serializedCardAndBox, true, true);
                        if (selection.selected.length > 0) {
                            const chosenPlayer = selection.selected[0]!;
                            game.entityHandler.dealDamage(data.issuer, chosenPlayer, data.cardAndBox, deal === "prevented" ? prevented : deal);
                            return true;
                        }
                        return false;
                    }
                    addPassiveEffectToStack(game, effect, data, `Prevent ${prevent} damage and deal ${deal} damage to another player.`);
                    return true;
                }
            }
        let offDamage: (() => void) | null = null;
        let offTurn: (() => void) | null = null;
        const temp: TemporaryEffect = getTemporaryEffect(data);
        protectedPlayer.addTemporaryEffect(temp);

        const cleanup = (): void => {
            protectedPlayer.removeTemporaryEffect(temp);
            offDamage?.();
            offTurn?.();
            offDamage = null;
            offTurn = null;
        };

        // Listen for the next damage event on this player
        offDamage = game.emitter.on("on:damage:would-take", (eventData: OnDamageWouldTakeData) => {
            const { eventIssuer, damageArray } = eventData;
            const target = protectedPlayer;
            if (target !== eventIssuer) return;
            const current = damageArray[0] ?? 0;
            if( current <= 0) return;
            if (!(data.issuer instanceof Player)) return;
            const effect = async (data: EffectData): Promise<boolean> => {
                const current = damageArray[0] ?? 0;
                if( current <= 0) return false;
                cleanup(); // one-shot
                const prevented = Math.min(current, prevent);
                damageArray[0] = Math.max(0, damageArray[0]! - prevent);
                if (!(data.issuer instanceof Player)) return false;
                
                // Deal 1 damage to another player
                const otherPlayers = retaliationTargets();
                if (otherPlayers.length === 0) return false;
                const selection = await data.selectAndRecord(game, data.issuer, 1, 1, otherPlayers, retaliationPrompt(deal === "prevented" ? prevented : deal), data.serializedCardAndBox, true, true);
                if (selection.selected.length > 0) {
                    const chosenPlayer = selection.selected[0]!;
                    game.entityHandler.dealDamage(data.issuer, chosenPlayer, data.cardAndBox, deal === "prevented" ? prevented : deal);
                    return true;
                }
                return false;
            }
            addReplacement(game, eventData, data, effect);
        });

        // Expire at end of turn if unused
        offTurn = game.emitter.on("till:turn:end", cleanup);

        return true;
    };
}

export function lootPlusXExceptLootStepEffect(game: Game, x: number): SyncEffectFunction {
    return (data: EffectData) => {
        let offLoot: (() => void) | null = null;
        offLoot = onGainReplacement(game, "on:loot:would", (eventData: OnLootWouldData) => {
            if (data.issuer !== eventData.eventIssuer) return;
            if(eventData.reason === "lootStep") return; // Does not apply during the loot step
            addReplacement(game, eventData, data, () => {
                eventData.numberOfCards[0]! += x;
                return true;
            });
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offLoot?.();
            offLoot = null;
        });
        return true;
    };
}


export function changeRollXToYEffect(game: Game, x: number, y: number[]): SyncEffectFunction {
    return (data: EffectData) => {
        let offRoll: (() => void) | null = null;
        // Listen for the next would roll event on this player
        offRoll = game.emitter.on("on:dice:would-roll", ({eventIssuer, diceRoll}: OnDiceWouldRollData) => {
            if (data.issuer !== diceRoll.issuer) return;
            if (diceRoll.value === x) {
                // Create the effect that will execute when the stack resolves
                const effect = async (effectData: EffectData): Promise<boolean> => {
                    if (!(effectData.issuer instanceof Player)) return false;
                    const value = (await effectData.selectAndRecord(game, effectData.issuer, 0, 1, [...y], toSerializedTranslation("pending.resultOfDiceRoll"), data.serializedCardAndBox, true, true)).selected[0]!;
                    if(!value) return false; // Player chose not to change the roll
                    diceRoll.value = value;
                    return true;
                };
                
                // Add to stack instead of executing immediately
                addPassiveEffectToStack(game, effect, data, `You may change roll ${x} to ${y}`);
            }
        });
        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offRoll?.();
            offRoll = null;
        });
        return true;
    };
}

export function giveThisToAnotherPlayerInsteadOfDiscardEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offDiscard: (() => void) | null = null;
        offDiscard = game.emitter.on("on:card:discarded:before", (eventData: OnCardDiscardBeforeData) => {
            if(data.it !== eventData.card) return;
            eventData.card = null; // Prevent the card from being discarded for now.
            data.it.cleanup();
            // Not given to another player (none, or this is cancelled): it is discarded, this listener being off.
            const discard = (): void => game.cardHandler.discard(data.it);
            const effect = async (effectData: EffectData): Promise<boolean> => {
                if (!(effectData.issuer instanceof Player) || data.it instanceof MonsterCard === false) {
                    discard();
                    return false;
                }
                const otherPlayers = game.players.filter(p => p !== effectData.issuer);
                const chosenPlayer = otherPlayers.length === 0 ? undefined
                    : (await effectData.selectAndRecord(game, effectData.issuer, 1, 1, otherPlayers, toSerializedTranslation("pending.playerToGiveCardTo"), data.serializedCardAndBox, true, true)).selected[0];
                if (chosenPlayer)
                    await game.cardHandler.addCurse(chosenPlayer, data.it);
                else
                    discard();
                return true;
            };
            offDiscard?.();
            offDiscard = null;
            addPassiveEffectToStack(game, effect, data, `Give this card to another player instead of discarding it.`, undefined, discard);
        });
        // Out of play, it is replaced if put into discard in the same step (removed from its player, then discarded:
        // CardHandler.destroyCurse). Else (shuffled into the monster deck, …) its listener goes once the step is over: it
        // would add up each time the card comes back, and act wherever the card is (discarded from the monster deck).
        data.it.cleaners.push(() => {
            const off = offDiscard;
            queueMicrotask(() => {
                if (off === null || offDiscard !== off) return; // already off (it replaced a discard), or listening anew
                off();
                offDiscard = null;
            });
        });
        return true;
    };
}

export function changeRollToXIfItIsXEffect(game: Game, values: number[], x: number): SyncEffectFunction {
    return (data: EffectData) => {
        let offEndTurn: (() => void) | null = null;
        let offRoll: (() => void) | null = null;
        // Listen for the next would roll event on this player
        offRoll = game.emitter.on("on:dice:would-roll", ({eventIssuer, diceRoll}: OnDiceWouldRollData) => {
            if (values.includes(diceRoll.value)) {
                // Create the effect that will execute when the stack resolves
                const effect = (effectData: EffectData): boolean => {
                    diceRoll.value = x;
                    return true;
                };
                
                // Add to stack instead of executing immediately
                addPassiveEffectToStack(game, effect, data, `Change the roll to ${x}`);
            }
        });
        // Rules, continuous effects: it lasts till end of turn, even if the card that created it changes control or
        // leaves play meanwhile (so it isn't one of the card's cleaners).
        offEndTurn = game.emitter.on("till:turn:end", () => {
            offRoll?.();
            offRoll = null;
            offEndTurn?.();
            offEndTurn = null;
        });
        return true;
    };
}


export function gainPlusTreasureEffect(game: Game, amount: number): SyncEffectFunction {
    return (data: EffectData) => {
        let offGainTreasure: (() => void) | null = null;
        offGainTreasure = onGainReplacement(game, "on:item:gained", (eventData: OnItemGainedData) => {
            if (data.issuer !== eventData.eventIssuer) return;
            addReplacement(game, eventData, data, () => {
                eventData.amount += amount;
                return true;
            });
        });
        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offGainTreasure?.();
            offGainTreasure = null;
        });
        return true;
    };
}


export function onFirstDamageEachTurnEffect(functions: EffectFunction[], game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offDamage: (() => void) | null = null;
        offDamage = game.emitter.on("on:damage:taken:first-time-each-turn", (eventData: OnDamageTakenData) => {
            const { eventIssuer, damage: dmg } = eventData;
            if (data.issuer !== eventIssuer) return;
            
            // Create the effect that will execute when the stack resolves
            const effect = async (effectData: EffectData): Promise<boolean> => {
                for (const func of functions)
                    await func(effectData);
                return true;
            };
            
            // Add to stack instead of executing immediately
            addPassiveEffectToStack(game, effect, data, "On first damage each turn effect");
        });
        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offDamage?.();
            offDamage = null;
        });
        return true;
    };
}


// REPLACEMENT EFFECT: Uses "instead" - does not use the stack.
// Card text: "If this would be destroyed, it becomes a soul instead."
export function becomeSoulInsteadOfDestructionEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offDestroy: (() => void) | null = null;
        // Listen for the next damage event on this player
        offDestroy = game.emitter.on("on:item:destroyed", (eventData: OnItemDestroyedData) => {
            const { eventIssuer, cards } = eventData;
            // "This" in an ability another card has (Golden Trinket copying The Chest's) is that card.
            const self = active.holderOf(data);
            eventData.cards = eventData.cards.filter(c => c !== self);
            if (!(data.issuer instanceof Player)) return;
            if (!cards.includes(self)) return;
            if(!(self instanceof ItemCard))
                throw new GameError("becomeSoulInsteadOfDestructionEffect can only be applied to ItemCards.", toSerializedTranslation("error.behaviorError", {error: "becomeSoulInsteadOfDestructionEffect can only be applied to ItemCards."}));
            if (self instanceof RoomCard) {
                // A room leaves its slot (its abilities stop, the slot is refilled), then is the active player's soul.
                if (!game.rooms?.removeFromSlot(self)) return;
                self.soul = 1;
                game.cardHandler.addSoul(data.issuer, self);
                return;
            }
            // It leaves play first (a card is in one place only), then is the player's soul.
            game.cardHandler.takeFromZone(self);
            self.soul = 1;
            game.cardHandler.addSoul(data.issuer, self);
        });
        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offDestroy?.();
            offDestroy = null;
        });
        return true;
    };
}

// REPLACEMENT EFFECT: Modifies purchase cost - does not use the stack.
// Reduces the cost of shop items.
export function shopItemsCostLessEffect(discount: number, game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const issuer = data.issuer;
        if(!(issuer instanceof Player)) 
            throw new GameError("shopItemsCostLessEffect can only be applied to Players.", toSerializedTranslation("error.behaviorError", {error: "shopItemsCostLessEffect can only be applied to Players."}));
        issuer.priceModifier -= discount;
        data.it.cleaners.push(() => {
            issuer.priceModifier += discount;
        });
        return true;
    };
}

// REPLACEMENT EFFECT: "While voting, you may vote an additional time." - does not use the stack.
export function voteAdditionalTimeEffect(nb: number, game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        const issuer = data.issuer;
        if(!(issuer instanceof Player))
            throw new GameError("voteAdditionalTimeEffect can only be applied to Players.", toSerializedTranslation("error.behaviorError", {error: "voteAdditionalTimeEffect can only be applied to Players."}));
        issuer.addAdditionalVotes(nb);
        data.it.cleaners.push(() => {
            issuer.addAdditionalVotes(-nb);
        });
        return true;
    };
}

// "When another player kills you, give this to them": before the death penalty (no timing given), so it can't be the penalty item.
export function giveThisToKillerEffect(game: Game): SyncEffectFunction {
    return onYourEventEffect("on:death:before-penalty", [], game, "giveThisToKillerEffect", false,
        (data: EffectData, eventData: OnDeathBeforePenaltyData) => {
            if(!(data.issuer instanceof Player)) return false;
            const { eventIssuer, target } = eventData;
            if (data.issuer !== eventIssuer) return false;
            if(!(target instanceof Player)) return false;
            game.cardHandler.give(data.issuer, target, data.it);
            return true;
        }, false);
}


/**
 * Listens to attacks declared on a monster, whether in a slot or revealed from the monster deck
 * (rules, Attacking). Returns the unsubscriber.
 */
export function onAttackDeclaredOnMonster(game: Game, listener: (player: Player, monster: Monster) => void): () => void {
    const offSlot = game.emitter.on("on:attack:declared:monster", ({ eventIssuer, monster }) => {
        if (monster[0]) listener(eventIssuer, monster[0]);
    });
    const offTopDeck = game.emitter.on("on:attack:declared:topdeck", ({ eventIssuer, monster }) => {
        listener(eventIssuer, monster);
    });
    return () => { offSlot(); offTopDeck(); };
}

export function monstersYouAttackModifiers(game: Game, modifier: number): SyncEffectFunction{
    return (data: EffectData) => {
        let offDeclareAttack: (() => void) | null = null;
        let offEndTurn: (() => void) | null = null;
        offDeclareAttack = onAttackDeclaredOnMonster(game, (player, monster) => {
            if (player !== data.issuer) return;
            const newData = new EffectData(data.it, data.issuerProvider, [monster]);
            temporaryStatModifierEffect([game.entityHandler.addDC.bind(game)], modifier, game, "next")(newData);
        });
        offEndTurn =  game.emitter.on("on:turn:end", () => {
            offDeclareAttack?.();
            offDeclareAttack = null;
            offEndTurn?.();
            offEndTurn = null;

        });
        return true;
    };
}

export function itemCostLessToActivateEffect(game: Game, discount: number): SyncEffectFunction {
    return (data: EffectData) => {
        let offLoseCoin: (() => void) | null = null;
        if(!(data.issuer instanceof Player))
            throw new GameError("itemCostLessToActivateEffect can only be applied to Players.", toSerializedTranslation("error.behaviorError", {error: "itemCostLessToActivateEffect can only be applied to Players."}));
        offLoseCoin = game.emitter.on("on:coin:lost:before", (eventData: OnCoinsLostBeforeData) => {
                const { eventIssuer, coinToLose, reason } = eventData;
            if (data.issuer !== eventIssuer) return;
            if(reason !== "paiement") return;
            eventData.coinToLose = Math.max(0, coinToLose - discount);
        });
        data.it.cleaners.push(() => {
            offLoseCoin?.();
            offLoseCoin = null;
        });
        return true;
    };
}


export function onMonsterDeathEffect(
    effectFunctions: EffectFunction[],
    game: Game,
    description: string): SyncEffectFunction {
    return (data: EffectData) => {
        let offDamage: (() => void) | null = null;
        
        offDamage = game.emitter.on("on:death:monster", (eventData: OnDeathMonsterData) => {
            const { eventIssuer, target } = eventData;
            if (!(eventIssuer instanceof Monster)) return;
            
            // Add all effects as a single stack element
            const effect = async (effectData: EffectData): Promise<boolean> => {
                if(description.includes(" the player who killed it "))
                {
                    data.targets = [];
                    data.clearSelectionRecord();
                    effectData.addTarget(target);
                }
                for (const func of effectFunctions) {
                    await func(effectData);
                }
                return true;
            };
            addPassiveEffectToStack(game, effect, data, description);
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offDamage?.();
            offDamage = null;
        });
        return true;
    };
}

export function lootStepEffect(
    effectFunctions: SyncEffectFunction[],
    game: Game,
    anyPlayer: boolean = false
): SyncEffectFunction {
    return (data: EffectData) => {
        let offDamage: (() => void) | null = null;

        offDamage = game.emitter.on("on:loot:step", (eventData: OnLootStepData) => {
            const { eventIssuer } = eventData;
            if (!anyPlayer && data.issuer !== eventIssuer) return;
            const triggerData = anyPlayer ? data.withIssuer((): Entity => eventIssuer) : data;
            for (const func of effectFunctions)
                func(triggerData);
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offDamage?.();
            offDamage = null;
        });
        return true;
    };
}
export function levelDownInsteadOfDeathPenaltyEffect(
    game: Game,
    minLvl: number 
): SyncEffectFunction {
    return onYourEventEffect("on:death:before-penalty", [], game, "levelDownInsteadOfDeathPenaltyEffect", false, 
        (data: EffectData, eventData: OnDeathBeforePenaltyData) => {
            if(!(data.issuer instanceof Player)) return false;
            const { eventIssuer } = eventData;
            if (data.issuer !== eventIssuer) return false;
            if(data.it.counters.value("normal") <= minLvl) return false;
            game.cardHandler.addToCounter(data.issuer, data.it, "normal", -1);
            eventData.values.paysPenalty = false;
            return true;
        }, false);
}

// "Each time a player dies, before paying penalties, loot 1."
export function lootOnPlayerDeathEffect(
    amount: number,
    game: Game
): SyncEffectFunction {
    return (data:EffectData) => {
        let offDeath: (() => void) | null = null;

        const cleanup = (): void => {
            offDeath?.();
            offDeath = null;
        };

        // Listen for damage events on this player
        offDeath = game.emitter.on("on:death:before-penalty", (eventData: OnDeathBeforePenaltyData) => {
            const { eventIssuer, target: from, source } = eventData;
            if (eventIssuer instanceof Player) {
                // Create the effect that will execute when the stack resolves
                const effect = (effectData: EffectData): boolean => {
                    if (!(effectData.issuer instanceof Player)) 
                        throw new GameError("lootOnPlayerDeathEffect can only be applied to Players.", toSerializedTranslation("error.behaviorError", {error: "lootOnPlayerDeathEffect can only be applied to Players."}));
                    game.loot(effectData.issuer, amount);
                    return true;
                };
                
                // Add to stack instead of executing immediately
                addPassiveEffectToStack(game, effect, data, `Loot ${amount} on player death`);
            }
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            cleanup();
        });

        return true;
    };
}
// If you would gain any number of \u00A2, gain that much + amount\u00A2 instead.
// REPLACEMENT EFFECT: Uses "if you would" and "instead" - does not use the stack.
// Card text: "If you would gain any number of ¢, gain that much +X¢ instead."
export function gainPlusCoinsEffect(
    amount: number,
    game: Game
): SyncEffectFunction {
    return (data:EffectData) => {
        let offGainCoin: (() => void) | null = null;

        const cleanup = (): void => {
            offGainCoin?.();
            offGainCoin = null;
        };

        offGainCoin = onGainReplacement(game, "on:coin:gained", (eventData: OnCoinWouldGainData) => {
            if (data.issuer !== eventData.eventIssuer) return;
            addReplacement(game, eventData, data, () => {
                const current = eventData.coinGained[0] ?? 0;
                if (current <= 0) return false; // a gain replaced by nothing (e.g. Bum-bo) stays replaced
                eventData.coinGained[0] = current + amount;
                return true;
            });
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            cleanup();
        });

        return true;
    };
}

export function lootAfterFlippingEffect(game: Game, amount: number): SyncEffectFunction {
    return (data: EffectData) => {
        let offFlip: (() => void) | null = null;

        offFlip = game.emitter.on("on:card:flipped", (eventData: OnCardFlippedData) => {
            const { eventIssuer, card } = eventData;
            if (data.issuer !== eventIssuer) return;
            if(card !== data.it) return;

            // Create the effect that will execute when the stack resolves
            const effect = (effectData: EffectData): boolean => {
                if (!(effectData.issuer instanceof Player)) return false;
                game.loot(effectData.issuer, amount);
                return true;
            };
            
            // Add to stack instead of executing immediately
            addPassiveEffectToStack(game, effect, data, `Loot ${amount} after flipping`);
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offFlip?.();
            offFlip = null;
        });
        return true;
    };
}

// Each time you roll an attack roll, 
export function onAttackRollEffect(
    rollValues: number[],
    effect: EffectFunction,
    game: Game,
    event: "on:attack:roll:modifier" | "on:attack:roll"
): SyncEffectFunction {
    return (data:EffectData) => {
        let offEffect: (() => void) | null = null;
        // Listen for the next damage event on this player
        offEffect = game.emitter.on(event, (eventData: OnRollData) => {
            const { eventIssuer, dice } = eventData;
            if (data.issuer !== eventIssuer) return;
            if (rollValues.includes(dice.value)) {
                // Create the effect that will execute when the stack resolves
                const stackEffect = async (effectData: EffectData): Promise<boolean> => {
                    return effect(effectData);
                };
                
                // Add to stack instead of executing immediately
                addPassiveEffectToStack(game, stackEffect, data, "On attack roll effect");
            }
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offEffect?.();
            offEffect = null;
        });
        return true;
    };
}

// Each time the attacking player rolls an attack roll of X
export function onAttackingPlayerRollEffect(
    rollValues: number[],
    effect: EffectFunction,
    game: Game,
    diceIssuerIssueTheEvent: boolean = false
): SyncEffectFunction {
    return (data: EffectData) => {
        let offEffect: (() => void) | null = null;
        
        offEffect = game.emitter.on("on:dice:resolved", (eventData: OnRollData) => {
            const { dice } = eventData;
            if( !dice.issuer.isEngagedInCombat || !dice.attackRoll || data.it.entity === undefined || !data.it.entity.isEngagedInCombat)
                return;
            // Only trigger for attack rolls with specified values
            if (rollValues.includes(dice.value)) {
                // Create the effect that will execute when the stack resolves
                const copyData = diceIssuerIssueTheEvent && dice.issuer !== undefined
                    ? data.withIssuer((): Entity => dice.issuer)
                    : data;
                const stackEffect = async (effectData: EffectData): Promise<boolean> => {
                    return effect(effectData);
                };
                
                // Add to stack instead of executing immediately
                addPassiveEffectToStack(game, stackEffect, copyData, "On attacking player attack roll effect");
            }
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offEffect?.();
            offEffect = null;
        });
        return true;
    };
}

export function onWouldRollEffect(
    effectFunctions: EffectFunction[],
    values: number[],
    game: Game
): SyncEffectFunction {
    return (data: EffectData) => {
        let offDamage: (() => void) | null = null;

        offDamage = game.emitter.on("on:dice:would-roll", ({eventIssuer, diceRoll}: OnDiceWouldRollData) => {
            // if (data.issuer !== eventIssuer) return;
            if (!values.includes(diceRoll.value)) return;
            const newData = new EffectData(data.it, data.issuerProvider, [diceRoll], data.visualEffectBox);
            
            // Create the effect that will execute when the stack resolves
            const effect = async (effectData: EffectData): Promise<boolean> => {
                for (const func of effectFunctions)
                    await func(effectData);
                return true;
            };
            
            // Add to stack instead of executing immediately
            addPassiveEffectToStack(game, effect, newData, "On would roll effect");
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offDamage?.();
            offDamage = null;
        });
        return true;
    };
}

export function onRollEffect(
    rollValues: number[],
    effect: EffectFunction,
    game: Game,
    diceIssuerIssueTheEvent: boolean = false
): SyncEffectFunction {
    return (data: EffectData) => {
        let offEffect: (() => void) | null = null;
        // Listen for the next damage event on this player
        offEffect = game.emitter.on("on:dice:resolved", (eventData: OnRollData) => {
            const { dice } = eventData;
            // For monsters, only trigger if the monster is currently engaged in combat
            // if (data.issuer instanceof Monster && !data.issuer.isEngagedInCombat) {
            //     return;
            // }
            if (rollValues.includes(dice.value))
            {
                const newData:EffectData =  new EffectData(data.it, data.issuerProvider, [dice], data.visualEffectBox);
                
                // Create the effect that will execute when the stack resolves
                const stackEffect = async (effectData: EffectData): Promise<boolean> => {
                    return effect(effectData);
                };
                
                if (diceIssuerIssueTheEvent && dice.issuer !== undefined) {
                    newData.issuerProvider = (): Entity => dice.issuer;
                    newData.targets = [];
                }
                // Add to stack instead of executing immediately
                addPassiveEffectToStack(game, stackEffect, newData, "On roll effect");
            }
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offEffect?.();
            offEffect = null;
        });
        return true;
    };
}

// When the active player rolls a specific value
export function onActivePlayerRollEffect(
    rollValues: number[],
    effect: EffectFunction,
    game: Game
): SyncEffectFunction {
    return (data: EffectData) => {
        let offEffect: (() => void) | null = null;
        
        offEffect = game.emitter.on("on:dice:resolved", (eventData: OnRollData) => {
            const { dice } = eventData;
            // Only trigger if the roll issuer is the active player
            if (dice.issuer !== game.currentPlayer) {
                return;
            }
            
            if (rollValues.includes(dice.value)) {
                // Create the effect that will execute when the stack resolves
                const stackEffect = async (effectData: EffectData): Promise<boolean> => {
                    return effect(effectData);
                };
                // Add to stack instead of executing immediately
                addPassiveEffectToStack(game, stackEffect, data, "On active player roll effect");
            }
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offEffect?.();
            offEffect = null;
        });
        return true;
    };
}

// REPLACEMENT EFFECT: Uses "this enters play" - does not use the stack.
export function startWithNCountersEffect(
    n: number,
    game: Game
): SyncEffectFunction {
    return (data: EffectData) => {
        if(data.it.startingCountersGiven)
            return true;
        data.it.startingCountersGiven = true;
        // "Starts with X counters" / "starts at level X": the card has X, it doesn't get X more. Counters aren't copied
        // (rules, Copying), so a card that copies or gains such an item again (Is You choosing Ball of Tumors each turn)
        // is set back to X instead of piling up the counters left from the earlier copy.
        game.cardHandler.addToCounter(data.issuer, data.it, "normal", n - data.it.counters.value("normal"));
        return true;
    };
}


export function attackingPlayerDealDamageOnRollOf(
    game: Game,
    n: number,
    s: string
): SyncEffectFunction {
    return onAnyEventEffect("on:dice:resolved", [], game, s,
            (data: EffectData, event: OnRollData) =>
            {
                if(!event.dice.attackRoll) return false;
                const target = event.dice.attackData?.target;
                if(target !== data.issuer) return false;
                if(event.dice.value !== n) return false;
                if(event.eventIssuer.isEngagedInCombat === false || target.isEngagedInCombat === false) return false;
                const effect: SyncEffectFunction = active.dealDamageToTargetEffect(game, game.entityHandler.getAttack(event.eventIssuer),false, [], "current");
                const newData: EffectData = new EffectData(data.it, ()=>event.eventIssuer, [target], data.visualEffectBox);
                addPassiveEffectToStack(game, effect, newData, s, data.visualEffectBox);
                return true;
            },
            false
         );
}

// REPLACEMENT EFFECT: Uses "prevent" - does not use the stack.
// Card text: "If you would take damage while this has counters on it, remove that many counters and prevent that much damage."
export function preventDamageByRemovingCountersEffect(
    game: Game
): SyncEffectFunction {
    return (data: EffectData) => {
        let offEffect: (() => void) | null = null;

        const cleanup = (): void => {
            offEffect?.();
            offEffect = null;
        };

        // Listen for the next damage event on this player
        offEffect = game.emitter.on("on:damage:would-take", (eventData: OnDamageWouldTakeData) => {
            const { eventIssuer, damageArray } = eventData;
            if (data.issuer !== eventIssuer) return;
            if ((data.it.counters.value("normal") ?? 0) <= 0) return; // no counters left: it keeps working if it gets new ones
            addReplacement(game, eventData, data, () => {
                const current = damageArray[0] ?? 0;
                const prevented = Math.min(current, data.it.counters.value("normal") ?? 0);
                if(prevented <= 0) return false;
                damageArray[0] = current - prevented;
                game.cardHandler.addToCounter(data.issuer, data.it, "normal", -prevented);
                return true;
            });
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            cleanup();
        });

        return true;
    };
}

export function preventDamageAndDealOnDeathEffect(game: Game, damagePrevented: number, damageAmount: number): SyncEffectFunction {
    return (data: EffectData) => {
        let offDamage: (() => void) | null = null;
        let offDeath: (() => void) | null = null;
        let offEndTurn: (() => void) | null = null;
        if(!(data.issuer instanceof Player)) return false;
        const target = data.next;
        const temp: TemporaryEffect = getTemporaryEffect(data);

        const cleanup = (): void => {
            offDamage?.();
            offDeath?.();
            offEndTurn?.();
            offDamage = null;
            offDeath = null;
            offEndTurn = null;
            target.removeTemporaryEffect(temp);
        };
        if(!target || !(target instanceof Player)) return false;
        const newData = new EffectData(data.it, () => target, [], data.visualEffectBox);
        preventNextDamageUpToEffect(damagePrevented, game)(newData); // Reuse the preventNextDamageUpToEffect to handle the prevention part
        // Listen for death of the player from this damage
        
        target.addTemporaryEffect(temp);
        offDeath = game.emitter.on("on:death:before-penalty", (deathEventData: OnDeathBeforePenaltyData) => {
            const { eventIssuer } = deathEventData;
            if (target !== eventIssuer) return;
            const effect = () => {
                for(const player of game.eachPlayerStackOrder(data.issuer)) {
                    if(player !== data.issuer && !player.isDead && player !== eventIssuer) {
                        game.entityHandler.dealDamage(data.issuer, player, data.cardAndBox, damageAmount);
                    }
                }
                return true;
            }
            addPassiveEffectToStack(game, effect, data, "deal damage to all other players on death");
            cleanup(); // One-shot: remove listeners after triggering
        });

        offEndTurn = game.emitter.on("till:turn:end", () => {
            cleanup();
        });
        // No card cleaner: the effect of the resolved loot lasts till end of turn even if the card leaves the discard (rule 351).

        return true;
    };
}
export function eachOtherPlayerRevealsHandEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        for(const player of game.players) {
            if(player !== data.issuer) {
                player.handRevealed = true;
            }
        }
        data.it.cleaners.push(() => {
            for(const player of game.players) {
                if(player !== data.issuer) {
                    player.handRevealed = false;
                }
            }
        });
        return true;
    };
}


export function nextRollModifier(game: Game, type: "any" | "attack", amount: number, issuerType: "any" | "active" | "issuer"): SyncEffectFunction
{
    const event:TriggerEvent = type === "any" ? "on:dice:resolved" : "on:attack:roll";
    return (data: EffectData) => {
        let offTurn: (() => void) | null = null;
        let offRoll: (() => void) | null = null;
        if(issuerType === "issuer" && data.issuer instanceof Player === false)
            return false;
        const tempEffect = getTemporaryEffect(data);
        const holder = issuerType === "issuer" ? data.issuer : game.currentPlayer;
        holder.addTemporaryEffect(tempEffect);

        let players = issuerType === "active" ? [game.currentPlayer] 
                : issuerType === "issuer" ? [data.issuer] 
                : game.players;
        for(const player of players)
        {
            if(type === "attack")
                game.entityHandler.addAttackDiceModifier(player, amount, data.it);
            else
                game.entityHandler.addDiceModifier(player, amount, data.it);
        }
        

        // "Your next roll" lasts until you roll; the others only last this turn.
        if(issuerType !== "issuer")
            offTurn = game.emitter.on("till:turn:end", () => { // may start during the end phase (e.g. Polycephalus damaged by an end-of-turn trigger)
                clean();
            });
        
        offRoll = game.emitter.on(event, (eventData: OnRollData) => {
            if(type === "attack" && !eventData.dice.attackRoll) return;
            if(issuerType === "active" && eventData.eventIssuer !== game.currentPlayer) return;
            if(issuerType === "issuer" && eventData.eventIssuer !== data.issuer) return;
            clean();
        });

        // Store cleanup function
        const clean = () => {
            holder.removeTemporaryEffect(tempEffect);
            for(const player of players)
            {
                if(type === "attack")
                    game.entityHandler.addAttackDiceModifier(player, -amount, data.it);
                else
                    game.entityHandler.addDiceModifier(player, -amount, data.it);
            }
            offTurn?.();
            offRoll();
        }
        
        return true;
    };
}

// REPLACEMENT EFFECT: Uses "if you would" and "instead" - does not use the stack.
// Card text: "If you would take any amount of damage, take that much damage +X instead."
export function takeDamagePlusEffect(
    amount: number,
    game: Game
): SyncEffectFunction {
    return (data:EffectData) => {
        let offDamage: (() => void) | null = null;

        const cleanup = (): void => {
            offDamage?.();
            offDamage = null;
        };

        // Listen for the next damage event on this player
        offDamage = game.emitter.on("on:damage:would-take", (eventData: OnDamageWouldTakeData) => {
            const { eventIssuer, damageArray } = eventData;
            if (data.issuer !== eventIssuer) return;
            const effect:EffectFunction = () => 
                {
                    const current = damageArray[0] ?? 0;
                    if (current <= 0) return true; // fully prevented damage stays prevented
                    damageArray[0] = current + amount;
                    return true;
                }
            addReplacement(game, eventData, data, effect);
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            cleanup();
        });

        return true;
    };
}

export function addAttackToYourNextAttackRollEffect(game: Game, amount: number): SyncEffectFunction {
    return (data: EffectData) => {
        let offEffect: (() => void) | null = null;
        let offEndTurn: (() => void) | null = null;
        const temp: TemporaryEffect = getTemporaryEffect(data);
        data.issuer.addTemporaryEffect(temp);
        let active = true;
        // Listen for the next damage event on this player
        offEffect = game.emitter.on("on:attack:roll:modifier", (eventData: OnRollData) => {
            const { eventIssuer, dice } = eventData;
            if (data.issuer !== eventIssuer) return;
            if(!active) return;
            active = false;
            dice.additionalDamageDealt += amount;
            offEffect?.();
            offEffect = null;
        });

        offEndTurn = game.emitter.on("till:turn:end", (eventData: OnTurnEndData) => {
            const { eventIssuer } = eventData;
            data.issuer.removeTemporaryEffect(temp);
            offEffect?.();
            offEffect = null;
            offEndTurn?.();
            offEndTurn = null;
        });

        return true;
    };
}

// REPLACEMENT EFFECT: Uses "if you would" and "instead" - does not use the stack.
// Card text: "If you would loot any number of loot cards, loot double that number instead."
export function lootDoubleThisTurnEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offEffect: (() => void) | null = null;
        let offEndTurn: (() => void) | null = null;
        const temp: TemporaryEffect = getTemporaryEffect(data);
        data.issuer.addTemporaryEffect(temp);
        const target = data.next;
        offEffect = onGainReplacement(game, "on:loot:would", (eventData: OnLootWouldData) => {
            if (target !== eventData.eventIssuer) return;
            addReplacement(game, eventData, data, () => {
                eventData.numberOfCards[0]! *= 2;
                return true;
            });
        });

        offEndTurn = game.emitter.on("till:turn:end", (eventData: OnTurnEndData) => {
            const { eventIssuer } = eventData;
            data.issuer.removeTemporaryEffect(temp);
            offEffect?.();
            offEffect = null;
            offEndTurn?.();
            offEndTurn = null;
        });

        // Store cleanup function on the card for when it's removed/destroyed

        return true;
    };
}
export function killOnDoubleAttackRollEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offEffect: (() => void) | null = null;
        let offTurn: (() => void) | null = null;

        // Kept on the card for its controller: subscribing the ability again for the same controller keeps the streak,
        // a new controller starts a new one.
        const memory = data.it.abilityMemory("killOnDoubleAttackRoll", data.issuer, () => ({ prevRollThisTurn: null as number | null }));
        offEffect = game.emitter.on("on:attack:roll", (eventData: OnRollData) => {
            const { eventIssuer, dice } = eventData;
            const target = dice.attackTarget;
            if(data.issuer !== eventIssuer) return;
            if(memory.prevRollThisTurn === dice.value)
                game.entityHandler.kill(data.issuer, target, data.cardAndBox);
            memory.prevRollThisTurn = dice.value;
        });

        offTurn = game.emitter.on("on:turn:end", () => {
            memory.prevRollThisTurn = null;
        });



        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            offEffect?.();
            offEffect = null;
            offTurn?.();
            offTurn = null;
        });
        return true;
    };
}

// REPLACEMENT EFFECT: Uses "instead" - does not use the stack.
// Card text: "The next time a player would loot, they loot from the top of the loot discard instead."
// Replaces the source deck for looting.
export function lootFromDiscardEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offEffect: (() => void) | null = null;
        offEffect = onGainReplacement(game, "on:loot:would", (eventData: OnLootWouldData) => {
            addReplacement(game, eventData, data, () => {
                const { eventIssuer, numberOfCards } = eventData;
                while(numberOfCards[0]! > 0)
                {
                    const card = game.decks["loot"]!.drawTopDiscard();
                    if(card)
                        game.cardHandler.addCardToHand(eventIssuer, card);
                    else break;
                    numberOfCards[0]! -= 1;
                }
                offEffect?.();
                offEffect = null;
                return true;
            });
        });
        return true;
    };
}

export function doubleRewardsTillEndOfTurnEffect(game: Game): SyncEffectFunction {
    return (data: EffectData) => {
        let offEffect: (() => void) | null = null;
        let offEndTurn: (() => void) | null = null;

        // Each time a player gains a monster's rewards (killing it or "gains its rewards"), that player gains them again.
        offEffect = game.emitter.on("on:death:rewards", (eventData: OnDeathRewardsData) => {
            if(eventData.reason !== "kill" || !(eventData.entity instanceof Monster)) return;
            const monster = eventData.entity;
            const effect = async (effectData: EffectData): Promise<boolean> => {
                await game.entityHandler.entityRewards(monster, eventData.eventIssuer, eventData.half, "double");
                return true;
            };
            addPassiveEffectToStack(game, effect, data, `Double rewards.`);
        }
        );
        
        // Till end of turn: a monster killed during the end phase gives its rewards twice too.
        offEndTurn = game.emitter.on("till:turn:end", () => {
            offEffect?.();
            offEffect = null;
            offEndTurn?.();
            offEndTurn = null;
        });
        return true;
    };
}

// REPLACEMENT EFFECT: Uses "if you would" and "instead" - does not use the stack.
// Card text: "If you would gain any amount of ¢, this levels up by that much instead."
export function gainCoinsLevelUpEffect(
    game: Game
): SyncEffectFunction {
    return (data: EffectData) => {
        let offEffect: (() => void) | null = null;

        const cleanup = (): void => {
            offEffect?.();
            offEffect = null;
        };

        offEffect = onGainReplacement(game, "on:coin:gained", (eventData: OnCoinWouldGainData) => {
            if (data.issuer !== eventData.eventIssuer) return;
            addReplacement(game, eventData, data, () => {
                const current = eventData.coinGained[0] ?? 0;
                if (current <= 0) return false;
                game.cardHandler.addToCounter(data.issuer, data.it, "normal", current);
                eventData.coinGained[0] = 0;
                return true;
            });
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            cleanup();
        });

        return true;
    };
}

// Roll dice on trigger
// REPLACEMENT EFFECT: Uses "prevent" - does not use the stack.
// Card text: "Each time you would take damage, roll- X: prevent Y of that damage."
export function preventDamageOnRollEffect(
    diceValues: number[],
    damagePrevented: number,
    game: Game,
    type: "taken" | "dealt" = "taken"
): SyncEffectFunction {
    return (data:EffectData) => {
        let offEffect: (() => void) | null = null;

        const cleanup = (): void => {
            offEffect?.();
            offEffect = null;
        };
        // Listen for the next damage event on this player
        offEffect = game.emitter.on("on:damage:would-take", (eventData: OnDamageWouldTakeData) => {
            const { eventIssuer, damageArray, target } = eventData;
            const issuer = data.issuer;
            if (!(issuer instanceof Player)) return;
            if (type === "taken" && issuer !== eventIssuer) return;
            if (type === "dealt" && issuer !== target) return;
            addReplacement(game, eventData, data, () => {
                if(damageArray[0]! <= 0) return false;
                const roll:DiceRoll = game.rollDice(issuer, data.it);
                const effects: EffectFunction[] = new Array<EffectFunction>(6).fill((data:EffectData): boolean => { return true; });
                for (const val of diceValues) {
                    effects[val - 1] = (data:EffectData): boolean => { 
                        damageArray[0] = Math.max(0, damageArray[0]! - damagePrevented);
                        return true; 
                    };
                }
                roll.attachEffect(effects, data.it, []);
                return true;
            });
        });

        // Store cleanup function on the card for when it's removed/destroyed
        data.it.cleaners.push(() => {
            cleanup();
        });
        return true;
    };  
}

// Starts with if: replacement effect.
export function goFirstInTurnOrderEffect(game: Game): SyncEffectFunction {
    return (data:EffectData) => {
        // Subscribed again after the game started (its abilities lost and regained, a change of control): spent.
        if (game.gameStartEventsSent) return true;
        let offEffect: (() => void) | null = game.emitter.on("on:game:start:before", () => {
            if (!(data.issuer instanceof Player)) return;
            game.turnHandler.setFirstPlayer(data.issuer);
            offEffect?.();
            offEffect = null;
        });
        data.it.cleaners.push(() => {
            offEffect?.();
            offEffect = null;
        });
        return true;
    };
}

export function startingItemEffect(game: Game, x: number): SyncEffectFunction {
    return (data: EffectData) => {
        // Subscribed again after the game started (its abilities lost and regained, a change of control): spent.
        if (game.gameStartEventsSent) return true;
        // Not async: the emitter doesn't await a listener; the choice is a game promise, awaited as the game starts.
        let offEffect: (() => void) | null = game.emitter.on("on:game:start", () => {
            game.addPromise(active.selectEternalAmongX(game, x)(data));
            offEffect?.();
            offEffect = null;
            return true;
        });
        data.it.cleaners.push(() => {
            offEffect?.();
            offEffect = null;
        });
        return true;
    };
}