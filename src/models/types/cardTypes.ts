import type { Player } from '../entities/player';
import type { Entity } from '../entities/entity';
import type { Card, LootCard, TreasureCard, EternalCard, CharacterCard, MonsterCard, BsoulCard, RoomCard } from '../cards';
import type { Game } from '../game';
import type { VisualEffectBox, SerializedTranslation, SerializedCardAndBox, PendingSelectionReason } from '@/shared/api';
import type { CardAndBox } from '../handlers/entityHandler';
import type { DiceRoll } from '../stackElement';

/**
 * Type of effect execution - how the effect is triggered
 */
export type EffectType =
    | "passive"
    | "active"
    | "paid";

/**
 * Target selector for effects - specifies how to select targets for an effect
 */
export interface TargetsSelector {
    description: SerializedTranslation;
    selector: (player: Player, card: Card) => any[];
    min: number;
    max: number;
}

/** In an ability's targets, after those of a selector that took fewer than its maximum ("up to 2 monsters": 1) when
 *  another selector follows: where the effect reading them stops (takeUpTo). `next` steps over it. */
export const END_OF_TARGETS: Readonly<{ endOfTargets: true }> = Object.freeze({ endOfTargets: true as const });

/**
 * Data passed to effect functions during execution
 */
/** A player (not imported here: cards and entities import this module). */
function isPlayer(target: unknown): target is Player {
    return typeof target === "object" && target !== null && "hand" in target && "inPlay" in target && "souls" in target;
}

export class EffectData {
    it: Card;
    private _issuerProvider: () => Entity;
    private _targets: any[];
    private _selectedOnResolve: any[] = [];
    private _nextIndex: number = 0;
    private _VisualEffectBoxes: VisualEffectBox | undefined;
    private _dice: DiceRoll | undefined;
    /** True while the payment part of a paid effect is executed. */
    isPayment: boolean = false;
    /** Loot cards discarded to pay this effect, for effects that depend on them (e.g. Bomb Bum, Key Master). */
    discardedAsPayment: LootCard[] = [];
    /** it's Card.zoneVersion when the ability was activated, played or triggered (see itMoved). */
    itVersion: number;
    /** The last player the ability read as a target or chose as it resolves: "that player", "they" (parseSequence). */
    lastPlayer: Player | undefined;

    constructor(it: Card, issuerProvider: () => Entity, targets: any[], visualEffectBox: VisualEffectBox | undefined = undefined, dice: DiceRoll | undefined = undefined) {
        this.it = it;
        this.itVersion = it?.zoneVersion;
        this._issuerProvider = issuerProvider;
        this._targets = targets;
        this._VisualEffectBoxes = visualEffectBox;
        this._dice = dice;
    }

    get issuer(): Entity {
        return this._issuerProvider();
    }
    /**
     * The card changed zones since the ability was activated, played or triggered: it is a new object (rules), "this"
     * is gone. (Passed to another player's play area, souls or curses, it is the same: see Zone.)
     */
    get itMoved(): boolean {
        return this.it.zoneVersion !== this.itVersion;
    }
    get visualEffectBox(): VisualEffectBox | undefined {
        return this._VisualEffectBoxes;
    }
    set visualEffectBox(visualEffectBox: VisualEffectBox | undefined) {
        this._VisualEffectBoxes = visualEffectBox;
    }
    set issuerProvider(issuerProvider: () => Entity) {
        this._issuerProvider = issuerProvider;
    }
    get cardAndBox(): CardAndBox{
        return {card: this.it, visualEffectBox: this.visualEffectBox};
    }
    get serializedCardAndBox(): SerializedCardAndBox{
        return {card: this.it.jsonAPI, visualEffectBox: this.visualEffectBox};
    }
    get issuerProvider(): () => Entity {
        return this._issuerProvider;
    }

    /** Returns a copy of this data with a different issuer, leaving this one untouched. */
    withIssuer(issuerProvider: () => Entity): EffectData {
        const copy = new EffectData(this.it, issuerProvider, [...this._targets], this._VisualEffectBoxes, this._dice);
        copy._nextIndex = this._nextIndex;
        copy.itVersion = this.itVersion;
        copy.lastPlayer = this.lastPlayer;
        return copy;
    }

    get targets(): any[] {
        return this._targets;
    }

    set targets(targets: any[]) {
        this._targets = targets;
        this._nextIndex = 0;
    }

    get next(): any {
        while (this._targets[this._nextIndex] === END_OF_TARGETS) this._nextIndex++;
        if (this._nextIndex >= this._targets.length) {
            return undefined;
        }
        return this.noted(this._targets[this._nextIndex++]);
    }

    /** Notes a player read or chosen (lastPlayer); returns target. */
    private noted<T>(target: T): T {
        if (isPlayer(target)) this.lastPlayer = target;
        return target;
    }

