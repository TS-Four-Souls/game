import { shuffle } from "@/utils/auxiliary";
import { type DeckName, type SelectionItem, type TargetSelectorResponse, type SerializedTranslation, type Capability, serializedTranslationSchema, type SerializedChooseOne, type CardEffect, selectionItemSchema, END_OF_CHOICE, closedChoices } from "../shared/api";
import { Card, ItemCard, LootCard, type TargetsSelector } from "./cards";
import { Entity } from "./entities/entity";
import { type Game } from "./game";
import { GameError } from "@/models/GameError";
import { Player } from "./entities/player";
import { isStackElement } from "./stack";
import { isCardEffectOptions, isChooseOneOptions, type ChooseOneOptions } from "./targetSelector";
import { toSerializedTranslation } from "@/utils/translation";
import { EffectTextNumber } from "./effectTextNumber";
import { END_OF_TARGETS } from "./types/cardTypes";
import type { AbilityId } from "./effects/effects";
import { apiBox } from "@/utils/apiBox";

/**
 * Target Builder - Standalone utility for progressive target selection
 * 
 * 
 * For choose-one selectors:
 * 1. First choice is the option description (e.g., "destroy an item you control.")
 * 2. Subsequent choices are the actual targets for that option
 * 
 * Usage:
 * ```typescript
 * // Step 1: Get first selector
 * const item = player.inPlay[0];
 * const step1 = TargetBuilder.getNextSelector(game, player, item, []);
 * // If it's choose-one with options: ["option A", "option B"]
 * // Step 2: User picks "option A", get targets for that option
 * const step2 = TargetBuilder.getNextSelector(game, player, item, ["option A"]);
 * // Now returns the admissible targets for option A
 * // Step 3: User picks a target "b2-blank_card"
 * const step3 = TargetBuilder.getNextSelector(game, player, item, ["option A", "b2-blank_card"]);
 * // Continue until complete
 * ```
 */

function isTrinketBeingPlayed(item: Card): boolean{
    return item instanceof LootCard && item.trinket && item.getActiveEffect() === undefined
}
export class TargetBuilder {
    private static shouldAutofillSelector(selector: TargetsSelector, possibleTargets: any[]): boolean {
        return selector.min === possibleTargets.length && selector.max === possibleTargets.length;
    }

    private static completeResponse(): TargetSelectorResponse {
        return {
            description: toSerializedTranslation("common.empty"),
            min: 0,
            max: 0,
            options: [],
            complete: true,
            isChooseOne: false
        };
    }

    private static normalizeSelectorForPrompt(
        rootSelectors: TargetsSelector[],
        selectorIndex: number,
        selector: TargetsSelector | undefined,
        player: Player,
        item: ItemCard
    ): { selector: TargetsSelector | undefined; selectorIndex: number } {
        while (selector) {
            const possibleTargets = selector.selector(player, item);
            if (!TargetBuilder.shouldAutofillSelector(selector, possibleTargets)) {
                break;
            }
            const isChooseOne = possibleTargets.length > 0 && isChooseOneOptions(possibleTargets[0]);
            if (isChooseOne) {
                const chosenOption = (possibleTargets as ChooseOneOptions[])[0]!;

                // Fully deterministic choose-one (option and target both implied): advance.
                if (chosenOption.admissibleTargets.length <= 1) {
                    selectorIndex++;
                    selector = rootSelectors[selectorIndex];
                    continue;
                }

                // Deterministic choose-one option, but target still needs user input.
                selector = {
                    description: toSerializedTranslation("common.content", { content: chosenOption.description }),
                    selector: (): any[] => chosenOption.admissibleTargets,
                    min: selector.min,
                    max: selector.max,
                };
                break;
            }

            // Regular deterministic selector.
            selectorIndex++;
            selector = rootSelectors[selectorIndex];
        }

        return { selector, selectorIndex };
    }

    private static advanceFullyDeterministicSelectorsForBuild(
        rootSelectors: TargetsSelector[],
        selectorIndex: number,
        selector: TargetsSelector | undefined,
        player: Player,
        item: ItemCard,
        result: any[]
    ): { selector: TargetsSelector | undefined; selectorIndex: number } {
        while (selector) {
            const possibleTargets = selector.selector(player, item);
            if (!TargetBuilder.shouldAutofillSelector(selector, possibleTargets)) {
                break;
            }

            const isChooseOne = possibleTargets.length > 0 && isChooseOneOptions(possibleTargets[0]);
            if (isChooseOne)
                throw GameError.behavior("SHOULD NEVER BE THERE: Cannot auto-advance through deterministic choose-one selectors during build - user choice is required to determine the path.");
 
            result.push(...possibleTargets);
            selectorIndex++;
            selector = rootSelectors[selectorIndex];
        }

        return { selector, selectorIndex };
    }

