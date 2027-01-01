import { type ActiveEffectEntry, type CounterType, type BonusSoulCard, type DescriptiveVisualEffectBox, type IdentifierType, type VisualEffectBox, type DeckName, type SerializedChooseOne, type BasicSerializedTranslation, type SerializedTranslation, type SerializedCounter, type EffectTextNumber } from '@/shared/api';
import type { BonusSoulCardType, CardRewards, CharacterCardType, EternalCardType, FlipData, GenericCardType, InPlayCardType, LootCardType, MonsterCardType, RoomCardType, TreasureCardType } from '@/types/cardTypes';
import { print, shuffle } from '@/utils/auxiliary';
import { toSerializedTranslation, translationKeyFromCardSlug } from '@/utils/translation';
import { Effect, EffectInterface, PassiveEffect } from './effects/effects';
import type { Entity } from './entities/entity';
import { Player } from './entities/player';
import { GameError } from "@/models/GameError";
import type { GameParameters } from './gameParameters';
import { EffectOnStack } from './stackElement';
import { type CardSetsCollection, type DecksCollection, type DeckType, type DeckTypeToCardType, type TargetsSelector } from './types/cardTypes';
import type { Game } from './game';
import { isCustomSlug } from '@/shared/customCards';
import { cardTextRegions, textRegionCount } from '@/shared/cardTextRegions';
import { holdZone, makeZone, ZoneArray, ZoneMarker, type PlayerZoneKind, type Zone, type ZoneKind } from './zones';

export type EffectRange = DescriptiveVisualEffectBox[];
export type CardEffectsRanges = EffectRange[];
/** Its own abilities a card keeps while it is a copy (see Card._keptAbilities), with the cleaners their subscription added. */
type KeptAbilities = { effectInterface: EffectInterface, subscribed: boolean, cleaners: Set<() => void> };

class Card {
    protected _json: GenericCardType;
    protected _id: number;
    protected _globalId: number;
    protected _slug: string;
    protected _name: string;
    protected _type: DeckType;
    protected _subtype: string;
    protected _origin: string;
    protected _quote: string | undefined;
    protected _front: string;
    protected _back: string;
    protected _keywords: string[];
    protected _tags: { [key: string]: any };
    protected _minimumPlayers: number;
    protected _effectOutcomes: string[];
    protected _effectInterface: EffectInterface;
    protected _flippedEffectInterface: EffectInterface;
    protected _outsideGame: boolean = false;
    /** Where the card is (see Zone): set by the zone that holds it. */
    readonly zoneMarker: ZoneMarker = new ZoneMarker(this);
    protected _souls: number = 0;
    protected _charged: boolean = true;
    /** "shop": a treasure in a shop slot, in play but no player's (its "enters play" abilities applied when revealed). */
    protected _owner: Entity | "shop" | undefined;
    protected _associatedEntity!: Entity;
    protected _eternal: boolean = false;
    protected _flipped: boolean = false;
    /** The other card this card is currently a copy of (see becomesCopyOf), or null. */
    protected _copyOf: Card | null = null;
    protected _canBeDiscarded: boolean = true;
    standsFor: Card | undefined = undefined;
    protected _canBeActivated: boolean = true;
    protected _cleanup: (() => void)[] = [];
    /** Cleaners keeping the copy state of becomesCopyOf (restore points, copy durations): unsubscribeAbilities keeps them. */
    protected _copyCleaners = new Set<() => void>();
    /** Incremented by unsubscribeAbilities: tells a copy's restore() that the abilities it restores were unsubscribed. */
    protected _unsubscribeCount = 0;
    /**
     * Its own abilities a copy keeps (becomesCopyOf without losesOwnAbilities, e.g. Is You "gains" the abilities of an item):
     * still subscribed when the copy begins; once unsubscribed meanwhile (change of control), onAddInPlay subscribes them again.
     */
    protected _keptAbilities: KeptAbilities[] = [];
    /** Set while the card has lost all its abilities (loseAllAbilities): the abilities it regains. */
    protected _lostAbilities: { effectInterface: EffectInterface } | null = null;
    protected _onFlip: (() => void)[] = [];
    protected _otherSideCard: Card | null = null;
    protected _entity: Entity | undefined = undefined;
    protected _identityHash: string | null = null;
    protected _flipData: FlipData | undefined = undefined;
    /** The front's rewards and stats as printed: the flip effects write the shown side's into the json. */
    protected _frontSide: { rewards: GenericCardType["rewards"]; stats: GenericCardType["stats"] };
    protected _counterHandler = new CounterHandler();
    startingCountersGiven = false;
    /**
     * When its "the first time each turn / each round" abilities were last used (by ability, the turn or round and the
     * controller): kept on the card, as subscribing its abilities again (a change of control and back, a flip, abilities
     * regained) makes new listeners, which must not give a second use. Cleared as it leaves play (a new object).
     */
    readonly abilityUses = new Map<string, string>();
    /**
     * What abilities remembering past events keep (e.g. "the same result twice in a row"), by ability, with the controller
     * it is kept for: kept as the abilities are subscribed again for the same controller (a flip, abilities lost and
     * regained, a number changed by Magic Marker); a new controller starts afresh. Cleared as the card leaves play.
     */
    private readonly _abilityMemory = new Map<string, { controller: unknown, value: unknown }>();
    /** The memory of one ability for this controller (see _abilityMemory): init() for another controller, or a first use. */
    abilityMemory<T>(key: string, controller: unknown, init: () => T): T {
        const entry = this._abilityMemory.get(key);
        if (entry !== undefined && entry.controller === controller) return entry.value as T;
        const value = init();
        this._abilityMemory.set(key, { controller, value });
        return value;
    }
    clearAbilityMemory(): void {
        this._abilityMemory.clear();
    }
    /**
     * Set while the card's abilities are subscribed again though it doesn't enter play (change of control, abilities
     * regained, becoming or stopping being a copy, flip): its "enters play" abilities don't apply then.
     */
    resubscribing = false;
    /** Its Eternal before it became a soul (souls aren't eternal here): given back when it stops being a soul. */
    eternalOutsideSoul: boolean | undefined = undefined;
    protected _separatorIds: CardEffectsRanges;
    protected _nameOverrides: { name: string, origin: Card }[] = [];
    protected _effectTextNumbers: EffectTextNumber[] = [];

    constructor(id: number,
        globalId: number,
        json: GenericCardType) {
        this._json = JSON.parse(JSON.stringify(json)) as GenericCardType;
        this._id = id;
        this._globalId = globalId;
        this._slug = this._json.slug;
        this._name = this._json.name;
        this._type = this._json.type;
        this._subtype = this._json.type;
        this._origin = this._json.origin;
        this._quote = this._json.quote;
        this._front = this._json.front;
        this._back = this._json.back;
        this._keywords = [];
        this._tags = {};
        this._eternal = this._json.eternal || false;
        this._effectInterface = new EffectInterface(this);
        this._flippedEffectInterface = new EffectInterface(this);
        this._flipData = this._json.flip;
        this._frontSide = { rewards: structuredClone(this._json.rewards), stats: structuredClone(this._json.stats) };
        this._minimumPlayers = this._json.minimumPlayers || 1;
        this._outsideGame = this._json.outsideGame || false;
        this._effectOutcomes = this._json.effectOutcome || [];
        this._separatorIds = this.getSeparatorIds();
    }
    toString() : string {
        let toAdd:string = "";
        if(this._keywords.length > 0) {
            toAdd = ", " + this._keywords.join("; ");
        }
        if(this._tags && Object.keys(this._tags).length > 0) {
            toAdd = " " + JSON.stringify(this._tags);
        }
        return this._name + ": " + this._effectOutcomes.join(", ") + toAdd;
    }
    get nameKey(): BasicSerializedTranslation {
        if(this._flipped)
            return translationKeyFromCardSlug(this.flipData!.slug)
        return translationKeyFromCardSlug(this._slug);
    }
    getEffectRange(idx: number): EffectRange {
        if(idx < 0 || idx >= this._separatorIds.length)
            throw new GameError(`Effect index ${idx} is out of bounds for card ${this.name}.`, toSerializedTranslation("error.effectIndexOutOfBounds", {card: this.name, index: idx}));
        return this._separatorIds[idx]!;
    }

    visualEffectBoxFromDescription(description: string): VisualEffectBox {
        const normalize = (s: string): string => s.toLowerCase().replaceAll("!", "").replaceAll("-", "");
        // We check both that things like "pay 1 HP: loot 1" and "pay 2 HP: loot 2" match correctly.
        for(const process of [normalize, (s: string): string => normalize(s).replace(/\d+/g, "#")]) {
            const processedDescription = process(description);
            for(const effectRange of this._separatorIds) {
                for(const effect of effectRange) {
                    if(process(effect.description).includes(processedDescription)) {
                        return { startIndex: effect.startIndex, endIndex: effect.endIndex };
                    }
                }
            }
        }
        // tmp
        return { startIndex:0, endIndex:0 };
    }

