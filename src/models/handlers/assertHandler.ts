import { toSerializedTranslation } from "@/utils/translation";
import type { Entity } from "../entities/entity";
import { Player } from "../entities/player";
import { Game } from "../game";
import { ReplacementOnStack } from "../stackElement";
import { GameError, refusal, type Refusal } from "@/models/GameError";
import { assertCardMatchesDeck, Card, type DeckType } from "@/models/cards";
import type { Capability, SerializedTranslation } from "@/shared/api";

export class AssertHandler {
    private _game: Game;
    private _lastTimedAction: number = 0;

    constructor(game: Game) {
        this._game = game;
        this.whyNot = new AssertionChecks(game);
    }

    /** Each assertion's check, answering why not (a "can I?" check chains them: ActionHandler). */
    readonly whyNot: AssertionChecks;

    get game(): Game {
        return this._game;
    }
  /**
   * 
   * @param time as returned by new Date().getTime().
   */
  set lastTimedAction(time: number) {
    this._lastTimedAction = time;
  }
  
  get lastTimedAction(): number {
    return this._lastTimedAction;
  }
  updateLastTimedAction(): void {
    this.lastTimedAction = new Date().getTime();
  }


  currentTurnIsPlayerTurn(player: Player, shouldThrow: boolean = true): Capability {
    const refused = this.whyNot.currentTurnIsPlayerTurn(player);
    if (refused && shouldThrow) throw GameError.refused(refused);
    return refused?.translation ?? true;
  }

  currentPlayerIsNotEngagedInCombat(shouldThrow: boolean = true): Capability {
    const refused = this.whyNot.currentPlayerIsNotEngagedInCombat();
    if (refused && shouldThrow) throw GameError.refused(refused);
    return refused?.translation ?? true;
  }

  currentPlayerIsEngagedInCombat(shouldThrow: boolean = true): Capability {
    const refused = this.whyNot.currentPlayerIsEngagedInCombat();
    if (refused && shouldThrow) throw GameError.refused(refused);
    return refused?.translation ?? true;
  }

  noEntityIsEngagedInCombat(shouldThrow: boolean = true): Capability {
    const refused = this.whyNot.noEntityIsEngagedInCombat();
    if (refused && shouldThrow) throw GameError.refused(refused);
    return refused?.translation ?? true;
  }

  currentPlayerIsEngagedInPurchase(shouldThrow: boolean = true): Capability {
    const refused = this.whyNot.currentPlayerIsEngagedInPurchase();
    if (refused && shouldThrow) throw GameError.refused(refused);
    return refused?.translation ?? true;
  }

  currentPlayerIsNotEngagedInPurchase(shouldThrow: boolean = true): Capability {
    const refused = this.whyNot.currentPlayerIsNotEngagedInPurchase();
    if (refused && shouldThrow) throw GameError.refused(refused);
    return refused?.translation ?? true;
  }

  playerIdAvailable(id: string, shouldThrow: boolean = true): Capability {
    const refused = this.whyNot.playerIdAvailable(id);
    if (refused && shouldThrow) throw GameError.refused(refused);
    return refused?.translation ?? true;
  }

  emptyStack(shouldThrow: boolean = true): Capability {
    const refused = this.whyNot.emptyStack();
    if (refused && shouldThrow) throw GameError.refused(refused);
    return refused?.translation ?? true;
  }

  /**
   * Check is the game is started and not finished.
   * @throws if the game is not started, or if the game is over.
   * @returns the current number of rounds.
   */
  gameOngoing(shouldThrow: boolean = true): number | SerializedTranslation {
    const refused = this.whyNot.gameOngoing();
    if (refused && shouldThrow) throw GameError.refused(refused);
    return refused?.translation ?? this.game.turnHandler.round;
  }

  /**
   * Requests other than answering a prompt wait for the end of the start-of-game decisions: a replay applies them
   * after the whole setup (starting resources, first turn), so accepting them earlier would desync rollbacks.
   */
  startOfGameResolved(shouldThrow: boolean = true): Capability {
    const refused = this.whyNot.startOfGameResolved();
    if (refused && shouldThrow) throw GameError.refused(refused);
    return refused?.translation ?? true;
  }