    /**
     * The choices in the order of the ability's selectors. A box clicked on the card is the option of its "choose one",
     * sent first (executeActivateWithIdRequest), but a cost's targets come before it in the ability ("[Paid Effect] Give
     * another non-eternal item you control to another player:\nChoose one-…"): the option waits for its selector, after
     * the choices that reach it. Until the cost's targets are all chosen, the option is left out (the next selector is the
     * cost's); every request sends it again first. The targets built stay in the ability's order: the cost reads its own
     * first (data.next), then "choose one" its option.
     */
    private static optionInItsPlace(game: Game, player: Player, item: ItemCard, choices: SelectionItem[], effectId: AbilityId, throwIfNotCharged: boolean): SelectionItem[] {
        if (choices[0]?.type !== "chooseOne") return choices;
        const [option, ...rest] = choices as [SelectionItem, ...SelectionItem[]];
        for (let reached = 0; reached <= rest.length; reached++) {
            let next: ReturnType<typeof TargetBuilder.getNextSelectorRaw>;
            try {
                next = TargetBuilder.getNextSelectorRaw(game, player, item, rest.slice(0, reached), effectId, throwIfNotCharged, true, false);
            } catch (error) {
                if (error instanceof GameError) return choices; // the choices lead nowhere: refused as sent
                throw error;
            }
            if (next.complete) return choices;
            if (next.isChooseOne) return reached === 0 ? choices : [...rest.slice(0, reached), option, ...rest.slice(reached)];
        }
        return rest;
    }

    /**
     * Walk through selectors following the user's choices, handling choose-one nesting.
     * Returns the current selector to display based on the partial choices made so far non serialized.
     * 
     * 
     * @param game The game instance
     * @param player The player building the targets
     * @param item The item card whose effect is being activated
     * @param partialChoices Flat array of all string identifiers chosen so far
     * @param effectId Which effect to activate ("tap" or paid effect index)
     * @param throwIfNotCharged Whether to throw an error if the item is not charged (default: true)
     * @returns Information about the next selector to fill, or completion status non serialized
     */
    static getNextSelectorRaw(
        game: Game,
        player: Player,
        item: ItemCard,
        partialChoices: SelectionItem[] = [],
        effectId: AbilityId = "tap",
        throwIfNotCharged: boolean = true,
        bypassAsserPendingSelection: boolean = false,
        placeOption: boolean = true
    ): {
                description: SerializedTranslation,
                min: number,
                max: number,
                options: any[],
                complete: boolean,
                isChooseOne: boolean,
            } {

        if(!bypassAsserPendingSelection)
            game.assert.noPendingSelection();
        if(!item)
            throw new GameError(`Item not found.`, toSerializedTranslation("error.itemNotFound"));
        if(isTrinketBeingPlayed(item))
            return this.completeResponse();
        if (placeOption) partialChoices = TargetBuilder.optionInItsPlace(game, player, item, partialChoices, effectId, throwIfNotCharged);
        if(throwIfNotCharged && effectId === "tap" && !item.charged)
            throw new GameError(`Item ${item.name} is not charged.`, toSerializedTranslation("capability.notCharged"));
        // console.log("TargetBuilder.getNextSelector for item:", item.name, "effectId:", effectId, "partialChoices:", partialChoices, item.activeEffectList);

        const rootSelectors = [... item.getEffectTarget(effectId)];

        let selectorIndex = 0;
        let selector: TargetsSelector | undefined = rootSelectors[selectorIndex];
        if (!selector) {
            return TargetBuilder.completeResponse();
        }
        // Walk through choices using for loop
        let choicesProcessed = 0;
        for (let i = 0; i < partialChoices.length; i++) {
            const normalized = TargetBuilder.normalizeSelectorForPrompt(rootSelectors, selectorIndex, selector, player, item);
            if (normalized.selectorIndex !== selectorIndex) {
                choicesProcessed = 0;
            }
            selectorIndex = normalized.selectorIndex;
            selector = normalized.selector;

            if (!selector) {
                return TargetBuilder.completeResponse();
            }

            const possibleTargets: any[] = selector.selector(player, item);
            const choice = partialChoices[i]!;

            // Check if this is a choose-one selector
            if (possibleTargets.length > 0 && isChooseOneOptions(possibleTargets[0])) {
                // Choose-one: find the chosen option
                const chosenBox = choice.type === "chooseOne" ? (choice.payload as SerializedChooseOne).visualEffectBox : undefined;
                const chosenOption = (possibleTargets as ChooseOneOptions[]).find(
                    opt => opt.visualEffectBox.startIndex === chosenBox?.startIndex && opt.visualEffectBox.endIndex === chosenBox.endIndex
                );

                if (!chosenOption) {
                    throw new GameError(`Invalid choose-one option: ${JSON.stringify(choice.payload, null, 2)}`, toSerializedTranslation("error.invalidChooseOneOption"));
                }
                rootSelectors.splice(selectorIndex + 1, 0, ...chosenOption.admissibleTargets);
                selectorIndex++;
                selector = rootSelectors[selectorIndex];
                if (!selector) {
                    return TargetBuilder.completeResponse();
                }
            } else if (TargetBuilder.endsChoice(choice, possibleTargets)) {
                // Fewer than its maximum chosen: this selector is done.
                if (choicesProcessed < selector.min)
                    throw new GameError(`Too few targets for item ${item.name}, selector: ${selector.description}`, toSerializedTranslation("error.invalidTargetChoice", {card: item.nameKey}));
                selectorIndex++;
                selector = rootSelectors[selectorIndex];
                choicesProcessed = 0;
                if (!selector) {
                    return TargetBuilder.completeResponse();
                }
            } else {
                // Regular selector - validate choice by matching against possibleTargets
                const resolved = TargetBuilder.resolveIdentifier(choice, possibleTargets);
                if (resolved === undefined) {
                    throw new GameError(`Invalid target choice: ${choice} for item ${item.name}, selector: ${selector.description}`, toSerializedTranslation("error.invalidTargetChoice", {card: item.nameKey}));
                }

                choicesProcessed++;

                // Check if we've filled this selector's count
                if (choicesProcessed >= selector.max) {
                    // Move to next selector
                    selectorIndex++;
                    selector = rootSelectors[selectorIndex];
                    choicesProcessed = 0;
                    
                    if (!selector) {
                        return TargetBuilder.completeResponse();
                    }
                }
            }
        }

        if (!selector) {
            return TargetBuilder.completeResponse();
        }

        const normalized = TargetBuilder.normalizeSelectorForPrompt(rootSelectors, selectorIndex, selector, player, item);
        selectorIndex = normalized.selectorIndex;
        selector = normalized.selector;

        if (!selector) {
            return TargetBuilder.completeResponse();
        }

        // Get the next selector to display
        let possibleTargets = selector.selector(player, item);
        
        // Check if this is a choose-one selector
        const isChooseOne = possibleTargets.length > 0 && isChooseOneOptions(possibleTargets[0]);

        if (isChooseOne) {
            // Filter possibleTargets to only include choose-one options with valid targets.
            possibleTargets = (possibleTargets as ChooseOneOptions[]).filter(option => {
                const nextSelector = this.getNextSelectorRaw(game, player, item, [...partialChoices, {type: "chooseOne", payload: {description: option.description, card: option.card.jsonAPI, visualEffectBox: option.visualEffectBox}}], effectId, throwIfNotCharged, true, false);
                return nextSelector.complete
                || (option.admissibleTargets && option.admissibleTargets.length > 0);
            });
            // Return choose-one option descriptions
            return {
                description: selector.description,
                min: 1,
                max: 1,
                options: possibleTargets,
                complete: false,
                isChooseOne: true
            };
        } else {
            // Return regular targets as string identifiers
            return {
                description: selector.description,
                min: selector.min,
                max: selector.max,
                options: possibleTargets,
                complete: false,
                isChooseOne: false
            };
        }
    }