    /**
     * The box of a "choose one-" option: that of the ability with exactly these options, whose boxes are its option lines
     * (cardTextRegions). By its text alone, an option could get the box of another ability that has that text (a custom
     * card's "Gain 1¢." and an option "Gain 1¢.").
     */
    chooseOneOptionBox(option: string, options: readonly string[]): VisualEffectBox {
        const normalize = (s: string): string => s.toLowerCase().replaceAll("!", "").replaceAll("-", "").trim();
        const wanted = options.map(normalize);
        const range = this._separatorIds.find(r => r.length === wanted.length && r.every((e, i) => normalize(e.description) === wanted[i]));
        const box = range?.[wanted.indexOf(normalize(option))];
        return box ? { startIndex: box.startIndex, endIndex: box.endIndex } : this.visualEffectBoxFromDescription(option);
    }
    get counters(): CounterHandler {
        return this._counterHandler;
    }
    get activeEffectList(): ActiveEffectEntry[] {
        if(this instanceof LootCard && this.trinket && !this.canBeActivated)
            return [];
        if(this instanceof MonsterCard && this.isCurse)
            return [];
        return this._effectInterface.activeEffectList;
    }
    get zone(): Zone {
        return this.zoneMarker.zone;
    }
    /** Goes up each time the card changes zones (a new object, rules): see EffectData.itMoved. */
    get zoneVersion(): number {
        return this.zoneMarker.version;
    }
    /** Whether the card is in a zone of this kind, of this holder if given (a Deck, a Player, a Slots). */
    isIn(kind: ZoneKind, holder?: object): boolean {
        const zone = this.zoneMarker.zone;
        return zone.kind === kind && (holder === undefined || zone.holder === holder);
    }
    /** The player whose hand, items, character, souls or curses the card is in (of these kinds only, if given). */
    heldBy(...kinds: PlayerZoneKind[]): Player | undefined {
        const zone = this.zoneMarker.zone;
        const playerZone = zone.kind === "hand" || zone.kind === "inplay" || zone.kind === "character" || zone.kind === "soul" || zone.kind === "curse";
        return playerZone && (kinds.length === 0 || kinds.includes(zone.kind)) ? zone.holder as Player : undefined;
    }
    get outsideGame(): boolean {
        return this._outsideGame;
    }
    get flipped(): boolean {
        return this._flipped;
    }
    /** True while this card is a copy of another card: flipping it then keeps the copied abilities (rules, Copying). */
    get isCopyOfAnotherCard(): boolean {
        return this._copyOf !== null;
    }
    swapEffectInterfaces(): void {
        [this._effectInterface, this._flippedEffectInterface] = [this._flippedEffectInterface, this._effectInterface];
    }
    /**
     * Swaps the abilities of the two sides when the card flips. A card that lost all its abilities keeps none:
     * the abilities it will regain become those of the side it now shows.
     */
    swapSidesEffectInterfaces(): void {
        if (this._lostAbilities !== null)
            [this._lostAbilities.effectInterface, this._flippedEffectInterface] = [this._flippedEffectInterface, this._lostAbilities.effectInterface];
        else
            this.swapEffectInterfaces();
    }
    get flipData(): FlipData | undefined {
        return this._flipData;
    }
    set flipData(value: FlipData | undefined) {
        this._flipData = value;
    }
    addFlipEffect(onFlipEffect: () => void): void {
        this._onFlip.push(onFlipEffect);
    }
    get entity(): Entity | undefined {
        return this._entity;
    }
    set entity(value: Entity | undefined) {
        this._entity = value;
    }
    get hasEntity(): boolean {
        return this._entity !== undefined;
    }
    get canBeActivated(): boolean {
        return this._canBeActivated;
    }
    set canBeActivated(value: boolean) {
        this._canBeActivated = value;
    }
    get charged(): boolean {
        return this._charged;
    }
    set charged(value: boolean) {
        this._charged = value;
    }
    get soul(): number {
        return this._souls;
    }
    set soul(value: number) {
        this._souls = value;
    }
    get slug() : string {
        return this._slug;
    }
    get type(): DeckType {
        return this._type;
    }
    set id(value: number) {
        this._id = value;
    }
    get id(): number {
        return this._id;
    }
    get globalId(): number {
        return this._globalId;
    }
    get name(): string {
        return this._nameOverrides.at(-1)?.name ?? this._name;
    }
    /** Temporarily renames this card (e.g. "named Trash") until removeName is called with the same origin. */
    changeName(name: string, origin: Card): void {
        this._nameOverrides.push({ name, origin });
    }
    removeName(origin: Card): void {
        this._nameOverrides = this._nameOverrides.filter(n => n.origin !== origin);
    }
    get minimumPlayers(): number {
        return this._minimumPlayers;
    }
    get effectOutcomes(): string[] {
        return this._effectOutcomes;
    }
    /** Number of text regions the client highlights (one box each): a "roll-" or "choose one-" ability has one per line. */
    get textRegionCount(): number {
        return textRegionCount(this._separatorIds);
    }
    set effectOutcomes(outcomes: string[]) {
        this._effectOutcomes = outcomes;
        // The effect boxes follow the text (e.g. a flipped card): stale ones make its "choose one-" options unmatchable.
        this._separatorIds = this.getSeparatorIds();
    }
    get keywords(): string[] {
        return this._keywords;
    }
    get effectTextNumbers(): EffectTextNumber[] {
        return this._effectTextNumbers;
    }
    addEffectTextNumber(effectTextNumber: EffectTextNumber): void {
        this._effectTextNumbers.push(effectTextNumber);
    }
    removeEffectTextNumber(effectTextNumber: EffectTextNumber): void {
        this._effectTextNumbers = this._effectTextNumbers.filter((e) => e !== effectTextNumber);
    }
    get tags(): { [key: string]: any } {
        return this._tags;
    }
    get json(): GenericCardType {
        return this._json;
    }
    get jsonAPI(): IdentifierType {
        if(this._flipped)
            return {
            slug: this.flipData!.slug,
            nameKey: this.nameKey,
            globalId: this._globalId,
            orientation: this._type === "room" ? "landscape" : "portrait",
            effectTextNumbers: this._effectTextNumbers
        };
        return {
            slug: this._slug,
            nameKey: this.nameKey,
            globalId: this._globalId,
            orientation: this._type === "room" ? "landscape" : "portrait",
            effectTextNumbers: this._effectTextNumbers
        };
    }
    get subtype(): string {
        return this._subtype;
    }
    get eternal(): boolean {
        return this._eternal;
    }
    restoreEternalOutsideSoul(): void {
        if (this.eternalOutsideSoul === undefined) return;
        this._eternal = this.eternalOutsideSoul;
        this.eternalOutsideSoul = undefined;
    }
    setEternal(eternal: boolean): void {
        this._eternal = eternal;
    }
    get cleaners(): (() => void)[] {
        return this._cleanup;
    }
    /** Its abilities are being taken off (cleanup, unsubscribeOwnAbilities): a "while …" ability doesn't turn on meanwhile. */
    get isCleaningUp(): boolean {
        return this._cleaningUp > 0;
    }
    private _cleaningUp = 0;
    /**
     * Removes a cleaner so cleanup() will not run it.
     * @returns True if the cleaner was still registered. False during cleanup(), which runs it itself.
     */
    removeCleaner(cleaner: () => void): boolean {
        const idx = this._cleanup.indexOf(cleaner);
        if (idx === -1) return false;
        this._cleanup[idx] = () => {};
        return true;
    }
    /** Adds a cleaner that is part of the copy state (e.g. the end of a copy's duration): kept by unsubscribeAbilities. */
    pushCopyCleaner(cleaner: () => void): void {
        this._copyCleaners.add(cleaner);
        this._cleanup.push(cleaner);
    }
    get owner(): Entity {
        if(!this._owner || this._owner === "shop")
            throw new GameError(`Card ${this.name} does not have an owner.`, toSerializedTranslation("error.noOwnerForCard", {card: this.name}));
        return this._owner;
    }
    set owner(value: Entity | "shop" | undefined) {
        this._owner = value;
    }
    get inShop(): boolean {
        return this._owner === "shop";
    }
    get canBeDiscarded(): boolean{
        return this._canBeDiscarded
    }
    private getSeparatorIds(): CardEffectsRanges
    {
        const regions = cardTextRegions(this._effectOutcomes);
        if ("error" in regions)
            throw new GameError(regions.error, toSerializedTranslation("error.parsingError", {error: regions.error}));
        return regions.ranges;
    }
    set canBeDiscarded(value: boolean){
        this._canBeDiscarded = value;
    }
    flip(): void {
        this._flipped = !this._flipped;
        [this._front, this._back] = [this._back, this._front];
        for (const onFlipEffect of this._onFlip) {
            onFlipEffect();
        }
    }

    private computeIdentityHash(): string {
        const keys = Object.keys(this._json)
            .filter(key => !["front", "back", "slug", "quote", "origin"].includes(key))
            .sort();
        const identityParts = keys.map(key =>
            `${key}:${JSON.stringify(this._json[key as keyof GenericCardType])}`
        );
        return identityParts.join('|');
    }

    private getIdentityHash(): string {
        if (this._identityHash === null) {
            this._identityHash = this.computeIdentityHash();
        }
        return this._identityHash;
    }

    /**
     * Whether two cards are copies of one card (official copies are separate files: b2-bomb, b2-bomb-2). A custom card is
     * only a copy of itself: its copies are its count, and another set's card with the same name and text is another card.
     */
    isSameCard(other: Card): boolean {
        if (isCustomSlug(this.slug) || isCustomSlug(other.slug)) return this.slug === other.slug;
        return this.getIdentityHash() === other.getIdentityHash();
    }
    resetEffects(): void {
        this._effectInterface.reset();
        this._flippedEffectInterface.reset();
    }
    cleanup(): void {
        // Swap the list out first so a cleaner re-entering cleanup() doesn't run the same cleaners twice.
        const list = this._cleanup;
        this._cleanup = [];
        this._copyCleaners.clear();
        this._cleaningUp++;
        try {
            for (const cleaner of list.toReversed()) {
                cleaner();
            }
        } finally {
            this._cleaningUp--;
        }
        this.regainAbilities();
    }

