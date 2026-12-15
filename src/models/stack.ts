import { toSerializedTranslation } from "@/utils/translation";
import { GameError } from "@/models/GameError";
import { BsoulCard, MonsterCard, RoomCard } from './cards';
import type { Entity } from "./entities/entity";
import { Player } from "./entities/player";
import type { Game } from './game';
import { DamageOnStack, DeathOnStack, DiceRoll, DiceWillRoll, EffectOnStack, ReplacementOnStack, StackElement } from './stackElement';
import type { TriggerEvent } from "./types/eventTypes";

export function isStackElement(obj: any): obj is StackElement {
    return obj instanceof StackElement;
}
export class Stack {
    _stack: StackElement[] = [];
    _nextId: number = 0;
    _nextBatchId: number = 0;
    _game: Game;
    
    constructor(game: Game) {
        this._game = game;
    }
    /** A new reordering group id; not based on wall-clock time: replays run faster than live play and must rebuild the same groups. */
    newGroupId(): string {
        return `batch-${this._nextBatchId++}`;
    }

    get game(): Game {
        return this._game;
    }
    /** Puts an element on the stack; replacement effects waiting for their order stay above it (see `ReplacementOnStack`). */
    push(item: StackElement) : void {
        item.stackId = this._nextId++;
        const waiting = item instanceof ReplacementOnStack ? -1 : this._stack.findIndex((e) => e instanceof ReplacementOnStack);
        if (waiting === -1)
            this._stack.push(item);
        else
            this._stack.splice(waiting, 0, item);
    }

    cancel() : void {
        this.removeAt(this._stack.length - 1);
    }

    clear() : void {
        for(let i = this._stack.length - 1; i >= 0; i--) {
            this.removeAt(i);
        }
        this._nextId = 0;
    }

    removeAt(index: number) : void {
        const element = this._stack[index];
        if(element !== undefined)
            element?.onCancel(this._game);
        this._stack.splice(index, 1);
    }
    cancelElement(element: StackElement) : void {
        for (let i = this._stack.length - 1; i >= 0; i--) {
            const el = this._stack[i];
            if (el === element) {
                this.removeAt(i);
                return;
            }
        }
    }

    get currentStackIds(): number[] {
        return this.elements.map(e => e.stackId);
    }

    /** Moves one stack element before another within the same reordering group. 
    */
    insertStackElementBefore(elementToMove: StackElement, targetElement: StackElement): void {
        if (elementToMove === targetElement) {
            return;
        }

        const fromIndex = this._stack.indexOf(elementToMove);
        const toIndex = this._stack.indexOf(targetElement);

        if (fromIndex === -1 || toIndex === -1) {
            throw new GameError("Both elements must be in the stack.",
                toSerializedTranslation("error.bothElementsMustBeInStack")
            );
        }

        const sourceGroup = elementToMove.reordering?.groupId;
        const targetGroup = targetElement.reordering?.groupId;
        if (!sourceGroup || !targetGroup) {
            throw new GameError("Both elements must belong to a reordering group.",
                toSerializedTranslation("error.bothElementsMustBelongToReorderingGroup")
            );
        }
        if (sourceGroup !== targetGroup) {
            throw new GameError("Cannot reorder elements from different groups.",
                toSerializedTranslation("error.bothElementsMustBelongToReorderingGroup")
            );
        }

        // Reorder the group among the stack positions it already occupies, so that elements
        // of other groups interleaved with it (e.g. triggers of a nested event) do not move.
        const group = this._stack.filter((el) => el.reordering?.groupId === sourceGroup);
        const positions = group.map((el) => this._stack.indexOf(el));
        const reordered = group.filter((el) => el !== elementToMove);
        reordered.splice(reordered.indexOf(targetElement), 0, elementToMove);
        positions.forEach((position, idx) => {
            this._stack[position] = reordered[idx]!;
        });
    }

    /** Moves one stack element before another within the same reordering group, or at the start of the group. 
     * @returns The event and the new order of listener IDs for the affected group, if applicable. It is used by the client to update the order of event listeners when a trigger group is reordered.
    */
      insertStackElement(player: Player, elementToMoveStackId: number, targetStackId: number | "start"): {event: TriggerEvent | null, orderedListenerIds: number[]} {
    
        const elementToMove = this.elements.find((el) => el.stackId === elementToMoveStackId);
        const targetElement = 
          targetStackId === "start"
            ? this.elements.filter((el) => el.reordering?.groupId === elementToMove?.reordering?.groupId).at(-1)
            : this.elements.find((el) => el.stackId === targetStackId);
    
        if (!elementToMove || !targetElement) {
          throw new GameError("Stack elements to reorder were not found.",
            toSerializedTranslation("error.stackElementsToReorderWereNotFound")
          );
        }
        const moveInfo = elementToMove.reordering;
        const targetInfo = targetElement.reordering;
        if (!moveInfo || !targetInfo) {
          throw new GameError("Both stack elements must be reorderable.",
            toSerializedTranslation("error.bothStackElementsMustBeReorderable")
          );
        }
        if (moveInfo.groupId !== targetInfo.groupId) {
          throw new GameError("Cannot reorder stack elements from different groups.",
            toSerializedTranslation("error.cannotReorderStackElementsFromDifferentGroups")
          );
        }
        if (!moveInfo.ownerId || moveInfo.ownerId !== player.id) {
          throw new GameError("You are not allowed to reorder this trigger group.",
            toSerializedTranslation("error.youAreNotAllowedToReorderThisTriggerGroup")
          );
        }
    
        // If the target is the start of the group, we first put the element to move second, and then swap with the first.
        this.insertStackElementBefore(elementToMove, targetElement);
        if(targetStackId === "start")
          this.insertStackElementBefore(targetElement, elementToMove);
        const event = moveInfo.event;
        if (!event) {
          return {event: null, orderedListenerIds: []};
        }
    
        const orderedListenerIds = this.elements
          .filter((el) => el.reordering?.groupId === moveInfo.groupId)
          .map((el) => el.reordering?.listenerId)
          .filter((id): id is number => typeof id === "number");

        return {event: event as TriggerEvent, orderedListenerIds};
      }