    /**
     * Walk through selectors following the user's choices, handling choose-one nesting.
     * Returns the current selector to display based on the partial choices made so far.
     * 
     * @param game The game instance
     * @param player The player building the targets
     * @param item The item card whose effect is being activated
     * @param partialChoices Flat array of all string identifiers chosen so far
     * @param effectId Which effect to activate ("tap" or paid effect index)
     * @param throwIfNotCharged Whether to throw an error if the item is not charged (default: true)
     * @returns Information about the next selector to fill, or completion status, serialized
     */
    static getNextSelector(
        game: Game,
        player: Player,
        item: ItemCard,
        partialChoices: SelectionItem[] = [],
        effectId: AbilityId = "tap",
        throwIfNotCharged: boolean = true,
        bypassAsserPendingSelection: boolean = false
    ): TargetSelectorResponse {
        const selectorRaw = TargetBuilder.getNextSelectorRaw(game, player, item, partialChoices, effectId, throwIfNotCharged, bypassAsserPendingSelection);
        return {
            description: selectorRaw.description,
            min: selectorRaw.min,
            max: selectorRaw.max,
            options: TargetBuilder.convertToSelectionItems(selectorRaw.options),
            complete: selectorRaw.complete,
            isChooseOne: selectorRaw.isChooseOne
        };
    }
    /**
     * Return an item from a player's inPlay or hand by its index.
     * 
     * @param game The game instance
     * @param player The player owning the item
     * @param itemId The index of the item in the specified set
     * @param type "inPlay" to get from inPlay, "hand" to get from hand (default: "inPlay")
     * @returns The ItemCard found
     */
    static getCard(game: Game,
    player: Player,
    itemId: number,
    type : "inPlay" | "room" | "character" | "hand" | "topLootCard" ): ItemCard {
        if(type === "topLootCard" && game.decks["loot"] === undefined)
            throw new GameError(`Item not found in player's ${type}.`, toSerializedTranslation("error.itemNotFoundInPlayerInventory", { type: type }));
        if(type === "room" && game.rooms === undefined)
            throw new GameError(`Item not found in player's ${type}.`, toSerializedTranslation("error.itemNotFoundInPlayerInventory", { type: type }));
        const set = type === "inPlay" ? player.inPlay : type === "room" ? game.rooms!.activeRooms : player.hand.playableCards;
        const card = type === "character" ? player.character : type === "topLootCard" ? game.decks["loot"]?.cards[0] : set[itemId];
        if(!card || !(card instanceof ItemCard))
            throw new GameError(`Item not found in player's ${type}.`, toSerializedTranslation("error.itemNotFoundInPlayerInventory", { type: type }));
        if(type === "topLootCard")
            game.cardHandler.ensureEffectsAttached(card);
        return card;
    }

    /** END_OF_CHOICE sent for a selector that doesn't offer null itself. */
    private static endsChoice(choice: SelectionItem, possibleTargets: any[]): boolean {
        return choice.type === "null" && !possibleTargets.includes(null);
    }