  gameNotStarted(shouldThrow: boolean = true): Capability {
    const refused = this.whyNot.gameNotStarted();
    if (refused && shouldThrow) throw GameError.refused(refused);
    return refused?.translation ?? true;
  }

  stackNotEmpty(shouldThrow: boolean = true): Capability {
    const refused = this.whyNot.stackNotEmpty();
    if (refused && shouldThrow) throw GameError.refused(refused);
    return refused?.translation ?? true;
  }

  entityIsInPlay(entity: Entity, shouldThrow: boolean = true): Capability {
    const refused = this.whyNot.entityIsInPlay(entity);
    if (refused && shouldThrow) throw GameError.refused(refused);
    return refused?.translation ?? true;
  }

  minimumPlayerCount(shouldThrow: boolean = true): Capability {
    const refused = this.whyNot.minimumPlayerCount();
    if (refused && shouldThrow) throw GameError.refused(refused);
    return refused?.translation ?? true;
  }

  isAlive(ent: Entity, shouldThrow: boolean = true): Capability {
    const refused = this.whyNot.isAlive(ent);
    if (refused && shouldThrow) throw GameError.refused(refused);
    return refused?.translation ?? true;
  }

  positiveNumber(nb: number, shouldThrow: boolean = true): Capability {
    const refused = this.whyNot.positiveNumber(nb);
    if (refused && shouldThrow) throw GameError.refused(refused);
    return refused?.translation ?? true;
  }

  noOngoingAttack(shouldThrow: boolean = true): Capability {
    const refused = this.whyNot.noOngoingAttack();
    if (refused && shouldThrow) throw GameError.refused(refused);
    return refused?.translation ?? true;
  }

  /** Replacement effects wait on the stack for their order (see Game.emitReplaceable): nothing can be put above them. */
  noReplacementsToOrder(shouldThrow: boolean = true): Capability {
    const refused = this.whyNot.noReplacementsToOrder();
    if (refused && shouldThrow) throw GameError.refused(refused);
    return refused?.translation ?? true;
  }

  noPendingSelection(shouldThrow: boolean = true): Capability {
    const refused = this.whyNot.noPendingSelection();
    if (refused && shouldThrow) throw GameError.refused(refused);
    return refused?.translation ?? true;
  }

  cardMatchesDeck<T extends DeckType>(
      deckName: T,
      card: Card
  ): void {
      assertCardMatchesDeck(deckName, card);
  }

  canResolveNow(shouldThrow: boolean = true): Capability {
    const refused = this.whyNot.canResolveNow(this.lastTimedAction);
    if (refused && shouldThrow) throw GameError.refused(refused);
    return refused?.translation ?? true;
  }
}

/**
 * Each assertion's check: undefined when it holds, else why not. The assertions (AssertHandler) answer or throw it; a
 * "can I?" check chains them (ActionHandler): `no.emptyStack() ?? no.noPendingSelection()` is the first refusal.
 */
export class AssertionChecks {
  constructor(private readonly game: Game) {}

  currentTurnIsPlayerTurn(player: Player): Refusal | undefined {
    return this.game.currentPlayer !== player ? refusal("Not your turn", toSerializedTranslation("error.notYourTurn")) : undefined;
  }

  currentPlayerIsNotEngagedInCombat(): Refusal | undefined {
    return this.game.currentPlayer!.isEngagedInCombat
      ? refusal("You are currently engaged in combat", toSerializedTranslation("error.alreadyEngagedInCombat")) : undefined;
  }

  currentPlayerIsEngagedInCombat(): Refusal | undefined {
    return !this.game.currentPlayer!.isEngagedInCombat
      ? refusal("You are not currently engaged in combat", toSerializedTranslation("error.notEngagedInCombat")) : undefined;
  }

  noEntityIsEngagedInCombat(): Refusal | undefined {
    return this.game.entitiesInCombat.length > 0
      ? refusal("An entity is currently engaged in combat", toSerializedTranslation("error.entityEngagedInCombat")) : undefined;
  }

