import type { StackReorderingInfo as ApiStackReorderingInfo, DamageDealerType, DamageOnStackJson, DeathOnStackJson, DiceRollJson, DiceWillRollJson, StackElementJson, LootStepJson, EffectOnStackJson, LootCardOnStackJson, VisualEffectBox, EndOfTurnJson } from "@/shared/api";
import type { DamageDealer, Entity } from "./entities/entity";
import { type Game } from "./game";
import { GameError } from "@/models/GameError";
import { EffectData, LootCard, Card, type EffectFunction, MonsterCard } from "./cards";
import { Player } from "./entities/player";
import { TargetBuilder } from "./targetBuilder";
import { trueEffect } from "./effects/activeEffect";
import { toSerializedTranslation } from "@/utils/translation";
import { apiBox } from "@/utils/apiBox";
import type { DamageSource } from "./handlers/entityHandler";
import type { Effect } from "./effects/effects";
import type { Replacement } from "./types/eventTypes";
import { makeZone, type Zone } from "./zones";

interface StackElementJsonBase {
  id: number;
  reordering?: StackReorderingInfo;
}

export abstract class StackElement {
  private _stackId: number = -1;
  private _reordering: StackReorderingInfo | null = null;
  
  set stackId(id: number) {
    this._stackId = id;
  }

  get stackId(): number {
    return this._stackId;
  }

  set reordering(info: StackReorderingInfo | null) {
    this._reordering = info;
  }

  get reordering(): StackReorderingInfo | null {
    return this._reordering;
  }

  get isReorderable(): boolean {
    return this._reordering !== null;
  }

  protected get baseJson(): StackElementJsonBase {
    return {
      id: this.stackId,
      ...(this.reordering ? { reordering: this.reordering } : {}),
    };
  }

  private static readonly _serializingTargets = new Set<StackElement>();
  /**
   * The targets, as sent. A stack element sent as the target of another one is sent without its own targets: they
   * can lead back to that one ("Roll 2 times- 1-2: Subtract 2 from a roll.": each roll can target the other), and
   * abilities targeting abilities ("Each time a monster or player dies, cancel the triggered ability of a monster or
   * non-eternal item.") nested each one in the next: the state grew with each, and checking it took minutes.
   */
  protected targetsJson(targets: readonly unknown[]): ReturnType<typeof TargetBuilder.convertToSelectionItems> {
    if (StackElement._serializingTargets.size > 0) return [];
    StackElement._serializingTargets.add(this);
    try {
      return TargetBuilder.convertToSelectionItems(targets.filter(s => typeof s !== "string") as any[]);
    } finally {
      StackElement._serializingTargets.delete(this);
    }
  }

  abstract get json(): StackElementJson;
  abstract get debugLogs(): string;

  abstract onResolve(): Promise<void | boolean>;
  onCancel(game: Game): void{
    return;
  }
}

export type StackReorderingInfo = ApiStackReorderingInfo;

export class AttackRollData {
  damageDealtAdditional: number;
  damageDealtMultiplier: number;
  damageReceivedAdditional: number;
  damageReceivedMultiplier: number;
  /** Points to the target's current DC, so DC changes made in response to the roll apply. */
  private readonly _dc: () => number;
  /** Modifiers applying to this roll only (e.g. "your first attack roll gets -1 DC"). */
  evasionModifier: number = 0;
  target: Entity;
  /** Roll values that miss regardless of the DC (e.g. "attack rolls of 1 count as a miss"). */
  forcedMisses: Set<number> = new Set();
  /** Roll values that hit regardless of the DC (e.g. "attack rolls of 1 against this count as a hit"). */
  forcedHits: Set<number> = new Set();
  
  constructor(
    damageDealtAdditional: number,
    damageDealtMultiplier: number,
    damageReceivedAdditional: number,
    damageReceivedMultiplier: number,
    dc: number | (() => number),
    target: Entity
  ) {
    this.damageDealtAdditional = damageDealtAdditional;
    this.damageDealtMultiplier = damageDealtMultiplier;
    this.damageReceivedAdditional = damageReceivedAdditional;
    this.damageReceivedMultiplier = damageReceivedMultiplier;
    this._dc = typeof dc === "number" ? () => dc : dc;
    this.target = target;
  }