    static convertToSelectionItems(options: any[]): SelectionItem[] {
         return options.map(option => {
            if (option === END_OF_TARGETS)
                return END_OF_CHOICE;
            if (option instanceof EffectTextNumber) {
                return {
                    type: "effectTextNumber",
                    payload: option.jsonAPI,
                };
            }

            if (typeof option === 'object' && option !== null && isChooseOneOptions(option)) {
                return {type: "chooseOne", payload: {description: option.description, card: option.card.jsonAPI, visualEffectBox: apiBox(option.visualEffectBox)!}};
            }
            if (typeof option === 'object' && option !== null && isCardEffectOptions(option)) {
                return {type: "cardEffect", payload: {card: option.card.jsonAPI, visualEffectBox: apiBox(option.visualEffectBox)!, index: option.index}};
            }
            if (typeof option === 'object' && option !== null && 'slug' in option && option instanceof Card) {
                return { payload: option.jsonAPI, type: "card" };
            }
            if (typeof option === 'object' && option !== null && 'id' in option && option instanceof Entity) {
                const entity = option;
                // An animated item or room (e.g. Gus) is chosen as a monster is: no "animated" selection in the API (its
                // payload says what it is; resolveIdentifier finds any entity by its global id).
                const json = entity.json;
                return {type: json.type === "animated" ? "monster" : json.type, payload: json};
            }

            if (isStackElement(option)) {
                return { type: "stackElement", payload: option.json };
            }

            if (typeof option === 'number')
                return {type: "number", payload: option};
            if (typeof option === 'string')
            {
                // console.warn("WARNING, string option: ", option);
                return {type: "string", payload: option};
            }
            if (typeof option === 'boolean')
                return {type: "boolean", payload: option};
            if (option === null) {
                return {type: "null", payload: null};
            }
            
            if (typeof option === 'object' && option !== null && '_type' in option && '_order' in option && '_discard' in option) {
                // Deck object
                return { type: "deck", payload: option._type as DeckName };
            }
            
            // { player: Player; hand: Hand }
            const player = option.player;
            if( typeof option === 'object' && 'player' in option && player instanceof Player && 'hand' in option)
                return {type: "couplePlayerHand", payload: {player: player.json , hand: option.hand.cards.map((c: Card) => c.jsonAPI)}};
            
            const serializedTranslationParsed = serializedTranslationSchema.safeParse(option);
            if(serializedTranslationParsed.success) {
                return {type: "serializedTranslation", payload: serializedTranslationParsed.data};
            }
            const wasAlreadySelectionItem = selectionItemSchema.safeParse(option).data;
            if(wasAlreadySelectionItem !== undefined)
                return wasAlreadySelectionItem;
            if (Array.isArray(option) || typeof option === 'object') {
                try {
                    return {type: "array", payload: TargetBuilder.convertToSelectionItems(option)};
                } catch {
                    return {type: "unknown", payload: null};
                }
            }
            
            return {type: "unknown", payload: null};
            // throw GameError.behavior("Not implemented yet");
        });
    }

    /**
     * Resolve a string identifier back to the actual target by matching against possibleTargets.
     * This validates the choice matches one of the selector's options.
     * 
     * Since identifiers no longer have type prefixes, we determine the type from possibleTargets.
     * 
     * @param identifier The string identifier (e.g., "b2-blank_card", "1", "5")
     * @param possibleTargets The array of possible targets from the selector
     * @returns The matched target object, or undefined if not found
     */
    static resolveIdentifier(identifier: SelectionItem, possibleTargets: readonly any[]): any {
        if (possibleTargets.length === 0) 
            throw new GameError("No possible targets available.", toSerializedTranslation("error.noPossibleTargets"));
        switch(identifier.type) {
            case "card":
                return possibleTargets.find(t =>
                    t instanceof Card && t.jsonAPI.slug === identifier.payload.slug &&
                    (identifier.payload.globalId === undefined || t.globalId === identifier.payload.globalId)
                );
            case "player":
            case "animated":
            case "monster":
                return possibleTargets.find(t =>
                    t && t instanceof Entity && t.json &&
                    t.json.globalId === identifier.payload.globalId
                );
            case "deck":
                return possibleTargets.find(t => t && t._type === identifier.payload);
            case "chooseOne":
                return (possibleTargets as SerializedChooseOne[]).find(t => t && t.description === identifier.payload.description)
            case "cardEffect":
                return (possibleTargets as CardEffect[]).find(t => t && t.index === identifier.payload.index && t.visualEffectBox?.startIndex === identifier.payload.visualEffectBox.startIndex && t.visualEffectBox?.endIndex === identifier.payload.visualEffectBox.endIndex);
            case "number":
            case "string":
            case "boolean":
                return possibleTargets.find(t => t === identifier.payload);
            case "effectTextNumber":
                return possibleTargets.find(
                    (target) =>
                        target instanceof EffectTextNumber &&
                        target.matches(identifier.payload),
                );
            case "serializedTranslation":
                return possibleTargets.find(t => t && t.key === identifier.payload.key);
            case "null":
                return possibleTargets.find(t => t === null);
            case "couplePlayerHand":
                return possibleTargets.find(t => 
                    t && typeof t === 'object' && t.player && t.hand?.cards &&
                    t.player.slug === identifier.payload.player.slug &&
                    t.player.globalId === identifier.payload.player.globalId &&
                    JSON.stringify(t.hand.cards.map((c: Card) => ({ slug: c.slug, globalId: c.globalId }))) === JSON.stringify(identifier.payload.hand)
                );
            case "stackElement":
                return possibleTargets.find(t => isStackElement(t) && t.stackId === identifier.payload.id);
            case "array":
                try {
                    const parsed = identifier.payload.map((item: SelectionItem) => {
                        return TargetBuilder.resolveIdentifier(item, possibleTargets);
                    });
                    return possibleTargets.find(t => JSON.stringify(t) === JSON.stringify(parsed));
                } catch {
                    return undefined;
                }
            case "character":
                return identifier;
            default:
                return undefined;
        }
    }