    /**
     * Unsubscribes the card's abilities while it stays in play (e.g. a change of control), like cleanup(),
     * but keeps its copy state (becomesCopyOf) and the copy durations. The caller subscribes them again with onAddInPlay.
     * Lost abilities (loseAllAbilities) are regained, as when the card leaves play.
     */
    unsubscribeAbilities(): void {
        this.unsubscribeOwnAbilities();
        this.regainAbilities();
    }

    /** unsubscribeAbilities, without regaining lost abilities (loseAllAbilities): e.g. a flip, which doesn't end the loss. */
    unsubscribeOwnAbilities(): void {
        this._unsubscribeCount++;
        this._cleaningUp++;
        try { this.unsubscribeOwnCleaners(); } finally { this._cleaningUp--; }
    }

    private unsubscribeOwnCleaners(): void {
        for (const kept of this._keptAbilities) kept.subscribed = false; // their cleaners run below
        const list = [...this._cleanup];
        let lastKept = -1;
        for (let i = list.length - 1; i >= 0; i--) {
            const cleaner = list[i]!;
            if (this._copyCleaners.has(cleaner)) {
                lastKept = Math.max(lastKept, i);
                continue;
            }
            if (this._cleanup[i] !== cleaner) continue; // removed by another cleaner (removeCleaner), which ran it
            // Positions are kept: copy restore points are addressed by index.
            this._cleanup[i] = () => {};
            cleaner();
        }
        if (this._cleanup.length === list.length)
            this._cleanup.length = lastKept + 1;
    }

    private regainAbilities(): void {
        if (this._lostAbilities === null) return;
        this._effectInterface = this._lostAbilities.effectInterface;
        this._lostAbilities = null;
    }

    recharge(): boolean {
        if (this._charged === false) {
            this._charged = true;
            return true;
        }
        return false;
    }

    deactivate(): void {
        if(this.hasTapEffect()) {
             this._charged = false;
        }
    }

    /** onAddInPlay for a card that doesn't enter play (see resubscribing). */
    resubscribe(issuerProvider: () => Entity): void {
        const previous = this.resubscribing;
        this.resubscribing = true;
        try {
            this.onAddInPlay(issuerProvider);
        } finally {
            this.resubscribing = previous;
        }
    }

    /** Runs only its "enters play" abilities (a treasure revealed in a shop slot: no player controls it). */
    runEnterPlayAbilities(issuerProvider: () => Entity): void {
        this._effectInterface.runEnterPlayAbilities(issuerProvider, this);
    }

    onAddInPlay(issuerProvider: () => Entity, differentSource: Card | undefined = undefined): void {
        this._owner = issuerProvider();
        this._effectInterface.subscribeAll(issuerProvider, differentSource);
        for (const kept of this._keptAbilities)
            if (!this.keptStillSubscribed(kept)) {
                const before = new Set(this._cleanup);
                kept.effectInterface.subscribeAll(issuerProvider, differentSource);
                kept.cleaners = new Set(this._cleanup.filter(c => !before.has(c)));
                kept.subscribed = true;
            }
    }

    /**
     * Whether kept abilities are subscribed. Their cleaners may have run without unsubscribeOwnAbilities (a copy's restore(),
     * or a number changed by Magic Marker, unsubscribe what was subscribed after a point): then none of them is left.
     */
    private keptStillSubscribed(kept: KeptAbilities): boolean {
        if (kept.subscribed && kept.cleaners.size > 0 && !this._cleanup.some(c => kept.cleaners.has(c)))
            kept.subscribed = false;
        return kept.subscribed;
    }
    /**
     * Makes this in-play card lose all its abilities, until the returned function is called or the card leaves play
     * (whichever comes first). A change of control keeps the loss (rules, continuous effects: it lasts till its end point).
     * Non-ability state set by onAddInPlay (e.g. character stats) is kept, and so is its copy state (becomesCopyOf):
     * a copy ending meanwhile changes the abilities it regains.
     */
    loseAllAbilities(): () => void {
        const owner = this.owner;
        this.unsubscribeAbilities();
        const lost = { effectInterface: this._effectInterface };
        this._lostAbilities = lost;
        this._effectInterface = new EffectInterface(this);
        this.resubscribe(() => owner);
        return () => {
            // Already regained when the card left play.
            if (this._lostAbilities !== lost) return;
            this.unsubscribeAbilities();
            // Its controller may have changed meanwhile.
            const current = this._owner !== undefined && this._owner !== "shop" ? this._owner : owner;
            this.resubscribe(() => current);
        };
    }
    addEffect(effect: Effect | PassiveEffect): void {
        this._effectInterface.addEffect(effect);
    }

    getActiveEffect(): Effect | undefined {
        try{
            return this._effectInterface.getActiveEffect();
        }
        catch(err){
            return undefined;
        }
    }

    hasTapEffect(): boolean {
        return this._effectInterface.hasTapEffect();
    }