  /** A roll's evasion stays between 1 and 6 (rules, Attacking), per-roll modifiers included. */
  get evasion(): number {
    return Math.max(1, Math.min(6, this._dc() + this.evasionModifier));
  }

  /** Roll values that miss, computed from the current DC so DC changes made in response to the roll apply. */
  get missingValues(): number[] {
    return [1, 2, 3, 4, 5, 6].filter(v => this.forcedMisses.has(v) || (!this.forcedHits.has(v) && v < this.evasion));
  }
}

export class DiceWillRoll extends StackElement {
  private _onResolve: () => void;
  private _roll: DiceRoll;

  constructor(roll: DiceRoll, onResolve: () => void){
    super();
    this._onResolve = onResolve;
    this._roll = roll;
  }

  get diceRoll(){
    return this._roll;
  }

  get issuer(){
    return this.diceRoll.issuer;
  }

  get attackRoll(){
    return this.diceRoll.attackRoll;
  }

  get card(){
    return this.diceRoll.attackRoll ? this.diceRoll.attackData?.target.card! : this.diceRoll.card!;
  }

  get visualEffectBox(){
    return this.diceRoll.completeVisualEffectBox;
  }

  override get json(): DiceWillRollJson {
    return { 
      ...super.baseJson,
      type: "diceWillRoll",
      issuer: this.issuer.json, 
      card: this.card.jsonAPI,
      attackRoll: this.attackRoll,
      visualEffectBox: apiBox(this.visualEffectBox),
    }
  }

  override onCancel(game: Game): void {
    return this.diceRoll.onCancel(game);
  }

  override get debugLogs(): string {
    return `${this.attackRoll ? "Attack" : "Dice"} Roll (Issuer: ${this.issuer.id}, Card: ${this.card ? this.card.name : "N/A"}`;
  }

  override async onResolve(): Promise<void | boolean> {
    return this._onResolve();
  }
}
export class DiceRoll extends StackElement {
  private _value: number;
  private _issuer: Player;
  private _effectIssuer: Entity | null = null;
  private _attackRoll: boolean;
  private _fizzled: boolean = false;
  private _effect: EffectFunction[] | EffectFunction | null = null;
  private _card: Card | null = null;
  private _visualEffectBox: VisualEffectBox | null = null;
  private _targets: any[] = [];
  private _random: () => number;
  private _readyToResolve: boolean = false;
  private _attackRollData: AttackRollData | null = null;

  constructor(random: () => number, issuer: Player, data: Card | AttackRollData) {
    super();
    this._random = random;
    this._issuer = issuer;
    if(data instanceof AttackRollData) {
      this._attackRoll = true;
      this._attackRollData = data;
    } else {
      this._attackRoll = false;
      this._card = data as Card;
      this._eventEncounter = this._card.tags.eventEncounter;
      this._visualEffectBox = data.visualEffectBoxFromDescription("roll-");
    }
    this._value = this.roll();
  }
  get data(): Card | AttackRollData {
    return this._attackRoll ? this._attackRollData! : this._card!;
  }
  get attackData(): AttackRollData | null {
    return this._attackRollData;
  }
  /**
   * This function returns the box for the roll, including effects for each results.
   */
  get completeVisualEffectBox(){
    return this._visualEffectBox;
  }

  /** The encounter of the event card this roll was made for (see EffectOnStack._eventEncounter). */
  private _eventEncounter: unknown = undefined;

  override onCancel(game: Game): void {
    if(this.card)
      game.cardHandler.discardCancelledEvent(this.card, this._eventEncounter);
  }