  currentPlayerIsEngagedInPurchase(): Refusal | undefined {
    return !this.game.currentPlayer!.isEngagedInPurchase
      ? refusal("You are not currently engaged in purchase", toSerializedTranslation("error.notEngagedInPurchase")) : undefined;
  }

  currentPlayerIsNotEngagedInPurchase(): Refusal | undefined {
    return this.game.currentPlayer!.isEngagedInPurchase
      ? refusal("You are currently engaged in purchase", toSerializedTranslation("error.alreadyEngagedInPurchase")) : undefined;
  }

  playerIdAvailable(id: string): Refusal | undefined {
    return this.game.players.some((p) => p.id === id)
      ? refusal(`Player ${id} already exists`, toSerializedTranslation("error.playerAlreadyExists", { player: id })) : undefined;
  }

  emptyStack(): Refusal | undefined {
    return !this.game.stack.isEmpty() || this.game.hasPendingSelections
      ? refusal(`Stack is not empty.`, toSerializedTranslation("error.stackIsNotEmpty")) : undefined;
  }

  gameOngoing(): Refusal | undefined {
    if (!this.game.turnHandler.isInitialized) return refusal("Game not started", toSerializedTranslation("error.gameNotStarted"));
    return this.game.isGameOver ? refusal("Game is over. You must leave.", toSerializedTranslation("error.gameOver")) : undefined;
  }

  startOfGameResolved(): Refusal | undefined {
    return this.game.isResolvingStartOfGame ? refusal("The game is still being set up.", toSerializedTranslation("error.gameNotStarted")) : undefined;
  }

  gameNotStarted(): Refusal | undefined {
    return this.game.turnHandler.isInitialized ? refusal("Game already started", toSerializedTranslation("error.gameAlreadyStarted")) : undefined;
  }

  stackNotEmpty(): Refusal | undefined {
    return this.game.stack.size === 0 ? refusal("The stack is empty", toSerializedTranslation("error.stackIsEmpty")) : undefined;
  }

  entityIsInPlay(entity: Entity): Refusal | undefined {
    return !this.game.entities.includes(entity) ? refusal("Entity is not currently in play.", toSerializedTranslation("error.entityNotInPlay")) : undefined;
  }

  minimumPlayerCount(): Refusal | undefined {
    return this.game.players.length < 2
      ? refusal("At least 2 players are required to start the game", toSerializedTranslation("error.atLeast2PlayersRequired")) : undefined;
  }

  isAlive(ent: Entity): Refusal | undefined {
    return ent.isDead ? refusal(`${ent.id} is already dead`, toSerializedTranslation("error.entityAlreadyDead", { entityId: ent.id })) : undefined;
  }

  positiveNumber(nb: number): Refusal | undefined {
    return nb < 0 ? refusal("Number is negative.", toSerializedTranslation("error.numberIsNegative")) : undefined;
  }

  noOngoingAttack(): Refusal | undefined {
    return this.game.entitiesInCombat.length > 1 ? refusal("An attack is ongoing", toSerializedTranslation("error.attackIsOngoing")) : undefined;
  }

  noReplacementsToOrder(): Refusal | undefined {
    return this.game.stack.peek() instanceof ReplacementOnStack
      ? refusal("Replacement effects must be ordered and resolved first.", toSerializedTranslation("error.replacementEffectsToOrder")) : undefined;
  }

  noPendingSelection(): Refusal | undefined {
    return this.game.hasPendingSelections
      ? refusal("Pending selection need to be resolved", toSerializedTranslation("error.pendingSelectionNeedsResolution")) : undefined;
  }

  /** lastTimedAction: as AssertHandler.lastTimedAction. */
  canResolveNow(lastTimedAction: number): Refusal | undefined {
    const seconds = this.game.gameParameters.resolveCooldown.value;
    return new Date().getTime() - lastTimedAction < 1000 * seconds
      ? refusal(`You must wait ${seconds} seconds between actions.`, toSerializedTranslation("error.waitBetweenActions", { seconds })) : undefined;
  }
}