    /** The next targets an "up to `max`" effect chose (`accept`ed ones, at most `max`), stopping where its selector
     *  ended (END_OF_TARGETS, read past). */
    takeUpTo<T>(max: number, accept: (target: any) => target is T): T[] {
        const taken: T[] = [];
        while (taken.length < max && this._nextIndex < this._targets.length && accept(this._targets[this._nextIndex]))
            taken.push(this.noted(this._targets[this._nextIndex++]));
        if (this._targets[this._nextIndex] === END_OF_TARGETS) this._nextIndex++;
        return taken;
    }
    
    peek(index: number = -1): any {
        if (index === -1) {
            index = this._nextIndex;
            while (this._targets[index] === END_OF_TARGETS) index++; // what `next` reads
        }
        return this._targets[index];
    }
    
    get remaining(): any[] {
        return this._targets.slice(this._nextIndex).filter(t => t !== END_OF_TARGETS);
    }

    /** The targets not read yet, END_OF_TARGETS kept (what follows reads them with takeUpTo): those of the effect once
     *  its cost read its own. A sentinel closing the targets read so far is theirs, read past. */
    get unread(): any[] {
        let index = this._nextIndex;
        if (index > 0) while (this._targets[index] === END_OF_TARGETS) index++;
        return this._targets.slice(index);
    }

    addTarget(target: any): void {
        this._targets.push(target);
    }

    /** Puts a target where `next` reads from, ahead of what is left unread (e.g. a player just chosen, read before the
     *  number of cards an earlier effect discarded). */
    putNext(target: any): void {
        this._targets.splice(this._nextIndex, 0, target);
    }

    /** Makes `next` read from the target at this index on (e.g. the targets just chosen as an effect resolves). */
    readFrom(index: number): void {
        this._nextIndex = Math.min(Math.max(index, 0), this._targets.length);
    }

    get selectedOnResolve(): any[] {
        return [...this._selectedOnResolve];
    }

    recordSelection(selection: any[]): void {
        this._selectedOnResolve.push(...selection);
        for (const t of selection) this.noted(t);
    }

    clearSelectionRecord(): void {
        this._selectedOnResolve = [];
    }

    get dice(): DiceRoll | undefined {
        return this._dice;
    }

    attachDice(dice: DiceRoll): void {
        this._dice = dice;
    }

    async selectAndRecord<T>(
        game: Game,
        player: Player,
        min: number,
        max: number,
        options: readonly T[],
        description: SerializedTranslation,
        reason: PendingSelectionReason,
        skippable: boolean = true,
        record: boolean = true,
        canUseOnBoardSelection: boolean = true
    ): Promise<{ selected: T[]; remaining: T[] }> {
        const selection = await game.select(player, min, max, options, description, reason, skippable, canUseOnBoardSelection);
        if (record) {
            this.recordSelection(selection.selected as any[]);
        }
        return selection;
    }

    async selectMultipleAndRecord<T>(
        game: Game,
        selections: {
            player: Player;
            min: number;
            max: number;
            options: readonly T[];
            reason: PendingSelectionReason;
            description: SerializedTranslation;
            canUseOnBoardSelection: boolean;
        }[]
    ): Promise<{ playerId: string; selected: T[]; remaining: T[] }[]> {
        const results = await game.selectMultiple(selections);
        for (const result of results) {
            this.recordSelection(result.selected as any[]);
        }
        return results;
    }
}

/**
 * Function signature for effect execution
 */
export type EffectFunction = (data: EffectData) => boolean | Promise<boolean>;
/**
 * Function signature for asynchronous effect execution
 */
export type AsyncEffectFunction = (data: EffectData) => Promise<boolean>;
/**
 * Function signature for synchronous effect execution
 */
export type SyncEffectFunction = (data: EffectData) => boolean;

/**
 * Collection of card sets indexed by card type
 */
export interface CardSetsCollection {
    loot: import('../cards').CardSet<LootCard>;
    treasure: import('../cards').CardSet<TreasureCard>;
    eternal: import('../cards').CardSet<EternalCard>;
    character: import('../cards').CardSet<CharacterCard>;
    monster: import('../cards').CardSet<MonsterCard>;
    bsoul: import('../cards').CardSet<BsoulCard>;
    room: import('../cards').CardSet<RoomCard>;
}

/**
 * Collection of decks indexed by card type
 */
export interface DecksCollection {
    loot: import('../cards').Deck<LootCard>;
    treasure: import('../cards').Deck<TreasureCard>;
    eternal: import('../cards').Deck<EternalCard>;
    character: import('../cards').Deck<CharacterCard>;
    monster: import('../cards').Deck<MonsterCard>;
    bsoul: import('../cards').Deck<BsoulCard>;
    room: import('../cards').Deck<RoomCard>;
}

/**
 * Union type of all valid deck names
 */
export type DeckType = keyof DecksCollection;

/**
 * Maps deck types to their corresponding card types
 */
export interface DeckTypeToCardType {
    loot: LootCard;
    treasure: TreasureCard;
    eternal: EternalCard;
    character: CharacterCard;
    monster: MonsterCard;
    bsoul: BsoulCard;
    room: RoomCard;
}