    /**
     * Transforms this card to become a copy of another card.
     * Returns the original state so it can be restored later.
     * @param otherCard - The card to copy
     * @param attachEffects - Optional callback to attach effects to this card
     * @param onCopyChange - Optional callback, called once the card became the copy and once restore() restored it
     * @param losesOwnAbilities - True when the card "becomes a copy" (rulebook, Copying: it loses its own abilities meanwhile),
     * false when it only gains the other card's abilities (e.g. Is You). The own abilities are unsubscribed now, restore() subscribes them again.
     * @returns restore() undoes the copy (no-op once undone) and returns true when it subscribed the restored abilities
     * itself, because they were unsubscribed (losesOwnAbilities, or meanwhile by unsubscribeAbilities).
     */
    becomesCopyOf(otherCard: Card, attachEffects?: (card: Card) => void, onCopyChange?: () => void, losesOwnAbilities: boolean = false, keepsOwnAbilities: boolean = false): { originalState: any, restore: () => boolean, isCopy: () => boolean } {
        if (losesOwnAbilities)
            this.unsubscribeOwnAbilities();
        // verify that the card is still in play.
        // Store original state including cleanup array
        // console.log(`becomesCopyOf called on ${this.name} to copy ${otherCard.name}. Current tags: ${JSON.stringify(this.effectOutcomes)}. Current cleanup length: ${this._cleanup.length}.`);
        const originalState = {
            json: this._json,
            tags: this._tags,
            slug: this._slug,
            name: this._name,
            separatorIds: this._separatorIds,
            canBeActivated: this._canBeActivated,
            type: this._type,
            subtype: this._subtype,
            effectOutcomes: this._effectOutcomes,
            effectInterface: this._lostAbilities?.effectInterface ?? this._effectInterface,
            otherSideEffectInterface: this._flippedEffectInterface,
            copyOf: this._copyOf,
            cleanup: [...this._cleanup], // Store a COPY of the cleanup array
            owner: this._owner,
            flipData: this._flipData,
            onFlip: this._onFlip,
            startingCountersGiven: this.startingCountersGiven,
            flipped: this._flipped,
        };
        // A copy of an item that starts with counters starts with them (rules, Counters). Not a card that only gains the
        // other's abilities and keeps its own (Is You): it doesn't enter play, and its own "starts with" counters, kept,
        // would be given again as they are subscribed again (a change of control).
        if (otherCard !== this && !keepsOwnAbilities)
            this.startingCountersGiven = false;

        // Don't cleanup here - we need to preserve the original effectInterface state
        // Cleanup will happen in restore() for the copied effects only
        
        // Copy properties from the other card
        const originalFlipData = this._flipData; // Preserve the flip data of the original card
        this._json = structuredClone(otherCard._json); // Own copy: the source card's json must not be mutated.
        const restoreSubclassState = this.copySubclassStateFrom(otherCard);
        this._separatorIds = otherCard._separatorIds;
        this._json.flip = originalFlipData; // Restore original flip data
        // this._tags = otherCard._tags;
        this._slug = otherCard._slug;
        this._name = otherCard._name;
        this._type = otherCard._type;
        this._canBeActivated = otherCard._canBeActivated;
        this._subtype = otherCard._subtype;
        this._effectOutcomes = otherCard._effectOutcomes;
        this._flipData = originalFlipData;
        if (otherCard !== this)
            this._copyOf = otherCard;
        const previousParent = this instanceof ItemCard ? this.parentCard : null;
        if(this instanceof ItemCard)
            this.parentCard = originalState.slug;
        // Create a new effect interface
        const currentEffectInterface = this._effectInterface;
        this._effectInterface = new EffectInterface(this);
        
        // Attach effects if callback provided
        if (attachEffects) {
            this._onFlip = []; // attaching the effects adds the flip ones again
            try {
                attachEffects(this);
            } catch (e) {
                // Not a copy after all (a text that doesn't parse: Magic Marker making two results of a roll overlap):
                // the card is as it was, with its abilities.
                this._json = originalState.json;
                this._slug = originalState.slug;
                this._name = originalState.name;
                this._separatorIds = originalState.separatorIds;
                this._canBeActivated = originalState.canBeActivated;
                this._type = originalState.type;
                this._subtype = originalState.subtype;
                this._effectOutcomes = originalState.effectOutcomes;
                this._copyOf = originalState.copyOf;
                this._flipData = originalState.flipData;
                this._onFlip = originalState.onFlip;
                this.startingCountersGiven = originalState.startingCountersGiven;
                restoreSubclassState();
                this._effectInterface = currentEffectInterface;
                if (this instanceof ItemCard)
                    this.parentCard = previousParent ?? null;
                throw e;
            }
        }
        // The card has lost all its abilities: it gets the copied ones when it regains them.
        if (this._lostAbilities !== null) {
            this._lostAbilities.effectInterface = this._effectInterface;
            this._effectInterface = currentEffectInterface;
        }
        let copied = true;
        const unsubscribeCount = this._unsubscribeCount;
        // keepsOwnAbilities: the card "gains" the copied abilities and keeps its own, still subscribed (Is You). Other
        // callers may have unsubscribed them already (e.g. Isaac's soul turning each item into a D6).
        const kept = keepsOwnAbilities && !losesOwnAbilities && this._lostAbilities === null && otherCard !== this
            ? { effectInterface: originalState.effectInterface as EffectInterface, subscribed: true,
                cleaners: new Set(originalState.cleanup.filter((c: () => void) => !this._copyCleaners.has(c))) } : null;
        // A card that becomes a copy of another card doesn't have the abilities it kept as it gained others (Is You turned
        // into a D6 by Isaac's soul): they are set aside, unsubscribed, till that copy ends.
        const setAside = !keepsOwnAbilities && otherCard !== this ? this._keptAbilities.filter(k => !this.keptStillSubscribed(k)) : [];
        if (setAside.length > 0) this._keptAbilities = this._keptAbilities.filter(k => !setAside.includes(k));
        if (kept !== null) this._keptAbilities.push(kept);
        const prevIdx = this._tags.lastCopiedRestoreOriginalStateIndex;
        // Restore function
        const restoreOriginalState = (): void => {
            // console.log(`Restoring original state for ${originalState.name} ${this.globalId} after copying ${otherCard.name} ${otherCard.globalId}. Current cleanup length: ${this._cleanup.length}.`);
            // Restore original properties
            this._json = originalState.json;
            this._slug = originalState.slug;
            this._name = originalState.name;
            this._type = originalState.type;
            this._separatorIds = originalState.separatorIds;
            this._canBeActivated = originalState.canBeActivated;
            this._subtype = originalState.subtype;
            this._effectOutcomes = originalState.effectOutcomes;
            // The card may have flipped while it was a copy: it then shows the side that was not current when the copy began.
            const sideChanged = this._flipped !== originalState.flipped;
            const shownSide = sideChanged ? originalState.otherSideEffectInterface : originalState.effectInterface;
            this._flippedEffectInterface = sideChanged ? originalState.effectInterface : originalState.otherSideEffectInterface;
            if (this._lostAbilities !== null)
                this._lostAbilities.effectInterface = shownSide; // regained when the card gets its abilities back
            else
                this._effectInterface = shownSide;
            if (sideChanged) {
                this.effectOutcomes = (this._flipped ? originalState.flipData?.effectOutcome : originalState.json.effectOutcome) ?? [];
                // The flip effects wrote the side's rewards and stats into the copy's json (e.g. Anima Sola flipped to
                // The Revenant, which can be attacked): the restored json gets those of the side it shows.
                const flip = originalState.flipData;
                if (flip?.rewards !== undefined)
                    this._json.rewards = this._flipped ? flip.rewards : this._frontSide.rewards;
                if (flip?.stats !== undefined && this._frontSide.stats === undefined && this._flipped)
                    this._json.stats = flip.stats;
            }
            if (kept !== null) this._keptAbilities = this._keptAbilities.filter(k => k !== kept);
            // Unsubscribed: restore(), or the caller, subscribes them with the restored abilities.
            if (setAside.length > 0) this._keptAbilities = [...setAside, ...this._keptAbilities];
            this._copyOf = originalState.copyOf;
            this._flipData = originalState.flipData;
            this._onFlip = originalState.onFlip;
            this.startingCountersGiven = originalState.startingCountersGiven;
            restoreSubclassState();
            this._tags.lastCopiedRestoreOriginalStateIndex = prevIdx; // Restore the previous index for potential nested copies
            this._tags.restore = undefined;
            if (this._tags.restoreIndefinite === restore)
                this._tags.restoreIndefinite = undefined;
            copied = false;
            if(this instanceof ItemCard)
                this.parentCard = null;
        };
        this.pushCopyCleaner(restoreOriginalState);
        this._tags.lastCopiedRestoreOriginalStateIndex = this._cleanup.length - 1; // Store the index of the restore function in tags for potential external access
        // Cleanup anything that happened after the copy.
        const restore = (): boolean => {
            if (!copied) return false; // Already restored, or the card left play.
            // Call all cleanup functions to restore original state
            const ran = this._cleanup.slice(originalState.cleanup.length);
            // Cleaning up meanwhile: a "while" ability of the copy, checked as a cleaner emits (an Isaac-like ability restoring
            // its D6s), isn't set up again before its own cleaner takes it off (see whileConditionEffect).
            this._cleaningUp++;
            try {
                for (let i = this._cleanup.length - 1; i >= originalState.cleanup.length; i--) {
                    const cleaner = this._cleanup[i];
                    // Gone: a cleaner that ran ended the copy itself (an Isaac-like ability restoring its D6s), which ran
                    // the ones left and shortened the list.
                    if (cleaner === undefined) continue;
                    // Emptied before it runs: a cleaner that removes another one (removeCleaner) and runs it
                    // must not run one that already ran (e.g. a conditional stat modifier would be removed twice).
                    this._cleanup[i] = () => {};
                    cleaner();
                }
            } finally {
                this._cleaningUp--;
            }
            for (const cleaner of ran)
                this._copyCleaners.delete(cleaner);
            this._cleanup = this._cleanup.slice(0, originalState.cleanup.length); // Restore original cleanup array
            // The restored abilities were unsubscribed (when the card became the copy, or meanwhile, e.g. change of control):
            // subscribe them for the current controller.
            const owner = this._owner;
            const resubscribe = (losesOwnAbilities || this._unsubscribeCount !== unsubscribeCount) && owner !== undefined && owner !== "shop";
            if (resubscribe)
                this.resubscribe(() => owner);
            onCopyChange?.();
            return resubscribe;
        };

        this._tags.restore = restore;
        onCopyChange?.();
        
        // isCopy: false once restored, by restore() or by an enclosing copy's restore (nested copies), or as the card left play.
        return { originalState, restore, isCopy: (): boolean => copied };
    }

    /**
     * Copies subclass-specific identity fields from another card (used by becomesCopyOf).
     * @returns a function restoring the previous values.
     */
    protected copySubclassStateFrom(otherCard: Card): () => void {
        return () => {};
    }
}

enum InplayType { CHARGED, UNCHARGED, PASSIVE, PAID, PLAYABLE }
export class ItemCard extends Card {
  protected _inplayType: InplayType;
  protected _guppy: boolean = false;
//   Card that copies other card create child cards. 
// Parent can be set to unkown when it should not be destroyed by destruction of this card.
  protected _parentCard: string | undefined | null = undefined; 

  protected _cost: string;
    constructor(id: number, globalId: number, json: InPlayCardType) {
        super(id, globalId, json);
    this._guppy = json.guppy === true;
    this._cost = "";
    this._inplayType = InplayType.PASSIVE;
    if (json.effectOutcome !== undefined) {
      if (json.effectOutcome.join(", ").includes("[Tap Effect]")) {
        this._inplayType = InplayType.UNCHARGED;
      } else if (json.effectOutcome.join(", ").includes("[Paid Effect]")) {
        this._inplayType = InplayType.PAID;
      }
    }
  }

/**
 * @returns a the card that generated this card when it is copy of a card. Unknown when the parent is protected from destruction of the child.
 */
  get parentCard(): string | undefined | null{
    return this._parentCard
  }

  set parentCard(parent: string | undefined | null){
    this._parentCard = parent;
  }

  protected override copySubclassStateFrom(otherCard: Card): () => void {
    const restoreParent = super.copySubclassStateFrom(otherCard);
    const inplayType = this._inplayType;
    const guppy = this._guppy;
    if (otherCard instanceof ItemCard) {
      this._inplayType = otherCard._inplayType;
      this._guppy = otherCard._guppy;
    }
    return () => {
      this._inplayType = inplayType;
      this._guppy = guppy;
      restoreParent();
    };
  }

  get inPlayType(): InplayType {
    return this._inplayType;
  }
  get requiresDiceWillRoll(): boolean{
    const copiedCards: ItemCard[] = this.tags.copiedCards || [];
    return this._effectInterface.requiresDiceWillRoll || copiedCards.some(c => c.requiresDiceWillRoll);
  }
  isActiveItem(): boolean {
    return (
      this._inplayType === InplayType.CHARGED ||
      this._inplayType === InplayType.UNCHARGED
    );
  }
  getEffectTarget(effectId: number | "tap"): TargetsSelector[] {
    return this._effectInterface.getTargetSelectors(effectId);
  }
  getEffectIdAndChooseOneChoiceFromSeparatorId(id: number): { effectId: number | "tap"; choice?: SerializedChooseOne[] }
  {
    return this._effectInterface.getEffectIdAndChooseOneChoiceFromSeparatorId(id);
  }

  get cost(): string {
    return this._cost;
  }
  isEternal(): boolean {
    return this._eternal;
  }
  isGuppy(): boolean {
    return this._guppy;
  }
  async tryActivateEffect(
    targets: any[] = [],
    effectId: number | "tap" = "tap",
    differentSource: Card | undefined = undefined,
    // Player activating an item they do not control, as though they controlled it.
    activator: Entity | undefined = undefined,
  ): Promise<EffectOnStack> {
    const issuer = activator ?? this.owner;
    switch (effectId) {
      case "tap": {
        if (this._charged === false)
          throw new GameError("Cannot activate uncharged item", toSerializedTranslation("error.cannotActivateUnchargedItem"));
        // Deactivating is part of the cost (rules, Activated Abilities): a refused cost leaves this charged.
        this._charged = false;
        try {
          return await this._effectInterface.activateEffect(issuer, targets, effectId, differentSource);
        } catch (error) {
          this._charged = true;
          throw error;
        }
      }
      default:
        return this._effectInterface.activateEffect(issuer, targets, effectId, differentSource);
    }
  }
  targetStillValid(
    player: Player,
    effectId: number | "tap",
    targets: any[]
  ): boolean {
    return this._effectInterface.targetStillValid(player, effectId, targets);
  }