    cancelPreviousDeath(entity: Entity): boolean {
        for (let i = this._stack.length - 1; i >= 0; i--) {
            const element = this._stack[i];
            if (element?.json.type === "death" && (element as DeathOnStack).receiver === entity) {
                this._stack.splice(i, 1);
                return true;
            }
        }
        return false;
    }

    resolve(): StackElement | undefined {
        return this._stack.pop();
    }

    get elements(): StackElement[] {
        return this._stack;
    }

    isEmpty(): boolean {
        return this._stack.length === 0;
    }

   get size(): number {
        return this._stack.length;
    }

    displayStack(): void {
        console.log("Current Stack:");
        for (let i = this._stack.length - 1; i >= 0; i--) {
            const element = this._stack[i]!;
            console.log(`  [${i}]: ${element.constructor.name}`);
        }
    }

    peek(): StackElement | undefined {
        return this._stack[this._stack.length - 1];
    }

    clearEffectsFromEntity(entity: Entity): void {
        this._stack = this._stack.filter(element => {
            if (element instanceof EffectOnStack && element.data.it === entity.card) {
                return false; // Remove this element
            }
            return true; // Keep this element
        });
    }

    clearCombatEffects(): void {
        this._stack = this._stack.filter(element => {
            if ((element instanceof DamageOnStack && element._source instanceof DiceRoll) ||
                 ((element instanceof DiceRoll || element instanceof DiceWillRoll) && element.attackRoll)) {
                return false; // Remove this element
            }
            return true; // Keep this element
        });
    }

    /**
     * The controller of a triggered ability: the player controlling its card (item, character, soul, curse),
     * or the game for monsters, events, rooms and bonus souls.
     */
    controllerOf(effect: EffectOnStack): Player | "game" {
        const card = effect.data.it;
        const owner = this._game.getOwner(card)
            ?? (card instanceof MonsterCard ? this._game.players.find(p => p.curses.includes(card)) : undefined);
        if (owner)
            return owner;
        if (card instanceof MonsterCard || card instanceof RoomCard || card instanceof BsoulCard)
            return "game";
        return effect.data.issuer instanceof Player ? effect.data.issuer : "game";
    }

    /**
     * Orders the triggered abilities put on the stack by one event, then groups them by controller so they can reorder them.
     * Rulebook (Triggered Abilities): abilities controlled by the game are put on the stack first, in an order the active player
     * chooses, then those controlled by players, in turn order starting from the active player; each player orders their own.
     * Since the stack resolves last in first out, the game's abilities resolve last.
     * Other elements pushed by the event (dice rolls, damage) keep their position.
     * @param topElements the elements pushed by the listeners of that event (not by nested events), in the order they were pushed.
     */
    reorderStack(currentPlayer: Player, topElements: StackElement[]): void {
        const effects = topElements.filter((el): el is EffectOnStack => el instanceof EffectOnStack && this._stack.includes(el));
        if (effects.length === 0)
          return;
        const turnOrder = this._game.turnHandler.turnOrderFrom(currentPlayer);
        const controllers = new Map(effects.map((el) => [el, this.controllerOf(el)] as const));
        const rank = (el: EffectOnStack): number => {
          const controller = controllers.get(el)!;
          if (controller === "game")
            return 0;
          const idx = turnOrder.indexOf(controller);
          return idx === -1 ? turnOrder.length + 1 : idx + 1;
        };
        // Sort within the stack positions the effects already occupy; ties keep the order they were pushed in.
        const positions = effects.map((el) => this._stack.indexOf(el)).sort((a, b) => a - b);
        const sorted = effects
          .map((el, idx) => ({ el, idx, rank: rank(el) }))
          .sort((a, b) => a.rank - b.rank || a.idx - b.idx)
          .map(({ el }) => el);
        positions.forEach((position, idx) => {
          this._stack[position] = sorted[idx]!;
        });

        // Group by controller
        const groups: {[controllerId: string]: StackElement[]} = {};
        sorted.forEach((el) => {
          const controller = controllers.get(el)!;
          const controllerId = controller === "game" ? "game" : controller.id;
          if (!groups[controllerId]) {
            groups[controllerId] = [];
          }
          groups[controllerId].push(el);
        });
    
        const batchMarker = this.newGroupId();
        Object.entries(groups).forEach(([issuerId, elements]) => {
          if (elements.length <= 1) {
            elements.forEach((el) => {
              el.reordering = null;
            });
            return;
          }
          // Game effects can be reordered by the current player.
          const ownerId = issuerId === "game" ? currentPlayer.id : issuerId;
          const groupId = `${batchMarker}:${issuerId}`;
          elements.forEach((el) => {
            el.reordering = {
              ...(el.reordering ?? { groupId }),
              groupId,
              ownerId,
            };
          });
        });
      }
}

export { StackElement } from "./stackElement";