  get additionalDamageDealt(): number {
    if(!this._attackRollData) throw new GameError("No attack roll data available.", toSerializedTranslation("error.behaviorError", { error: "No attack roll data available." }));
    return this._attackRollData?.damageDealtAdditional ?? 0;
  }
  set additionalDamageDealt(value: number) {
    if(!this._attackRollData) throw new GameError("No attack roll data available.", toSerializedTranslation("error.behaviorError", { error: "No attack roll data available." }));
    this._attackRollData!.damageDealtAdditional = value;
  }
  get damageDealtMultiplier(): number {
    if(!this._attackRollData) throw new GameError("No attack roll data available.", toSerializedTranslation("error.behaviorError", { error: "No attack roll data available." }));
    return this._attackRollData!.damageDealtMultiplier;
  }
  set damageDealtMultiplier(value: number) {
    if(!this._attackRollData) throw new GameError("No attack roll data available.", toSerializedTranslation("error.behaviorError", { error: "No attack roll data available." }));
    this._attackRollData!.damageDealtMultiplier = value;
  }
  get additionalDamageReceived(): number {
    if(!this._attackRollData) throw new GameError("No attack roll data available.", toSerializedTranslation("error.behaviorError", { error: "No attack roll data available." }));
    return this._attackRollData!.damageReceivedAdditional;
  }
  set additionalDamageReceived(value: number) {
    if(!this._attackRollData) throw new GameError("No attack roll data available.", toSerializedTranslation("error.behaviorError", { error: "No attack roll data available." }));
    this._attackRollData!.damageReceivedAdditional = value;
  }
  get damageReceivedMultiplier(): number {
    if(!this._attackRollData) throw new GameError("No attack roll data available.", toSerializedTranslation("error.behaviorError", { error: "No attack roll data available." }));
    return this._attackRollData!.damageReceivedMultiplier;
  }
  set damageReceivedMultiplier(value: number) {
    if(!this._attackRollData) throw new GameError("No attack roll data available.", toSerializedTranslation("error.behaviorError", { error: "No attack roll data available." }));
    this._attackRollData!.damageReceivedMultiplier = value;
  }
  get evasion(): number {
    if(!this._attackRollData) throw new GameError("No attack roll data available.", toSerializedTranslation("error.behaviorError", { error: "No attack roll data available." }));
    return this._attackRollData!.evasion;
  }
  // set evasion(value: number) {
  //   if(!this._attackRollData) throw new GameError("No attack roll data available.", toSerializedTranslation("error.behaviorError", { error: "No attack roll data available." }));
  //   this._attackRollData!.evasionModifier += value - this._attackRollData!.evasion;
  // }
  additionalEvasionModifier(value: number) {
    if(!this._attackRollData) throw new GameError("No attack roll data available.", toSerializedTranslation("error.behaviorError", { error: "No attack roll data available." }));
    this._attackRollData!.evasionModifier += value;
  }
  get attackTarget(): Entity {
    if(!this._attackRollData) throw new GameError("No attack roll data available.", toSerializedTranslation("error.behaviorError", { error: "No attack roll data available." }));
    return this._attackRollData!.target;
  }

  set targets(targets: any[]) {
    this._targets = targets;
  }

  get attackRoll(): boolean {
    return this._attackRoll;
  }
  get fizzled(): boolean {
    return this._fizzled;
  }
  set fizzled(value: boolean){
    this._fizzled = value;
  }
  
  get issuer(): Player {
    return this._issuer;
  }
  get value(): number {
    return this._value;
  }
  set value(v: number) {
    const prev = this._value;
    this._value = Math.max(1, Math.min(6, v));
    // if (prev !== this._value)
    this.readyToResolve = false;
  }
  get card(): Card | null {
    return this._card;
  }

  get readyToResolve(): boolean {
    return this._readyToResolve;
  }

  set readyToResolve(value: boolean) {
    this._readyToResolve = value;
  }

  add(modifier: number): void {
    if(modifier < 0){
      throw new GameError("Modifier must be positive", toSerializedTranslation("error.modifierMustBePositive"));
    }
    this.value = this.value + modifier;
  }
  subtract(modifier: number): void {
    if (modifier < 0 || typeof modifier !== "number") {
      throw new GameError("Modifier must be positive", toSerializedTranslation("error.modifierMustBePositive"));
    }
    this.value = this.value - modifier;
  }
  override get json(): DiceRollJson {
    return { 
      type: "diceRoll",
      diceRoll: this.value, 
      issuer: this.issuer.json, 
      card: !this._attackRoll ? this._card!.jsonAPI : undefined,
      visualEffectBox: apiBox(this.obtainVisualBox()),
      targets: !this._attackRoll ? this.targetsJson(this._targets) : undefined,
      ...super.baseJson,
      modifier: (this._attackRoll ? this._issuer.attackDiceModifier : 0) + this._issuer.diceModifier,
    }
  }