    /**
     * Build complete targets from flat array of string identifiers.
     * Returns a flat array of resolved targets matching the flat choice structure.
     * 
     * @param game The game instance
     * @param player The player building targets
     * @param item The item card whose effect is being activated
     * @param partialChoices Flat array of all string identifiers
     * @param effectId Which effect to activate
     * @returns Flat array of resolved targets [target0, target1, target2, ...]
     */
    static buildTargets(
        game: Game,
        player: Player,
        item: ItemCard,
        partialChoices: SelectionItem[],
        effectId: AbilityId = "tap"
    ): any[] {
        const validTargets = TargetBuilder.validTargetExists(game, player, item, effectId);
        if(validTargets !== true)
            throw new GameError(`Cannot build targets: ${validTargets}`, toSerializedTranslation("error.noPossibleTargets"));

        game.assert.noPendingSelection();
        if(!item)
            throw new GameError(`Item not found.`, toSerializedTranslation("error.itemNotFound"));
        if(isTrinketBeingPlayed(item))
            return [];
        partialChoices = TargetBuilder.optionInItsPlace(game, player, item, partialChoices, effectId, false);
        const rootSelectors = [...item.getEffectTarget(effectId)];
        const result: any[] = [];

        let selectorIndex = 0;
        let choiceIndex = 0;
        let selector: TargetsSelector | undefined = rootSelectors[selectorIndex];

        while (selector) {
            const advanced = TargetBuilder.advanceFullyDeterministicSelectorsForBuild(
                rootSelectors,
                selectorIndex,
                selector,
                player,
                item,
                result
            );
            selectorIndex = advanced.selectorIndex;
            selector = advanced.selector;
            if (!selector) break;
            const possibleTargets = selector.selector(player, item);

            // Check if this is a choose-one selector
            if (possibleTargets.length > 0 && isChooseOneOptions(possibleTargets[0])) {
                if (choiceIndex >= partialChoices.length) {
                    break;
                }

                const choice = partialChoices[choiceIndex]!;
                choiceIndex++; // Move past the option choice
                const chosenOption = (possibleTargets as ChooseOneOptions[]).find(
                    opt => opt.description === (choice.payload as SerializedChooseOne).description
                );

                if (!chosenOption) {
                    throw new GameError(`Invalid choose-one option: ${choice}`, toSerializedTranslation("error.invalidChooseOneOption"));
                }
                result.push(chosenOption.description);
                rootSelectors.splice(selectorIndex+1, 0, ...chosenOption.admissibleTargets);
            } else {
                if (choiceIndex >= partialChoices.length) {
                    break;
                }

                // Regular selector - collect count targets
                for (let i = 0; i < selector.max && choiceIndex < partialChoices.length; i++) {
                    const targetId = partialChoices[choiceIndex]!;
                    if (TargetBuilder.endsChoice(targetId, possibleTargets)) {
                        // Fewer than its maximum: what follows reads its own targets, not more of these.
                        choiceIndex++;
                        if (i < selector.min)
                            throw new GameError(`Too few targets for item ${item.name}, selector: ${selector.description}`, toSerializedTranslation("error.invalidTargetChoice", { card: item.nameKey }));
                        if (selectorIndex + 1 < rootSelectors.length)
                            result.push(END_OF_TARGETS);
                        break;
                    }
                    const resolved = TargetBuilder.resolveIdentifier(targetId, possibleTargets);
                    if (resolved !== undefined) {
                        result.push(resolved);
                    }else{
                        throw new GameError(`Invalid target choice: ${targetId} for item ${item.name}, selector: ${selector.description}`, toSerializedTranslation("error.invalidTargetChoice", { card: item.nameKey }));
                    }
                    choiceIndex++;
                }
            }

            selectorIndex++;
            selector = rootSelectors[selectorIndex];
        }
        if (!item.targetStillValid(player, effectId, result)) {
            throw new GameError(`One or more targets are no longer valid. ${TargetBuilder.convertToSelectionItems(result).map(o => JSON.stringify(o)).join(", ")}`, toSerializedTranslation("error.invalidTargets"));
        }
        return result;
    }

    static async buildTargetsOnResolve(
        game: Game,
        player: Player,
        item: ItemCard,
        effectId: AbilityId,
        partialTargets: any[] | undefined = undefined,
    ): Promise<any[]> {
        if(!item)
            throw new GameError(`Item not found or has no active effect.`, toSerializedTranslation("error.itemNotFoundOrNoActiveEffect"));
        if(isTrinketBeingPlayed(item))
            return [];
        if(effectId === "tap" || effectId === "tapWithoutCost"){
            const activeEffect = item.getActiveEffect();
            if (!activeEffect)
                throw new GameError(`Item ${item.name} has no active effect to copy.`, toSerializedTranslation("error.noActiveEffectToCopy", { card: item.nameKey }));
        }else if (!item.activeEffectList.map(e => e.index).includes(effectId as number)) {
            throw GameError.behavior(`Paid effect with index ${effectId} not found on item ${item.name}, available: ${item.activeEffectList.map(e => e.index).join(", ")}.`);
        }
        if(player === undefined)
            throw new GameError(`Effect issuer is not a player.`, toSerializedTranslation("error.effectIssuerNotPlayer"));

        // The next target is expected to be an array of targets for the copied effect
        const targets: any[] = partialTargets === undefined ? [] : partialTargets;
        let options = TargetBuilder.getNextSelectorRaw(game, player, item, targets, effectId, false);
        while(!options.complete)
            {
            if(options.isChooseOne)
            {
                const feasibleChoices = []
                for(const option of options.options)
                {
                    try {
                        // The targets chosen so far as selection items too (a cost's player, chosen before the option).
                        const tmp = TargetBuilder.getNextSelectorRaw(game, player, item, TargetBuilder.convertToSelectionItems([...targets, option]), effectId, false);
                        if(tmp.complete || tmp.options.length > tmp.min)
                        {
                            feasibleChoices.push(option);
                        }
                    } catch (e) {}
                }
                options.options = feasibleChoices;
                if(options.options.length === 0)
                {
                    throw new GameError(`No valid targets available for the copied card.`, toSerializedTranslation("error.noValidTargetsForCopiedCard"));
                }
            }
            const selection = await game.select(
                player,
                options.min,
                options.max,
                options.options,
                toSerializedTranslation("pending.copyCardTargets"),
                {card: item.jsonAPI, },
            );
            const normalizedSelection = selection.selected.map((choice) =>choice);
            targets.push(...normalizedSelection);
            // Fewer than the maximum (or none) closes the selector, or it would be asked again.
            if(!options.isChooseOne && normalizedSelection.length < options.max)
                targets.push(END_OF_TARGETS);
            options = TargetBuilder.getNextSelectorRaw(game, player, item, TargetBuilder.convertToSelectionItems(targets), effectId, false);
            if(!options.complete && options.options.length === 0)
            {
                throw new GameError(`No valid targets available for the copied card ${item.name}.`, toSerializedTranslation("error.noValidTargetsForCopiedCardWithName", { card: item.nameKey }));
            }
        }
        return TargetBuilder.buildTargets(game, player, item, TargetBuilder.convertToSelectionItems(targets), effectId);
    }