  override get jsonAPI(): IdentifierType {
      {
        return {
            ...super.jsonAPI,
            ...(typeof this.parentCard === "string" ? {parent: this.parentCard} : {}),
        };
      }
  }
}
// "discardNextTime" turns into "discard" after the first time the card is played.
type AfterEffectType = "discard" | "addInPlay" | "nothing" | "discardNextTime";
class LootCard extends ItemCard {
    protected _reward: CardRewards | undefined;
    protected _trinket: boolean = false;
    protected _afterEffect: AfterEffectType = "discard";
    protected _freeToPlay: boolean = false;

    constructor(id: number, globalId: number, json: LootCardType) {
        super(id, globalId, json);
        this._inplayType = InplayType.PLAYABLE;
        this._reward = json.rewards;
        this._effectInterface = new EffectInterface(this);
        this.canBeActivated = false;
        if (json.trinket) {
            this._trinket = json.trinket;
            this._inplayType = InplayType.PASSIVE;
            this._afterEffect = "addInPlay";
        }
    }

    get freeToPlay(): boolean {
        return this._freeToPlay;
    }

    set freeToPlay(value: boolean) {
        this._freeToPlay = value;
    }

    get afterEffect(): AfterEffectType {
        return this._afterEffect;
    }

    set afterEffect(value: AfterEffectType) {
        this._afterEffect = value;
    }

    resetAfterEffect(): void {
        this._afterEffect = this._trinket ? "addInPlay" : "discard";
    }

    get trinket(): boolean {
        return this._trinket;
    }

    set trinket(value: boolean) {
        this._trinket = value;
    }

    /** version: the card's zone version once played (see EffectData.itMoved). */
    onPlay(issuer: Player, targets: any[] = [], version?: number): (() => void | Promise<void>) {
        this._owner = issuer;
        // Return a resolve function that captures trinket state
        const resolveFunction = this._effectInterface.onPlay(issuer, targets, version);
        return async () => {
            return resolveFunction();
        };
    }

    getTargetSelectors(): TargetsSelector[] {
        return this._effectInterface.getTargetSelectors("tap");
    }

    /** Pays the cost to play this card, if any. Returns the targets completed by the payment. */
    payPlayCost(issuer: Player, targets: any[]): any[] | Promise<any[]> {
        return this._effectInterface.payPlayCost(issuer, targets);
    }
}

export class RoomCard extends ItemCard {
    constructor(id: number, globalId: number, json: RoomCardType) {
        super(id, globalId, json);
    }
}
class TreasureCard extends ItemCard {

    constructor(id: number, globalId: number, json: TreasureCardType) {
        super(id, globalId, json);
        this._subtype = json.subtype;
    }
}

class EternalCard extends ItemCard {
    constructor(id: number, globalId: number, json: EternalCardType) {
        super(id, globalId, json);
        this._eternal = true;
    }
}

class CharacterCard extends ItemCard {
    protected _eternalCard: string | null = null;
    protected _healthPoints: number = 0;
    protected _attackPoints: number = 0;

    constructor(id: number, globalId: number, json: CharacterCardType) {
        super(id, globalId, json);
        if(json.eternalCard) {
            this._eternalCard = json.eternalCard.slug;
        }
        if(json.stats) {
            this._healthPoints = json.stats.healthPoints || 0;
            this._attackPoints = json.stats.attackPoints || 0;
        }
        if (json.rewards && json.rewards.soul) {
            if(typeof json.rewards.soul === "number")
            {
                this._souls = json.rewards.soul;
            }
        }
        this._charged = false;
        // Not Eternal (rulebook: Eternal is a keyword of items). Characters never sit in player.inPlay, so item
        // selectors don't see them; the generic paths that could (destroy) guard CharacterCard explicitly.
    }
    /** Its stats are given to its player once: subscribing its abilities again (a copy layer, "This gains all of that
     * item's abilities") gave them a second time. */
    private _statsGiven = false;
    override onAddInPlay(issuerProvider: () => Entity): void {
        super.onAddInPlay(issuerProvider);
        if (this._statsGiven) return;
        const owner = issuerProvider();
        owner.addHealthPoints(this._healthPoints);
        owner.addAttackPoints(this._attackPoints);
        this._statsGiven = true;
        this.cleaners.push(() => {
            owner.addHealthPoints(-this._healthPoints);
            owner.addAttackPoints(-this._attackPoints);
            this._statsGiven = false;
        });
    }
    onRemoveFromPlay(): void {

    }
    get eternalCard(): string | null {
        return this._eternalCard;
    }
    get healthPoints(): number {
        return this._healthPoints;
    }
    get attackPoints(): number {
        return this._attackPoints;
    }
}
/*
* MONSTER: attackable
* BOSS: attackable that gives soul on defeat.
* EVENT: not attackable, resolve effect on encounter.
*/
enum MonsterType {MONSTER, BOSS, EVENT}
class MonsterCard extends Card {
    protected _monsterType:MonsterType;
    protected _healthPoints:number = 0;
    protected _attackPoints:number = 0;
    protected _evasion: number = 0;
    protected _reward: CardRewards;
    protected _afterEffect: "discard" | "handled" | "nothing" = "discard";
    protected _indomitable: boolean = false;

    constructor(id: number, globalId: number, json: MonsterCardType) {
        super(id, globalId, json);
        this._monsterType = MonsterType.MONSTER;
        if(["gevent", "bevent", "curse"].includes(json.subtype)) {
            this._monsterType = MonsterType.EVENT;
        }
        this._subtype = json.subtype;
        this._reward = json.rewards || {soul: 0, coin: 0, loot: 0, treasure: 0};
        // Curses handle their own placement in player.curses
        if(this.isCurse) {
            this._afterEffect = "nothing";
        }
        if(json.stats) {
            this._healthPoints = json.stats.healthPoints || 0;
            this._attackPoints = json.stats.attackPoints || 0;
            this._evasion = json.stats.evasionPoints || 0;
            this._indomitable = json.indomitable || false;
            if (json.rewards){
                if (json.rewards.soul) {
                    this._monsterType = MonsterType.BOSS;
                    if (typeof json.rewards.soul === "number") {
                        this._souls = json.rewards.soul;
                    }
                }
            }
        }
    }
    get encounterType(): MonsterType {
        return this._monsterType;
    }
    get isCurse(): boolean {
        return this.subtype === "curse";
    }
    get isEvent(): boolean {
        return this._monsterType === MonsterType.EVENT;
    }
    get indomitable(): boolean {
        return this._indomitable;
    }
    set indomitable(value: boolean) {
        this._indomitable = value;
    }
    get healthPoints(): number {
        return this._healthPoints;
    }
    get attackPoints(): number {
        return this._attackPoints;
    }
    get evasion(): number {
        return this._evasion;
    }
    get rewards(): CardRewards | undefined {
        return this._json.rewards;
    }
    /**
     * Determines what happens to the card after its effect is resolved.
     * Some cards handle their own placement after resolution.
     * For instance, curses are placed in the player's curse area and are not discarded.
     * Another example is "Delirium", that goes back into the deck 6 cards from the top.
     */
    get afterEffect(): "discard" | "nothing" | "handled"{
        return this._afterEffect;
    }
    /** Back to the default placement once a death or encounter used the current one. */
    resetAfterEffect(): void {
        this._afterEffect = this.isCurse ? "nothing" : "discard"; // Curses handle their own placement in player.curses
    }
    set afterEffect(value: "discard" | "nothing" | "handled") {
        this._afterEffect = value;
    }
    async onPlay(issuer: Player, targets: any[] = []): Promise<void>{
        return this._effectInterface.onPlay(issuer, targets)();
    }
}

class BsoulCard extends Card {
    granted: boolean = false;

    /** As the state's bonus souls show it (anywhere else, as a soul or on the stack, it is a card: jsonAPI). */
    get bonusSoulJsonAPI(): BonusSoulCard {
        return {
            ...super.jsonAPI,
            globalId: this._globalId,
            granted: this.granted,
            counters: this.counters.json ,
        };
    }
    
    constructor(id: number, globalId: number, json: BonusSoulCardType) {
        super(id, globalId, json);
        if (json.rewards && json.rewards.soul) {
            if(typeof json.rewards.soul === "number")
            {
                this._souls = json.rewards.soul;
            }
        }
    }
}
/**
 * Type mapping from Card classes to their corresponding JSON types
 */
type CardToJsonType<T extends Card> = 
    T extends LootCard ? LootCardType :
    T extends EternalCard ? EternalCardType :
    T extends CharacterCard ? CharacterCardType :
    T extends TreasureCard ? TreasureCardType :
    T extends MonsterCard ? MonsterCardType :
    T extends BsoulCard ? BonusSoulCardType :
    T extends RoomCard ? RoomCardType :
    GenericCardType;

/**
 * Creates a card instance from JSON data based on its type.
 * Overloaded signatures provide type inference based on JSON type.
 */