  /**
   * provide the visual effect box associated with this dice roll.
   */
  private obtainVisualBox(): VisualEffectBox | undefined {
    if(!this.card)
      return undefined;
    if(!this._visualEffectBox)
      return undefined;
    if(this._effect instanceof Array === false && this._effect !== null)
      return this._visualEffectBox;
    if(!this._effect || this._effect.length !== 6)
      return undefined;
    if(this._effect[this.value - 1]!.name === "trueEffect")
      return undefined;
    const range = this._visualEffectBox.endIndex - this._visualEffectBox.startIndex + 1;
    if(range === 1)
      return this._visualEffectBox;
    const step = this._effect.reduce((acc, cur, idx, arr) => acc + (arr[idx]!.name !== "trueEffect" ? 1 : 0), 0) / range;
    const boxIndex = Math.floor((this.value - 1) / step);
    return {startIndex: this._visualEffectBox.startIndex + boxIndex, endIndex: this._visualEffectBox.startIndex + boxIndex};
  }

  override get debugLogs(): string {
    return `${this.attackRoll ? "Attack" : "Dice"} Roll: ${this.value} (Issuer: ${this.issuer.id}, Card: ${this._card ? this._card.name : "N/A"}, Targets: ${!this._attackRoll ? TargetBuilder.convertToSelectionItems(this._targets) : "N/A"}, Modifier: ${(this._attackRoll ? this._issuer.attackDiceModifier : 0) + this._issuer.diceModifier})`;
  }
  
  roll(): number {
    const old = this._value;
    this.value = Math.floor(this._random() * 6) + 1;
    return this._value;
  }
  override toString(): string {
    return JSON.stringify(this.json);
  }
  get effect(): EffectFunction[] | EffectFunction | null {
    return this._effect;
  }
  /**
   * Modify the random function used for this dice roll (for testing purposes only)
   */
  _TEST_setRandom(random: () => number): void {
    this._random = random;
  }
  attachEffect(effect: EffectFunction[] | EffectFunction, card: Card, targets: any[]=[], effectIssuer: Entity | null = null): void {
    if(effect instanceof Array && effect.length != 6)
      throw new GameError("Effect must have 6 outcomes, one for each dice face.", toSerializedTranslation("error.behaviorError", { error: "Effect must have 6 outcomes, one for each dice face." }));
    this._effect = effect;
    this._card = card;
    this._eventEncounter = card.tags.eventEncounter;
    this._targets = targets;
    this._effectIssuer = effectIssuer;
  }
  async onResolve(): Promise<void> {
    if(this.attackRoll)
      if(this._issuer.isDead || this._targets.length === 0 || this._targets[0].isDead)
      {
        this.fizzled = true;
        return; // No effect if attacker or target is dead
      }
    this.value += (this._attackRoll ? this._issuer.attackDiceModifier : 0) + this._issuer.diceModifier;
    if ((this._effect instanceof Array && this._effect.length === 6) || this._effect instanceof Function) {
      const effectIssuer = this._effectIssuer ?? this._issuer;
      // For attack rolls, prepend the dice roll itself to targets so effects can use it as the damage source
      const targetsWithDiceRoll = this._attackRoll ? [this, ...this._targets] : this._targets;
      const effect = this._effect instanceof Array ? this._effect[this._value - 1]! : this._effect;
      await effect(new EffectData(this._card!, () => effectIssuer, targetsWithDiceRoll, this._visualEffectBox === null ? undefined : this._visualEffectBox, this));
    }
  }
}

/**
 * JSON of who deals damage or kills. The game ("X takes damage", "X dies") is shown with the identity of the card
 * whose ability it is (e.g. XVI The Tower).
 */
function dealerJson(dealer: DamageDealer, source: DamageSource): DamageDealerType {
  if (dealer !== "game") return dealer.json;
  const card = source.card;
  return {
    type: "game",
    color: "#808080",
    nameKey: card?.nameKey ?? toSerializedTranslation("common.content", { content: "Game" }),
    slug: card?.slug ?? "game",
    globalId: card?.globalId ?? -1,
    orientation: card?.type === "room" ? "landscape" : "portrait",
  };
}

/** Name of who deals damage or kills, for the logs. */
function dealerName(dealer: DamageDealer): string {
  return dealer === "game" ? "The game" : dealer.id;
}

export class DamageOnStack extends StackElement {