    /* verifyPaiementCanBeMade checks if the player can pay the cost described by string s. 
    * It specifically handle non-decision based cost (money, health, counters).
    * It returns true if the payment can be made, or a string error message if it cannot.
    */
    static verifyPaiementCanBeMade(game: Game, player: Player, card: ItemCard, s: string): Capability {
        const cost = parseCost(s);
        if (cost.coins !== null && !game.canLoseCoins(player, cost.coins, false, "paiement"))
            return toSerializedTranslation("capability.notEnoughCoin");
        if (cost.health !== null && player.currentHealthPoints < cost.health)
            return toSerializedTranslation("capability.notEnoughHealth");
        if (cost.counters !== null && (card.counters.value("normal") === 0 || card.counters.value("normal") < cost.counters))
            return toSerializedTranslation("capability.notEnoughCounter");
        // A loot card being played has left the hand when its cost is paid: the other cards pay it.
        if (cost.loots !== null && player.hand.cards.filter(c => c !== card).length < cost.loots)
            return toSerializedTranslation("capability.notEnoughLoot");
        if (cost.destroyThis) {
            // "This" in an ability a card has from another card (Golden Trinket having Pageant Boy's) is the card that
            // has it: that card is destroyed, and it must still be in play (it may have left play in response).
            let holder: Card = card;
            for (let i = 0; i < 10 && holder.tags.grantedTo instanceof Card; i++) holder = holder.tags.grantedTo;
            if (holder.eternal)
                return toSerializedTranslation("capability.cannotDestroyEternal");
            if (holder !== card && !game.cardHandler.isInPlay(holder))
                return toSerializedTranslation("capability.cannotActivate");
            // A loot card being played isn't in play: it can't be destroyed to pay its cost.
            if (holder instanceof LootCard && !game.cardHandler.isInPlay(holder))
                return toSerializedTranslation("capability.cannotActivate");
        }
        if (cost.giveItem && player.inPlay.filter(i => i !== card && !i.eternal).length === 0)
            return toSerializedTranslation("capability.noItemToGive");
        
        return true;
    }

    /**
     * Whether the player can use that ability of the item now: its cost can be paid and its targets can be chosen.
     * Always answers, whatever the ability (a custom card's included): the state sent to each player asks it for every
     * card they could use, and a throw here would stop that update and the action that caused it. When the targets
     * can't be walked through, the ability just can't be used now.
     */
    static validTargetExists(
        game: Game,
        player: Player,
        item: ItemCard,
        effectId: AbilityId = "tap",
        visualEffectId?: number
    ): Capability {
        const remembered = TargetBuilder.remembered?.game === game && item ? TargetBuilder.remembered.walks : undefined;
        const key = remembered && TargetBuilder.walkKey(player, item, effectId, visualEffectId);
        const known = remembered?.get(item)?.get(key!);
        if (known !== undefined) return known;
        let answer: Capability;
        try {
            answer = TargetBuilder.walkToValidTargets(game, player, item, effectId, visualEffectId);
        } catch (error) {
            if (!(error instanceof GameError))
                console.error(`Could not check the targets of ${item?.slug} (${String(effectId)}):`, error);
            answer = toSerializedTranslation("capability.noValidTargets");
        }
        if (remembered) {
            let ofItem = remembered.get(item);
            if (ofItem === undefined) remembered.set(item, (ofItem = new Map()));
            ofItem.set(key!, answer);
        }
        return answer;
    }

    /**
     * Runs f with each walk of validTargetExists remembered: f only reads the game (the states built for players, a bot
     * weighing an action), so a player's walk through an ability's targets answers the same each time. The state asks it
     * for an item in canActivate, then for each ability it lists; a bot in isFeasible, then in canActivate.
     */
    static withWalksRemembered<T>(game: Game, f: () => T): T {
        if (TargetBuilder.remembered?.game === game) return f();
        const outer = TargetBuilder.remembered;
        TargetBuilder.remembered = { game, walks: new Map() };
        try {
            return f();
        } finally {
            TargetBuilder.remembered = outer;
        }
    }
    private static remembered: { game: Game; walks: Map<ItemCard, Map<string, Capability>> } | undefined;