function createCardFromJson(id: number, globalId: number, json: LootCardType): LootCard;
function createCardFromJson(id: number, globalId: number, json: TreasureCardType): TreasureCard;
function createCardFromJson(id: number, globalId: number, json: EternalCardType): EternalCard;
function createCardFromJson(id: number, globalId: number, json: CharacterCardType): CharacterCard;
function createCardFromJson(id: number, globalId: number, json: MonsterCardType): MonsterCard;
function createCardFromJson(id: number, globalId: number, json: BonusSoulCardType): BsoulCard;
function createCardFromJson(id: number, globalId: number, json: RoomCardType): RoomCard;
function createCardFromJson(id: number, globalId: number, json: GenericCardType): Card;
function createCardFromJson(id: number, globalId: number, json: GenericCardType): Card {
    switch (json.type) {
        case "loot":
            return new LootCard(id, globalId, json);
        case "treasure":
            return new TreasureCard(id, globalId, json);
        case "eternal":
            return new EternalCard(id, globalId, json);
        case "character":
            return new CharacterCard(id, globalId, json);
        case "monster":
            return new MonsterCard(id, globalId, json);
        case "bsoul":
            return new BsoulCard(id, globalId, json);
        case "room":
            return new RoomCard(id, globalId, json);
        default:
            console.log(`Unknown card: ${json}, adding as generic Card.`);
            return new Card(id, globalId, json);
    }
}

class CardSet<T extends Card> {
    protected _set: T[];
    protected _type: string;
    constructor(type: string) {
        this._type = type
        this._set = []
    }
    addCard(json: GenericCardType, globalId: number) : void{
        this._set.push(createCardFromJson(this._set.length, globalId, json) as T);
        return;
    }
    get(id: number) : T {
        if(this._set === undefined) {
            throw new GameError(`Card set of type ${this._type} is undefined.`, toSerializedTranslation("error.cardSetTypeUndefined", {type: this._type}));
        }
        if (id < 0 || id >= this._set.length) {
            throw new GameError(`Card id ${id} is out of bounds for card set of length ${this._set.length}`, toSerializedTranslation("error.cardIdOutOfBoundsForCardSet", {id: id, value: this._set.length}));
        }
        if(typeof this._set[id] === "undefined" || this._set[id] === null) {
            throw new GameError(`Card id ${id} is undefined or null in card set of type ${this._type}.`, toSerializedTranslation("error.cardIdUndefinedInCardSet", {id: id, type: this._type}));
        }
        return this._set[id];
    }

    id(card: T) : number {
        const index = this._set.indexOf(card);
        if (index === -1) {
            throw new GameError(`Card not found in card set.`, toSerializedTranslation("error.cardNotFoundInCardSet"));
        }
        return index;
    }
    get type() : string{ 
        return this._type; }
    get length() : number{ 
        return this._set.length; }
    get cards() : T[] { 
        return this._set; 
    }
    showAllCards() : void {
        this._set.forEach((card) => {
            console.log(card);
        });
    }
}
/*
* Loads card sets from an array of json cards.
* Returns a dictionary of card sets indexed by their type.
*/
/**
 * Global ids follow the order of the cards sorted by name. Custom cards come after all official cards,
 * so that adding custom cards to a room never changes the ids of official cards.
 */
function LoadsCardSets(cards: readonly GenericCardType[]) : {nextGlobalId: number, cardSets: CardSetsCollection} {
    const sets: CardSetsCollection = {
        loot: new CardSet<LootCard>('loot'),
        treasure: new CardSet<TreasureCard>('treasure'),
        eternal: new CardSet<EternalCard>('eternal'),
        character: new CardSet<CharacterCard>('character'),
        monster: new CardSet<MonsterCard>('monster'),
        bsoul: new CardSet<BsoulCard>('bsoul'),
        room: new CardSet<RoomCard>('room'),
    };
    const json_array = cards.toSorted((a, b) =>
        Number(isCustomSlug(a.slug)) - Number(isCustomSlug(b.slug))
        || (a.name + a.slug).localeCompare(b.name + b.slug)
    );
    let globalId = 0;
    for(let index:number = 0; index < json_array.length; index++) {
        const card_json = json_array[index];
        if (typeof card_json === "undefined" || card_json === null) {
            throw new GameError(`Card id ${card_json} is undefined or null in card set.`,
                toSerializedTranslation("error.cardIdUndefinedInCardSet", {id: card_json, type: "unknown"})
            );
        }
        const type: string = String(card_json.type);
        
        switch(type) {
            case "loot":
                sets.loot.addCard(card_json, globalId++);
                break;
            case "treasure":
                sets.treasure.addCard(card_json, globalId++);
                break;
            case "eternal":
                sets.eternal.addCard(card_json, globalId++);
                break;
            case "character":
                sets.character.addCard(card_json, globalId++);
                break;
            case "monster":
                sets.monster.addCard(card_json, globalId++);
                break;
            case "bsoul":
                sets.bsoul.addCard(card_json, globalId++);
                break;
            case "room":
                sets.room.addCard(card_json, globalId++);
                break;
            default:
                throw new GameError(`Unknown card type: ${type}. Only loot, treasure, eternal, room, character, monster, bsoul, and room are allowed.`,
                    toSerializedTranslation("error.behaviorError", {error: `Unknown card type: ${type}. Only loot, treasure, eternal, room, character, monster, bsoul, and room are allowed.`})
                );
        }
    }
    return {nextGlobalId: globalId, cardSets: sets};
}

class Deck<T extends Card> {
    _type: DeckType;
    _nextId: number;
    _set: CardSet<T>
    _order: number[];
    _discard: number[];
    _game: Game;
    readonly zone: Zone = makeZone("deck", this);
    readonly discardZone: Zone = makeZone("discard", this);

    constructor(set: CardSet<T>, type: DeckType, order: number[], game: Game) {
        // Type of cards in the deck.
        this._type = type;
        // Set of all the cards that can belong to the deck.
        this._set = set;
        // reverse order of the cards ids remaining in the deck.
        this._order = order.reverse();
        this._nextId = order.length - 1;
        // Set of discarded cards of the deck.
        this._discard = [];
        this._game = game;

        order.forEach((id) => {
            this._set.get(id).zoneMarker.enter(this.zone);
        });
        // A card put elsewhere while still here is taken out (see ZoneMarker.enter). An empty deck is only refilled
        // from its discard at the next draw: the discard may be what the card is put into.
        holdZone(this.zone, card => {
            const index = this._order.indexOf((card as T).id);
            if (index < 0 || this._set.get((card as T).id) !== card) return;
            this._order.splice(index, 1);
            card.zoneMarker.leave(this.zone);
            this._game.cardHandler.ensureEffectsAttached(card as T);
        });
        holdZone(this.discardZone, card => {
            const index = this._discard.indexOf((card as T).id);
            if (index < 0 || this._set.get((card as T).id) !== card) return;
            this._discard.splice(index, 1);
            card.zoneMarker.leave(this.discardZone);
        });
    }

    get nextId(): number {
        return ++this._nextId;
    }

    get length(): number {
        return this._order.length;
    }

    shuffle(): void {
        shuffle<number>(this._game.random, this._order)
    }

    get translatedType(): SerializedTranslation {
        return toSerializedTranslation(`startStep.gameParams.decks.${this._type}`);
    }

    remove(card:T): void
    {
        assertCardMatchesDeck(this._type, card);
        const cardId = card.id;
        const setCardId = this._set.id(card);
        if(cardId !== setCardId)
        {
            throw new GameError("Card to remove does not belong to this deck's card set.",
                toSerializedTranslation("error.cardToRemoveNotInDeckCardSet")
            );
        }
        const index = this._order.indexOf(cardId);
        if(index >= 0)
        {
            this._order.splice(index, 1);
            card.zoneMarker.leave(this.zone);
        }
        else{
            const discardIndex = this._discard.indexOf(cardId);
            if(discardIndex >= 0)
            {
                this._discard.splice(discardIndex, 1);
                card.zoneMarker.leave(this.discardZone);
            }
            else{
                throw new GameError("Card to remove not found in deck or discard pile.",
                    toSerializedTranslation("error.cardToRemoveNotFoundInDeckOrDiscard")
                );
            }
        }
        this._game.cardHandler.ensureEffectsAttached(card);
    }

    draw(): T {
        return this.drawCardAt(0);
    }
    get cards(): T[] {
        return this._order.map((id) => this._set.get(id)).reverse();
    }
    /** Draws n cards. Drawing from a deck with no card left, even after shuffling its discard in, ends the game. */
    drawSeveral(n: number): T[] {
        const cards: T[] = [];
        for (let i = 0; i < n; i++) {
            cards.push(this.draw());
        }
        return cards;
    }
    /**
     * Takes the top n cards to look at or reveal ("look at the top x cards"). With fewer than n cards in the deck, the
     * discard is shuffled in under them first; with still fewer, only those are taken (the game doesn't end).
     */
    takeTopToLook(n: number): T[] {
        if (this._order.length < n) this.resetDiscard();
        const cards: T[] = [];
        for (let i = 0; i < n && this._order.length > 0; i++) {
            cards.push(this.draw());
        }
        return cards;
    }