  from: DamageDealer;
  receiver: Entity;
  damage: number[];
  _source: DamageSource;
  _targets: any[] = [];
  _effect: EffectFunction | null = null;
  /** Who the attached effect belongs to, if not the dealer (e.g. the game deals "take x damage and gain x¢"). */
  effectIssuer: Entity | null = null;
  game: Game;
  /** Combat damage (from an attack roll): "deals combat damage" abilities trigger when it is dealt, as it resolves. */
  combat: boolean = false;

  constructor(
    from: DamageDealer,
    receiver: Entity,
    damage: number[],
    source: DamageSource,
    game: Game
  ) {
    super();
    this.receiver = receiver;
    this.from = from;
    this.damage = damage;
    this._source = source;
    this.game = game;
  }
  attachEffect(effect: EffectFunction, source: DamageSource, targets: any[] = []): void {
    this._effect = effect;
    this._source = source;
    this._targets = targets;
  }

  async onResolve(): Promise<void> {
    if(this._effect) {
      const card = this._source.card!;
      const from = this.effectIssuer ?? this.from;
      if(from instanceof Player === false)
        throw new GameError("Damage effect issuer is not a player", toSerializedTranslation("error.behaviorError", { error: "Damage effect issuer is not a player" }));
      await this._effect(new EffectData(card, () => from, [this, this._targets]));
    }
  }
  override get json(): DamageOnStackJson {
    const sourceName = this._source instanceof DiceRoll ? this._source.json : this._source.card.jsonAPI;
    // No box: undefined, not null (the state's schema; e.g. damage dealt by a card's whole text).
    const box = this._source instanceof DiceRoll ? undefined : apiBox(this._source.visualEffectBox);
    return {
      type: "damage",
      from: dealerJson(this.from, this._source),
      receiver: this.receiver.json, 
      damage: this.damage[0]!, 
      source: sourceName,
      visualEffectBox: box,
      ...super.baseJson,
    };
  }
  override get debugLogs(): string {
    return `${dealerName(this.from)} deals ${this.damage[0]} damage to ${this.receiver.id} (${this.receiver.currentHealthPoints})HP with source ${this._source instanceof DiceRoll ? "Dice Roll" : this._source.card.name} (Targets: ${TargetBuilder.convertToSelectionItems(this._targets)})`;
  }
};

export class DeathOnStack extends StackElement {

  receiver: Entity;
  from: DamageDealer;
  source: DamageSource; 
  game: Game;

  constructor(
    receiver: Entity,
    from: DamageDealer,
    source: DamageSource,
    game: Game
  ) {
    super();
    this.receiver = receiver;
    this.from = from;
    this.source = source;
    this.game = game;
  }
  async onResolve(): Promise<void> {
    await this.game.entityHandler.resolveDeath(this.receiver, this.from, this.source);
  }
  /** A cancelled death leaves the entity alive with 1 HP. */
  override onCancel(game: Game): void {
    if (!this.receiver.isDead)
      this.receiver.undoDeath();
  }

  override get json(): DeathOnStackJson {
    const sourceName = this.source instanceof DiceRoll ? this.source.json : this.source.card.jsonAPI;
    const box = this.source instanceof DiceRoll ? undefined : apiBox(this.source.visualEffectBox);
    this.receiver.json;
    return {
      type: "death",
      receiver: this.receiver.json,
      from: dealerJson(this.from, this.source),
      source: sourceName,
      visualEffectBox: box,
      ...super.baseJson,
    };
  }
  override get debugLogs(): string {
    const sourceName = this.source instanceof DiceRoll ? "Dice Roll" : this.source.card.name;
    return `${dealerName(this.from)} kills ${this.receiver.id} with source ${sourceName}`;
  }
};

export class LootStepOnStack extends StackElement {
  
  _player: Player
  _nbLoots: number;
  game: Game;
  private _turnId: number;
  
