import { Game } from "@/models/game";
import { GameError } from "@/models/GameError";
import { type Deck, RoomCard } from "../cards";
import { Slots } from "./slots";
import { toSerializedTranslation } from "@/utils/translation";

/**
 * Manages the rooms slots in the Four Souls game.
 */
export class Rooms extends Slots<RoomCard> {
    /** @private Reference to the game instance */
    _game: Game; // Game type
    /** Tracks, per slot, the current top card's identity and which players have completed a turn since it last changed. */
    private _stability: { cardId: number | undefined; playersSinceChange: Set<string> }[];
    /** Per slot, the top card when the current turn started: a turn only counts toward a room's stability if the room was there for all of it. */
    private _topAtTurnStart: (number | undefined)[] = [];

    constructor(nbRooms: number, deck: Deck<RoomCard>, game: Game) {
        super(nbRooms, deck);
        this._game = game;
        this._stability = new Array(nbRooms).fill(null).map(() => ({ cardId: undefined, playersSinceChange: new Set<string>() }));
        this.fillEmptySpots();
    }

    /**
     * Draws a room from the room deck and places it on top of a specific slot.
     *
     * @param position - The slot index to draw to
     */
    override draw(position: number): void {
        // No room left in the deck or its discard (e.g. the room being discarded was the last one): the slot stays
        // empty till the next turn starts (registerTurnStart).
        if (this._deck._order.length === 0 && this._deck._discard.length === 0) return;
        const card = this._deck.draw();
        if (card === undefined)
            throw new GameError(`Cannot draw card from deck for slot ${position}.`,
                toSerializedTranslation("error.behaviorError", {error: `Cannot draw card from deck for slot ${position}.`}));
        // The covered room is no longer active: its effects stop until it is revealed again.
        this.roomIn(position)?.cleanup();
        this._slots[position]!.push(card);
        card.onAddInPlay(() => this._game.currentPlayer);
        this._stability[position] = { cardId: card.globalId, playersSinceChange: new Set() };
    }

    /** Called when a turn starts (or is skipped): records the rooms in place for the whole turn. */
    registerTurnStart(): void {
        this.fillEmptySpots();
        this._topAtTurnStart = this._slots.map((_, i) => this.roomIn(i)?.globalId);
    }

    /**
     * Called once at the end of each player's turn. For each room whose top card is unchanged
     * since the last call, records that this player has had a whole turn with it in place.
     * @returns Rooms whose top card has now remained unchanged through a whole round (every player had a turn).
     */
    registerTurnEndForStability(playerId: string | undefined, totalPlayers: number): RoomCard[] {
        const staleRooms: RoomCard[] = [];
        for (let i = 0; i < this._slots.length; i++) {
            const top = this.roomIn(i);
            if (top === undefined) continue;
            const tracking = this._stability[i]!;
            if (tracking.cardId !== top.globalId) {
                tracking.cardId = top.globalId;
                tracking.playersSinceChange = new Set();
            }
            if (playerId !== undefined && this._topAtTurnStart[i] === top.globalId) {
                tracking.playersSinceChange.add(playerId);
            }
            if (tracking.playersSinceChange.size >= totalPlayers) {
                staleRooms.push(top);
            }
        }
        return staleRooms;
    }

    get activeRooms(): RoomCard[] {
        return this._slots.map(slot => slot[slot.length - 1]!).filter(card => card !== undefined);
    }

    /** The room leaves play: its abilities stop. */
    protected override takeTop(index: number): RoomCard | undefined {
        const card = this._slots[index]!.pop();
        card?.cleanup();
        return card;
    }

    protected override afterTopRemoved(index: number, card: RoomCard | undefined): void {
        if (this._slots[index]!.length === 0) {
            this.fillEmptySpots();
        } else if (card !== undefined) {
            this.reactivateTop(index);
        }
        this._stability[index] = { cardId: this.roomIn(index)?.globalId, playersSinceChange: new Set() };
    }

    roomIn(index: number): RoomCard | undefined {
        if (index < 0 || index >= this._slots.length)
            return undefined;
        const card = this._slots[index]![this._slots[index]!.length - 1];
        return card;
    }
    override removeAtIndices(i: number, j: number): RoomCard | undefined {
        if (i < 0 || i >= this._slots.length || j < 0 || j >= this._slots[i]!.length) {
            return undefined;
        }
        const card = this._slots[i]![j]!;
        const wasTop = j === this._slots[i]!.length - 1;
        this._slots[i]!.splice(j, 1);
        card.cleanup();
        if (wasTop && this._slots[i]!.length > 0) {
            this.reactivateTop(i);
        }
        this.fillEmptySpots();
        if (this._stability[i]!.cardId !== this.roomIn(i)?.globalId) {
            this._stability[i] = { cardId: this.roomIn(i)?.globalId, playersSinceChange: new Set() };
        }
        return card;
    }

    /**
     * Re-activates the top room of a slot after the card covering it has been removed.
     */
    private reactivateTop(index: number): void {
        const top = this.roomIn(index);
        if (top === undefined) return;
        top.onAddInPlay(() => this._game.currentPlayer);
    }

    /**
     * Replaces the top room of a slot with a specific room card (debug helper).
     * The previous top card is discarded; any covered cards stay covered.
     */
    forceRoomAtSlot(index: number, roomCard: RoomCard): void {
        const previousCard = this._slots[index]!.pop();
        if (previousCard) {
            previousCard.cleanup();
            this._deck.addDiscardTop(previousCard);
        }
        this._deck.addTopPosition(roomCard);
        this.draw(index);
    }
}