    drawCardAt(positionFromTop: number): T {
        // The card asked for is past the end of the deck (fewer cards left than its position): shuffle the discard and
        // put it under the deck. (Not before: taking a card from deep in the deck, e.g. its bottom card, must not
        // shuffle the discard in.)
        if (this._order.length <= positionFromTop) {
            this.resetDiscard();
        }
        const posFromEnd: number = this._order.length - 1 - positionFromTop;
        // No such card even with the discard shuffled in: the game ends.
        if (posFromEnd >= this._order.length) {
            this._game.isGameOver = true;
            throw new GameError(`Cannot draw card at position ${positionFromTop} from top, deck of type ${this._type} has only ${this._order.length} cards.`,
                toSerializedTranslation("error.cannotDrawCardAtPositionFromTop", {value: positionFromTop, type: this._type, count: this._order.length})
            );
        }
        if(posFromEnd < 0 || this._order.length === 0)
        {
            this._game.isGameOver = true;
            throw new GameError(`Cannot draw card at position ${positionFromTop} from top even after resetting discard, deck of type ${this._type} has only ${this._order.length} cards.`,
                toSerializedTranslation("error.cannotDrawCardAtPositionFromTopAfterReset", {value: positionFromTop, type: this._type, count: this._order.length})
            );
        }
        const id: number = this._order[posFromEnd]!;
        if(id === undefined || id === null) {
            throw new GameError(`Card id at position ${positionFromTop} from top is undefined or null in deck of type ${this._type}.`,
                toSerializedTranslation("error.cardIdAtPositionUndefined", {value: positionFromTop, type: this._type})
            );
        }
        if(this._set === undefined) {
            throw new GameError(`Card set of type ${this._type} is undefined.`,
                toSerializedTranslation("error.cardSetTypeUndefined", {type: this._type})
            );
        }
        // console.log(`Drawing card id ${id} from deck of type ${this._type} at position from top ${positionFromTop}.`);
        const result = this._set.get(id);
        this._order.splice(posFromEnd, 1);
        result.zoneMarker.leave(this.zone);
        // "If a deck ever runs out of cards, you immediately shuffle the appropriate discard pile and make
        // that the new deck" (rules, Decks).
        if (this._order.length === 0) this.resetDiscard();
        this._game.cardHandler.ensureEffectsAttached(result);
        return result;
    }

    addTopPosition(card: T): void {
        assertCardMatchesDeck(this._type, card);
        this.addCardAtPosFromTop(card, 0);
    }

    addBottomPosition(card: T): void {
        assertCardMatchesDeck(this._type, card);
        this.addCardAtPosFromTop(card, this._order.length);
    }
    addCardAtPosFromTop(card: T, positionFromTop: number): void {
        if (card.standsFor !== undefined)
            return this._game.cardHandler.discardStandIn(card);
        assertCardMatchesDeck(this._type, card);
        card.counters.clear(); // a card in a deck isn't in play: no counters.
        if (card.inShop) card.owner = undefined;
        // Already in this deck: it moves (a card is in one place only).
        const already = card.isIn("deck", this) ? this._order.indexOf(card.id) : -1;
        if (already >= 0) this._order.splice(already, 1);
        if(positionFromTop > this._order.length)
            this.resetDiscard();
        const posFromEnd = Math.max(this._order.length - positionFromTop, 0);
        this._order.splice(posFromEnd, 0, card.id);
        card.zoneMarker.enter(this.zone);
    }
    addRandomPosition(card: T): void {
        assertCardMatchesDeck(this._type, card);
        // length + 1 positions: from the top (0) to under the bottom card (length).
        const randomIdx = Math.floor(this._game.random() * (this._order.length + 1));
        this.addCardAtPosFromTop(card, randomIdx);
    }

    addDiscardTop(card: T): void {
        if (card.standsFor !== undefined)
            return this._game.cardHandler.discardStandIn(card);
        assertCardMatchesDeck(this._type, card);
        card.counters.clear(); // a card in a discard pile isn't in play: no counters.
        if (card.inShop) card.owner = undefined;
        // A card is in one place only: discarding a card already in the discard doesn't copy it.
        if (this._discard.includes(card.id)) return;
        this._discard.push(card.id);
        card.zoneMarker.enter(this.discardZone);
    }

    getFromDiscard(card: T): boolean {
        assertCardMatchesDeck(this._type, card);
        const cardId = card.id;
        const setCardId = this._set.id(card);
        if(cardId !== setCardId)
        {
            throw new GameError("Card to get from discard does not belong to this deck's card set.",
                toSerializedTranslation("error.behaviorError", {error: "Card to get from discard does not belong to this deck's card set."})
            );
        }
        const index = this._discard.indexOf(cardId);
        if(index >= 0)
        {
            this._discard.splice(index, 1);
            card.zoneMarker.leave(this.discardZone);
            return true;
        }
        return false;
    }

    drawTopDiscard(): T | null {
        if (this._discard.length === 0) {
            return null;
        }
        const id = this._discard.pop()!;
        if (typeof id === "undefined" || id === null) {
            throw new GameError(`Card id drawn from discard pile is undefined or null in deck of type ${this._type}.`,
                toSerializedTranslation("error.drawnDiscardCardIdUndefined", {type: this._type})
            );
        }
        const result = this._set.get(id);
        result.zoneMarker.leave(this.discardZone);
        this._game.cardHandler.ensureEffectsAttached(result);
        return result;
    }

    get discard(): T[] {
        const result = []
        for (let i = this._discard.length - 1; i >= 0; i--) {
            const id = this._discard[i];
                if (typeof id !== "undefined" && id !== null) {
                    result.push(this._set.get(id));
                }
                
        }
        return result;
    }

    shuffleDiscard(): void {
        shuffle<number>(this._game.random, this._discard);
    }

    resetDiscard(): void {
        this.shuffleDiscard();
        const ids = this._discard;
        this._discard = [];
        for (const id of ids) this._set.get(id).zoneMarker.leave(this.discardZone);
        this._order = ids.concat(this._order);
        for (const id of ids) this._set.get(id).zoneMarker.enter(this.zone);
    }
    getCardFromSlug(slug: string, globalId?: number) : T|undefined {
        const res = this.getCard((card) =>
            card.slug === slug && (globalId === undefined || card.globalId === globalId)
        );
        // if( res === undefined ) {
        //     throw new GameError(
        //         globalId === undefined
        //             ? `No card with slug ${slug} found in deck of type ${this._type}.`
        //             : `No card with slug ${slug} and global id ${globalId} found in deck of type ${this._type}.`
        //     );
        // }
        return  res;
    }
    getCard(filter: (card: T) => boolean) : T|undefined {
        for (let i = 0; i < this._order.length; i++) {
            const id = this._order[i];
            if (typeof id !== "undefined" && id !== null) {
                const card = this._set.get(id);
                if (filter(card)) {
                    const positionFromTop = this._order.length - 1 - i;
                    // console.log(`Found card ${card.slug} at position from top ${positionFromTop}.`);
                    const card: T = this.drawCardAt(positionFromTop);
                    return card;
                }
            }
        }
        return undefined;
    }

    getCards(filter: (card: T) => boolean) : T[] {
        const result: T[] = [];
        for (let i = 0; i < this._order.length; i++) {
            const id = this._order[i];
            if (typeof id !== "undefined" && id !== null) {
                const card = this._set.get(id);
                if (filter(card)) {
                    const positionFromTop = this._order.length - 1 - i;
                    // console.log(`Found card ${card.slug} at position from top ${positionFromTop}.`);
                    result.push(this.drawCardAt(positionFromTop)!);
                }
            }
        }
        return result;
    }
    ////// debug //////
    displayAllCards(): void {
        this._order.forEach((id) => {
            const card = this._set.get(id);
            console.log(card?.slug);
        });
    }
    displayOrder(): void {
        console.log(this._order.reverse());
        this._order.reverse();
    }
}

export type FreeLootCard = { card: LootCard; source: Card };

class Hand {
    _cardPlayedThisTurn: LootCard[] = [];
    _hand: ZoneArray<LootCard>;
    // Cards outside the hand that can be played without using a loot play (e.g. Rusty Spoons).
    _freeCards: FreeLootCard[] = [];
    /** owner: whose hand it is (see Zone). */
    constructor(owner?: object) {
        this._hand = ZoneArray.create(makeZone("hand", owner));
    }
    /** These cards are now this hand's, in place of its own (e.g. hands passed around): each one changed zones. */
    setCards(cards: readonly LootCard[]): void {
        this._hand.splice(0);
        this._hand = ZoneArray.create(this._hand.zone, cards);
    }
    /** Takes every card out of this hand (e.g. hands passed around), in order. */
    takeAll(): LootCard[] {
        return this._hand.splice(0);
    }
    /** Whose hand it is now: its cards changed zones. */
    setOwner(owner: object): void {
        this._hand = ZoneArray.create(makeZone("hand", owner), this._hand.splice(0));
    }
    get length(): number {
        return this._hand.length;
    }
    get cards(): readonly LootCard[] {
        return this._hand;
    }
    get freeCards(): FreeLootCard[] {
        return this._freeCards;
    }
    /** Hand cards followed by free cards; indices >= length are free cards. */
    get playableCards(): LootCard[] {
        return [...this._hand, ...this._freeCards.map(f => f.card)];
    }
    isFree(card: LootCard): boolean {
        return this._freeCards.some(f => f.card === card);
    }
    /** Grants a free play of a card; returns a cleanup that revokes it. */
    addFreeCard(card: LootCard, source: Card): () => void {
        this._freeCards.push({ card, source });
        return () => { this.removeFreeCard(card); };
    }
    removeFreeCard(card: LootCard, playIt: boolean = false): boolean {
        const index = this._freeCards.findIndex(f => f.card === card);
        if(index < 0)
            return false;
        this._freeCards.splice(index, 1);
        if(playIt)
            this._cardPlayedThisTurn.push(card);
        return true;
    }
    addToHand(card: LootCard): void {
        if (card.type !== "loot") {
            print("Error, hand should only contain loot cards.")
            throw new GameError("Hand can only contain loot cards.",
                toSerializedTranslation("error.behaviorError", {error: "Hand can only contain loot cards."})
            );
        }
        this._hand.push(card);
    }
    moveCardToPos(from: number, to: number): void {
        this._hand.move(from, to);
    }
    removeFromHandByPos(pos: number) : LootCard {
        const card: LootCard = this._hand[pos]!;
        this._hand.splice(pos, 1);
        return card;
    }
    removeCard(target: LootCard, playIt: boolean): boolean{
        const index = this._hand.indexOf(target);
        if(index >= 0)
        {
            const card = this.removeFromHandByPos(index);
            if(playIt)
                this._cardPlayedThisTurn.push(card);
            return true;
        }
        return false;
    }