  constructor(player: Player, nbLoots: number, game: Game) {
    super();
    this._player = player;
    this._nbLoots = nbLoots;
    this.game = game;
    this._turnId = game.turnHandler.turnId;
  }
  /** Cancelling the loot step cancels its loot, not the loot plays of the turn. */
  override onCancel(game: Game): void {
    game.scheduleWhenStackEmpty(() => {
      if (game.turnStructureProceeds(this._turnId))
        game.grantTurnLootPlays(this.player);
    });
  }
  override get json(): LootStepJson {
    return {
      type: "lootStep",
      player: this.player.json,
      nbLoots: this.nbLoots,
      ...super.baseJson,
    };
  }
  override get debugLogs(): string {
    return `LootStep: ${this.player.id} loots ${this.nbLoots} card(s)`;
  }
  override async onResolve(): Promise<void> {
    const ids = this.game.stack.currentStackIds;
    this.game.emit("on:loot:step", { eventIssuer: this.player, lootStep: this });
    await this.game.executeWhenStackSubset(ids, async () => {
      if (this.game.stack.peek() !== this)
        return; // cancelled as the turn ended
      this.game.stack.resolve();
      this.game.addToHistory(this.json);
      this.game.lootStep(this.player, this.nbLoots);
      await this.game.resolveCallbacks();
    }, false);
  }
  get nbLoots(){
    return this._nbLoots;
  }
  set nbLoots(value: number){
    this._nbLoots = value;
  }
  get player(){
    return this._player;
  }
  set player(newPlayer: Player){
    this._player = newPlayer;
  }
}

export class EndOfTurnOnStack extends StackElement {
  
  player: Player
  game: Game;
  
  constructor(player: Player, game: Game) {
    super();
    this.player = player;
    this.game = game;
  }
  override get json(): EndOfTurnJson {
    return {
      type: "endOfTurn",
      player: this.player.json,
      ...super.baseJson,
    };
  }
  override get debugLogs(): string {
    return `EndOfTurn: ${this.player.id} ends their turn`;
  }
  /** End phase steps 2 (hand size) and 3 (room), once the end-of-turn triggers resolved (rules, Turn Structure). */
  override async onResolve(): Promise<void> {
    await this.game.verifyHandSize(this.player);
    await this.game.handleRoomChange();
    await this.game.resolveCallbacks();
  }
}

export class LootCardEffect extends StackElement {
    private _card: LootCard;
    private _targets: any[];
    private _issuer: Player;
    /** The card's zone version once played (see EffectData.itMoved). */
    private _version: number;
    /** Where the card is while it is being played (see Zone): put elsewhere meanwhile, it is no longer there. */
    readonly zone: Zone = makeZone("stack", this);

    /** The card, taken out of the zone it was in (a hand, the loot deck), is put on the stack. */
    constructor(issuer: Player, card: LootCard, targets: any[]) {
        super();
        this._card = card;
        this._targets = targets;
        this._issuer = issuer;
        card.zoneMarker.enter(this.zone);
        this._version = card.zoneVersion;
    }

    get card(): LootCard {
        return this._card;
    }

    get issuer(): Player {
        return this._issuer;
    }

    async onResolve(): Promise<void> {
        await this._card.onPlay(this.issuer, this.targets, this._version)();
    }
    override onCancel(game: Game): void {
      if (this._card.canBeDiscarded)
        game.decks.loot.addDiscardTop(this._card);
      this.leaveStack(); // a copy (not discarded) is in no zone
    }
    /** Resolved or cancelled: the card leaves the stack, if it is still there (nowhere, unless put somewhere since). */
    leaveStack(): void {
      this._card.zoneMarker.leave(this.zone);
    }
    get visualEffectBox(): VisualEffectBox | undefined{
      if(typeof this.targets[0] === "string")
        return this.card.visualEffectBoxFromDescription(this.targets[0]);
      return this.card.getEffectRange(0)[0];
    }
    override get json(): LootCardOnStackJson {
        return {
            type: "LootCardEffect",
            card: this.card.jsonAPI,
            targets: this.targetsJson(this.targets),
            issuer: this.issuer.json,
            visualEffectBox: apiBox(this.visualEffectBox),
            ...super.baseJson,
        };
    }
    override get debugLogs(): string {
        return `LootCardEffect from ${this.issuer.id} for card ${this.card.name} with targets: ${JSON.stringify(TargetBuilder.convertToSelectionItems(this.targets))}`;
    }