    /**
     * The walk asked: the player's, through that ability. A text box that is the ability's only one (not a "choose one"
     * option, chosen first) walks as the ability does without a box (walkToValidTargets): the same walk.
     */
    private static walkKey(player: Player, item: ItemCard, effectId: AbilityId, visualEffectId: number | undefined): string {
        try {
            if (visualEffectId !== undefined && effectId !== "tapWithoutCost" && item.isWholeAbilityBox(visualEffectId, effectId)) visualEffectId = undefined;
        } catch {
            // No such ability: the walk answers it, as asked.
        }
        return `${player.id}|${String(effectId)}|${visualEffectId ?? ""}`;
    }

    /** The most selectors validTargetExists walks through for one ability (each "choose one" option tried counts). */
    private static readonly MAX_WALK_STEPS = 500;

    /** getNextSelector during a walk, or null when the choices so far lead nowhere (a selector refuses them). */
    private static nextSelectorOrNull(game: Game, player: Player, item: ItemCard, targets: SelectionItem[], effectId: AbilityId): TargetSelectorResponse | null {
        try {
            return TargetBuilder.getNextSelector(game, player, item, targets, effectId, false, true);
        } catch (error) {
            if (error instanceof GameError) return null;
            throw error;
        }
    }

    private static walkToValidTargets(
        game: Game,
        player: Player,
        item: ItemCard,
        effectId: AbilityId,
        visualEffectId?: number
    ): Capability {
        if(!item)
            return toSerializedTranslation("error.itemNotFound");
        if(isTrinketBeingPlayed(item))
            return true;
        // The list has an entry per text box of each ability (a roll's or "choose one"'s lines): found by the ability's index.
        // A copy of the ability pays no cost (tapWithoutCost).
        if (effectId !== "tapWithoutCost") {
            const description = effectId === "tap" ? item.getActiveEffect()?.description : item.activeEffectList.find(e => e.index === effectId)?.description;
            const paiement = TargetBuilder.verifyPaiementCanBeMade(game, player, item, description || "");
            if(paiement !== true)
                return paiement;
        }
        // A box clicked on the card is a "choose one" option, chosen first: it stays chosen.
        let targets: SelectionItem[] = [];
        if (visualEffectId !== undefined) {
            const selectedEffect = item.getEffectIdAndChooseOneChoiceFromSeparatorId(visualEffectId);
            if (selectedEffect.effectId !== effectId)
                return toSerializedTranslation("capability.noValidTargets");
            targets = selectedEffect.choice?.map(payload => ({ type: "chooseOne", payload })) ?? [];
        }
        // Each other "choose one" met on the way: where its option is in the targets, its options, and the next one to
        // try. When the walk can't go on, the latest with an option left takes it and the walk goes on from there (an
        // option's targets may depend on what was chosen before).
        const frames: { at: number; options: SelectionItem[]; next: number }[] = [];
        const backtrack = (): TargetSelectorResponse | null | undefined => {
            for (let frame = frames.at(-1); frame !== undefined; frame = frames.at(-1)) {
                if (frame.next >= frame.options.length) { frames.pop(); continue; }
                targets = [...targets.slice(0, frame.at), frame.options[frame.next++]!];
                return TargetBuilder.nextSelectorOrNull(game, player, item, targets, effectId);
            }
            return undefined; // nothing left to try
        };
        let options = TargetBuilder.nextSelectorOrNull(game, player, item, targets, effectId);
        for (let steps = 0; options === null || !options.complete; steps++) {
            if (steps > TargetBuilder.MAX_WALK_STEPS)
                return toSerializedTranslation("capability.noValidTargets");
            if (options === null || options.options.length < options.min) {
                const next = backtrack();
                if (next === undefined)
                    return toSerializedTranslation("capability.noValidTargets");
                options = next;
                continue;
            }
            // Fewer than the maximum (or none) closes the selector: the walk goes on with the next one.
            const selection = options.isChooseOne ? options.options.slice(0, options.max) : closedChoices(options.options.slice(0, options.max), options.max);
            if(selection.length === 0)
                return true;
            if(options.isChooseOne)
                frames.push({ at: targets.length, options: options.options, next: 1 });
            targets = [...targets, ...selection];
            options = TargetBuilder.nextSelectorOrNull(game, player, item, targets, effectId);
        }
        return true;
    }