    /**
     * A play refused once the card was taken (its cost couldn't be paid after all): the card is back where it was, in the
     * hand at that position or as a free card, and not played this turn.
     */
    unplay(card: LootCard, from: { position: number } | { free: FreeLootCard }): void {
        const played = this._cardPlayedThisTurn.lastIndexOf(card);
        if (played >= 0) this._cardPlayedThisTurn.splice(played, 1);
        if ("free" in from) this._freeCards.push(from.free);
        else this._hand.splice(Math.min(from.position, this._hand.length), 0, card);
    }

    newTurn(){
        this._cardPlayedThisTurn = [];
    }
    
    playedThisTurn(): Card[]{
        return this._cardPlayedThisTurn;
    }
}

export function isDeckType(value: string): value is DeckType {
    return ['loot', 'treasure', 'eternal', 'character', 'monster', 'bsoul', 'room'].includes(value);
}

export function assertCardMatchesDeck<T extends DeckType>(
    deckName: T,
    card: Card
): asserts card is DeckTypeToCardType[T] {
    if (card === undefined || card.type !== deckName) {
        throw new GameError(`Card type ${card?.type} doesn't match deck ${deckName}`,
            toSerializedTranslation("error.cardTypeDoesNotMatchDeck", {cardType: card?.type || "undefined", deckType: toSerializedTranslation(`startStep.gameParams.decks.${deckName as DeckName}`)})
        );
    }
}

function createEmptyDecksCollection(game: Game): DecksCollection {
    const emptyCardSets = {
        loot: new CardSet<LootCard>('loot'),
        treasure: new CardSet<TreasureCard>('treasure'),
        eternal: new CardSet<EternalCard>('eternal'),
        character: new CardSet<CharacterCard>('character'),
        monster: new CardSet<MonsterCard>('monster'),
        bsoul: new CardSet<BsoulCard>('bsoul'),
        room: new CardSet<RoomCard>('room')
    };
    return {
        loot: new Deck(emptyCardSets.loot, 'loot', [], game),
        treasure: new Deck(emptyCardSets.treasure, 'treasure', [], game),
        eternal: new Deck(emptyCardSets.eternal, 'eternal', [], game),
        character: new Deck(emptyCardSets.character, 'character', [], game),
        monster: new Deck(emptyCardSets.monster, 'monster', [], game),
        bsoul: new Deck(emptyCardSets.bsoul, 'bsoul', [], game),
        room: new Deck(emptyCardSets.room, 'room', [], game)
    };
}

// Module-level cache for getCardsByCopy results - avoids recomputing across game instances
const cardSetCopyCache = new WeakMap<CardSet<any>, any[][]>();

function getCardsByCopy<T extends Card>(set: CardSet<T>): T[][] {
    // Return cached result if available
    if (cardSetCopyCache.has(set)) {
        return cardSetCopyCache.get(set)!;
    }
    const copies: T[][] = [];
     for (let i = 0; i < set.length; i++) {
        const card = set.get(i);
        const copyIndex = copies.findIndex((copyGroup) => copyGroup[0]!.isSameCard(card));
        if (copyIndex === -1) {
            copies.push([card]);
        } else {
            copies[copyIndex]!.push(card);
        }
    }
    // Cache the result for future calls with the same CardSet
    cardSetCopyCache.set(set, copies);
    return copies;
}
function LoadDecks(json_array: readonly GenericCardType[], numPlayers: number, parameters: GameParameters, game: Game) : DecksCollection {
    // Create fresh CardSets from JSON to ensure independent card instances
    let {nextGlobalId, cardSets: decks_cardSets} = LoadsCardSets(json_array);
    
    const decks = {} as DecksCollection;
    const cardTypes: (keyof CardSetsCollection)[] = ['loot', 'treasure', 'eternal', 'character', 'monster', 'bsoul', 'room'];
    for (const type of cardTypes) {
        const set = decks_cardSets[type] as CardSet<any>;
        if (set.length === 0) {
            continue;
        }
        
        const range = [];
        if(type === 'eternal')
            for (let i = 0; i < set.length; i++) {
                range.push(i);
            }
        else
        {
            // Characters are not grouped by copy, to match their parameters (one per visual).
            const copies = type === 'character'
                ? (decks_cardSets[type] as CardSet<Card>).cards.map(card => [card])
                : getCardsByCopy<Card>(decks_cardSets[type] as CardSet<Card>);
            const paramType = type as 'character' | 'loot' | 'treasure' | 'monster' | 'bsoul' | 'room';
            const paramCards = parameters[paramType].json(); // Cache to avoid repeated calls
            
            // Build slug→copies Map for O(1) lookup instead of O(n) search
            const slugToCopies = new Map<string, Card[]>();
            for (const copyGroup of copies) {
                if (copyGroup.length > 0) {
                    slugToCopies.set(copyGroup[0]!.slug, copyGroup);
                }
            }
            
            for (const cardParam of paramCards) {
                const copyGroup = slugToCopies.get(cardParam.slug);
                if (copyGroup === undefined) {
                    throw new GameError(`Card with slug ${cardParam.slug} not found in card set of type ${type}.`,
                        toSerializedTranslation("error.cardSlugNotFoundInCardSet", {slug: cardParam.slug, type: type})
                    );
                }
                let next_set_id = 0;
                let createCopy = false;
                for(let counter = 0; counter < cardParam.count; counter++) {
                    let nextId = copyGroup[next_set_id]!.id;
                    if (createCopy) {
                        nextId = decks_cardSets[type]!.length;
                        decks_cardSets[type]!.cards.push(createCardFromJson(nextId, nextGlobalId++, copyGroup[next_set_id]!.json) as any);
                    }
                    range.push(nextId);
                    next_set_id = (next_set_id + 1) % copyGroup.length;
                    if(next_set_id === 0)
                        createCopy = true;
                }
            }
        }
        shuffle<number>(game.random, range);
        (decks as any)[type] = new Deck(set, type, range, game);
    }
    
    return decks;
}

function isSameSlug(slug: string, card: Card) : boolean   
{
    return card.slug === slug;
}

function randomCardFromSet<T extends Card>(set: CardSet<T>, random: () => number) : T {
    const randomIndex = Math.floor(random() * set.length);
    const card = set.get(randomIndex);
    if (card === undefined) {
    throw new GameError(`Card id ${randomIndex} is out of bounds for card set of length ${set.length}`,
        toSerializedTranslation("error.cardIdOutOfBoundsForCardSet", {id: randomIndex, value: set.length})
    );
    }
    return card;
}
export class Counter
{
    private _type: CounterType;
    private _value: number;

    constructor(type: CounterType, initialValue: number)
    {
        this._type = type;
        this._value = initialValue;
    }

    get value(): number{
        return this._value;
    }
    get hasCounter(): boolean{
        return this.value > 0;
    }
    
    get type(): CounterType{
        return this._type;
    }

    addToValue(toAdd: number): void
    {
        // A count is a whole number: anything else (an amount an effect couldn't find) adds nothing.
        if (!Number.isInteger(toAdd)) return;
        this._value = Math.max(0, this._value + toAdd);
    }

    resetValue(): void
    {
        this._value = 0;
    }   
}

export class CounterHandler{
    private counters: Map<CounterType, Counter> = new Map();
    constructor(){}
    get counterOwned(): CounterType[]{
        const res: CounterType[] = [];
        this.counters.forEach((value, key) => {if(value.value > 0) res.push(key)});
        return res;
    }
    getCounter(type: CounterType): Counter{
        if(this.counters.get(type) === undefined)
            this.counters.set(type, new Counter(type, 0));
        return this.counters.get(type)!;
    }
    value(type: CounterType): number{
        return this.counters.get(type)?.value ?? 0;
    }
    isDefined(type: CounterType): boolean{
        return this.counters.get(type) !== undefined;
    }
    getIfDefined(type: CounterType): number | undefined{
        return this.isDefined(type) ? this.value(type) : undefined;
    }
    addToCounter(toAdd: number, type: CounterType): void
    {
        const counter = this.getCounter(type);
        counter.addToValue(toAdd);
    }
    reset(type: CounterType): void{
        this.getCounter(type).resetValue();
    }
    hasCounter(type: CounterType): boolean{
        return this.counters.get(type)?.hasCounter ?? false;
    }
    /** Removes every counter, without emitting counter events. */
    clear(): void{
        this.counters.clear();
    }

    get json(): SerializedCounter[] | undefined{
        const arr: SerializedCounter[] = this.counterOwned.map(t => {
            return {
                type: t,
                value: this.getIfDefined(t)!,
            }});
        if(arr.length > 0)
            return arr;
        return undefined;
    }

}

export { EffectData } from './types/cardTypes';
export type { CardSetsCollection, DecksCollection, DeckType, DeckTypeToCardType, EffectFunction, EffectType, TargetsSelector } from './types/cardTypes';
export { BsoulCard, Card, CardSet, CharacterCard, createCardFromJson, createEmptyDecksCollection, Deck, EternalCard, Hand, InplayType, isSameSlug, LoadDecks, LoadsCardSets, LootCard, MonsterCard, MonsterType, randomCardFromSet, TreasureCard as TreasureCard };