    get targets(): any[] {
        return this._targets;
    }
}
function prepareEffectString(s: string): string {
    s = s.replace("[Tap Effect]", ""); // remove tap effect marker
    s = s.replace("[Paid Effect]", ""); // remove paid effect marker
    s = s.replace("[Curse Effect] ", ""); // remove curse effect marker
    s = s.trim();
    return s;
}
export type EffectTypeOnStack = "active" | "paid" | "passive" | "event";
export class EffectOnStack extends StackElement {
    protected _effectFunction: EffectFunction;
    protected _data: EffectData;
    protected _description: string;
    protected _type: EffectTypeOnStack;
    protected _visualEffectBox: VisualEffectBox | undefined;
    protected _onCancel: (() => void) | undefined;
    protected _effect: Effect | undefined;

    constructor(effectFunction: EffectFunction, data: EffectData, description: string, type: EffectTypeOnStack, visualEffectBox?: VisualEffectBox, onCancel?: () => void, effect?: Effect) {
        super();
        // if(!data)
        //     throw new GameError("EffectOnStack constructor: data is undefined or null.");
        this._effectFunction = effectFunction;
        this._data = data;
        this._description = prepareEffectString(description);
        this._type = type;
        this._visualEffectBox = visualEffectBox;
        this._onCancel = onCancel;
        this._effect = effect;
        this._eventEncounter = data?.it?.tags?.eventEncounter;
    }
    /**
     * The encounter of its card, if an event revealed in a slot, when this was made: cancelling this discards that event
     * only if it is still that encounter. Cancelling an ability of an earlier time the card was in play (a curse's "when
     * you die" trigger still on the stack as the card, back in the monster deck, is revealed again: a new object) must
     * not discard it.
     */
    protected _eventEncounter: unknown;
    targetsStillValid(): boolean {
        if (this._effect === undefined || !this._effect.checksTargetsOnResolve || !(this._data.issuer instanceof Player))
            return true;
        return this._effect.targetStillValid(this._data.issuer, this._data.remaining, this._effect.effectTargetsSelector);
    }
    async onResolve(): Promise<boolean> {
        if (!this.targetsStillValid())
            return false; // fizzles
        return this._effectFunction(this._data);
    }

    get data(): EffectData {
        return this._data;
    }
    get type(): EffectTypeOnStack {
        return this._type;
    }
    set targets(targets: any[]) {
        this._data.targets = targets;
        // Reset the consumption index when targets are set externally
        (this._data as any)._nextIndex = 0;
    }
    override get json(): EffectOnStackJson {
        return {
            type: "effect",
            issuer: this._data.issuer.json,
            targets: this.targetsJson([...this._data.targets, ...this._data.selectedOnResolve]),
            card: this.data.it.jsonAPI,
            effect: this._description,
            visualEffectBox: apiBox(this._visualEffectBox),
            ...super.baseJson,
        };
    }

    override onCancel(game: Game): void {
      game.cardHandler.discardCancelledEvent(this._data.it, this._eventEncounter);
      this._onCancel?.();
    }

    override get debugLogs(): string {
        return `card effect ${this.data.it.name} ${this.data.it.globalId} ISSUER ${this._data.issuer.id} EFFECT "${this._description}" `;
        // TARGETS: ${JSON.stringify(TargetBuilder.convertToSelectionItems(this._data.targets))}
    }
}

/**
 * One of the replacement effects on an event, put on the stack with the others for the affected player to order them
 * (rules, Replacement Effects; see `Game.emitReplaceable`). Nothing goes above them; resolving the top one applies the
 * whole group from the top while the event still `happens`.
 */
export class ReplacementOnStack extends EffectOnStack {
    constructor(private readonly game: Game, private readonly replacement: Replacement, private readonly happens: () => boolean) {
        super(trueEffect(), replacement.data, "", "passive", replacement.data.visualEffectBox);
    }

    /** Removed from the stack without resolving (e.g. the stack is reset): it just doesn't apply. */
    override onCancel(): void {}

    override async onResolve(): Promise<boolean> {
        const stack = this.game.stack.elements;
        const groupId = this.reordering?.groupId;
        const rest = stack.filter((e): e is ReplacementOnStack => e instanceof ReplacementOnStack && e.reordering?.groupId === groupId).reverse();
        for (const element of rest)
            stack.splice(stack.indexOf(element), 1);
        for (const element of [this, ...rest]) {
            if (!this.happens()) break;
            await element.replacement.apply();
        }
        return true;
    }
}