    /** @param allows the abilities (by index) that may be chosen: all of them by default (a bot's limit on uses). */
    static buildRandomValidTargets(
        game: Game,
        player: Player,
        item: ItemCard,
        where: "inPlay" | "hand",
        allows: (index: number | "tap") => boolean = () => true
    ): string | {index: number | "tap"; targets: any[]} {
        
        if(!item)
            return "Item not found.";
        const indices = [...item.activeEffectList]
        if(where === "hand" && indices.length === 0 && item instanceof LootCard && item.trinket)
        {
            return {index: "tap", targets: []};
        }
        shuffle(Math.random, indices);
        for(const id of indices)
        {
            const effectId = id.index;
            // Skipped after the shuffle: the same random draws whatever is allowed.
            if(!allows(effectId))
                continue;
            if(effectId !== "tap")
                {
                    const paiement = TargetBuilder.verifyPaiementCanBeMade(game, player, item, item.activeEffectList.find(e => e.index === effectId)?.description || "");
                    if(paiement !== true)
                    {
                        continue;
                    }
                }
            else if(!item.charged)
            {
                continue;
            }
            // The next target is expected to be an array of targets for the copied effect
            let targets: any[] = [];
            let options = TargetBuilder.nextSelectorOrNull(game, player, item, targets, effectId);
            const backtrackingFrames: { targetIndex: number; options: SelectionItem[]; nextOptionIndex: number }[] = [];
            const tryBacktrack = (): boolean => {
                while (backtrackingFrames.length > 0) {
                    const frame = backtrackingFrames[backtrackingFrames.length - 1]!;
                    if (frame.nextOptionIndex >= frame.options.length) {
                        backtrackingFrames.pop();
                        continue;
                    }

                    targets = targets.slice(0, frame.targetIndex);
                    targets.push(frame.options[frame.nextOptionIndex++]!);
                    options = TargetBuilder.nextSelectorOrNull(game, player, item, targets, effectId);
                    return true;
                }
                return false;
            };

            while (true) {
                // A selector that refuses the choices so far (an option's targets depending on another's): another branch.
                if (options === null) {
                    if (tryBacktrack()) continue;
                    break;
                }
                if (!options.complete) {
                    if (options.options.length < options.min) {
                        if (tryBacktrack()) continue;
                        break;
                    }

                    // Pick a number uniformly between min and the available maximum.
                    const upper = Math.min(options.max, options.options.length);
                    const range = upper - options.min + 1;
                    const nbToSelect = options.min + (range > 0 ? Math.floor(Math.random() * range) : 0);

                    let selection: SelectionItem[];
                    if (options.isChooseOne) {
                        // Keep one randomized ordering for this decision, so retries
                        // advance through the original order instead of reshuffling it.
                        const candidates = [...options.options];
                        shuffle(Math.random, candidates);
                        backtrackingFrames.push({
                            targetIndex: targets.length,
                            options: candidates,
                            nextOptionIndex: 1,
                        });
                        selection = candidates.slice(0, nbToSelect);
                    } else {
                        const shuffledOptions = [...options.options];
                        shuffle(Math.random, shuffledOptions);
                        selection = shuffledOptions.slice(0, nbToSelect);
                    }

                    // Fewer than the maximum (or none) closes the selector: the next choices are the next selector's.
                    if (!options.isChooseOne)
                        selection = closedChoices(selection, options.max);
                    if (selection.length > 0) {
                        targets.push(...selection);
                        options = TargetBuilder.nextSelectorOrNull(game, player, item, targets, effectId);
                        continue;
                    }
                }

                try {
                    // console.log(JSON.stringify(TargetBuilder.convertToSelectionItems(targets), null, 2));
                    // Convert serialized selection items into resolved targets expected by game/player APIs.
                    const resolved = TargetBuilder.buildTargets(game, player, item, targets, effectId);
                    return {index: effectId, targets: resolved};
                } catch {
                    // A selector can expose a target that fails final validation; try
                    // the next unvisited choose-one branch before abandoning this effect.
                    if (tryBacktrack()) continue;
                    break;
                }
            }
        }
        return "No valid targets found for any effect.";
    }
}

// Returns the numeric amount if matched, otherwise null
export function parseNumber(text: string, re: RegExp): number | null {
    const m = text.trim().match(re);
    return m ? Number(m[1]) : null;
}

/** What an ability's cost asks that can be checked before it is paid (TargetBuilder.verifyPaiementCanBeMade). */
export interface CostRequirements {
    coins: number | null;
    health: number | null;
    /** Counters removed from the card. */
    counters: number | null;
    /** Loot cards discarded. */
    loots: number | null;
    /** "Destroy this". */
    destroyThis: boolean;
    /** "Give another non-eternal item you control". */
    giveItem: boolean;
}

const COSTS = new Map<string, CostRequirements>();

/**
 * Reads the cost at the start of an ability's text, once per text: the state sent to each player checks the cost of every
 * ability they could use, at every update.
 */
export function parseCost(text: string): CostRequirements {
    const cached = COSTS.get(text);
    if (cached !== undefined) return cached;
    let s = text.trim().toLowerCase();
    // A ↷ ability whose first line is a cost ("[Tap Effect] Remove 1 counter from this:\n…") pays it as a $ ability does.
    if (s.startsWith("[tap effect]") && s.split("\n")[0]!.trim().endsWith(":"))
        s = "[paid effect]" + s.substring("[tap effect]".length);
    const cost: CostRequirements = {
        coins: parseNumber(s, /^\[paid effect\] pay\s+(\d+)\u00A2:?/u),
        health: parseNumber(s, /^\[paid effect\] pay\s+(\d+)\s*\[hp\]/u),
        counters: parseNumber(s, /^\[paid effect\] remove (\d+) counters? from this\.?/u)
            ?? parseNumber(s, /^\[(?:paid|tap) effect\] remove (\d+) or more counters from this:/u)
            ?? (/^\[paid effect\] remove a counter from this.?/.test(s) ? 1 : null),
        loots: parseNumber(s, /^\[paid effect\] discard (\d+) loot cards?\.?/u)
            ?? (/^\[paid effect\] discard a loot card\.?/.test(s) ? 1 : null),
        destroyThis: s.startsWith("[paid effect] destroy this"),
        giveItem: s.startsWith("[paid effect] give another non-eternal item you control"),
    };
    // Custom cards bring texts of their own: a server running for long sees many.
    if (COSTS.size >= 5000) COSTS.clear();
    COSTS.set(text, cost);
    return cost;
}
