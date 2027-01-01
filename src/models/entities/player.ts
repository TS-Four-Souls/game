import { Entity } from "@/models/entities/entity";
import type { Animation, Capability, EntityType, IdentifierType, SerializedCounter, SerializedTranslation, Team } from "@/shared/api";
import { Card, CharacterCard, CounterHandler, Hand, ItemCard, LootCard, MonsterCard } from "../cards";
import { AttackRollData, EffectOnStack } from '../stackElement';
import { Game } from "../game";
import { GameError } from "@/models/GameError";
import { DiceRoll } from "../stackElement";
import { toSerializedTranslation } from "@/utils/translation";
import { PlayerStats } from "@/models/gameStats";
import type { CardAndBox } from "../handlers/entityHandler";
import { NamedPileHandler } from "../handlers/pileHandler";
import { makeZone, ZoneArray } from "../zones";
class AttackRequirement {
  readonly targets: Entity[] | "topDeck" | "any";
  readonly source: Card;
  readonly checkAttackRemaining: boolean;

  constructor(targets: Entity[] | "topDeck" | "any", source: Card, checkAttackRemaining: boolean)
  {
    this.targets = targets;
    this.source = source;
    this.checkAttackRemaining = checkAttackRemaining;
  }
}
/**
 * Represents a player in the Four Souls game.
 * 
 * A Player is an Entity with additional game-specific properties including coins, hand, souls,
 * and various turn-based restrictions. Each player has a unique secret token used for authentication
 * when issuing commands to the game.
 * 
 * @extends Entity
 * 
 * @example
 * ```typescript
 * const player = new Player("DrMint", 1, 2, 3);
 * player.addInPlay(treasureCard);
 * player.addSoul(monsterCard);
 * ```
 */
export class Player extends Entity {
  readonly user: string;

  /** @private Current number of coins the player has */
  private _coin: number = 0;
  
  /** @private Whether the player play with their hand revealed */
  private _handRevealed: number = 0;

  /** @private The player's hand of loot cards */
  private _hand: Hand;
  
  /** @private Cards currently in play for this player (items, trinkets, etc.) */
  private _inPlay: ZoneArray<ItemCard>;

  /** The item the player started with (or got with their character), replaced along with the character (The Clicker). */
  startingItem: ItemCard | undefined;
  
  /** @private Soul cards collected by the player */
  private _souls: ZoneArray<Card>;
  
  /** @private Number of loot cards the player can play this turn */
  private _remainingLootPlay: number;
  
  /** @private Number of times the player has attacked this turn */
  private _attackThisTurn: number = 0;
  /** Declared an attack whose target isn't chosen yet. */
  private _attackTargetPending = false;
  
  /** @private Number of times the player has rolled for attack this turn */
  private _attackRollThisTurn: number = 0;
  
  /** @private Max hand size */
  private _maxHandSize: number = 0;
  
  
  /** @private Number of times the player has rolled this turn */
  private _rollThisTurn: number = 0;
  
  /** @private Number of purchases remaining this turn */
  private _remainingPurchaseThisTurn: number = 0;
  
  /** @private Counter for effects that let player see top of treasure deck (0 or 1) */
  private _canSeeTopOfTreasureDeck: number = 0;
  
  /** @private Counter for effects that let player see top of loot deck (0 or 1) */
  private _canSeeTopOfLootDeck: number = 0;
  
  /** @private Counter for effects that let player play top of loot deck (0 or 1) */
  private _canPlayTopOfLootDeck: number = 0;
  
  /** @private Entities or deck that this player must attack, with the card that gave the requirement */
  private _mustAttackEntity: AttackRequirement[] = [];

  /** @private List of entities or deck positions the player may attack additionally. Note that non-free attacks are consumed first.*/
  private _mayAttackForFree: { target: Entity | "topDeck", nb: number }[] = [];

  private _diceModifier: number = 0;

  private _canIUseLootThisTurn: number = 0;
  private _canIActivateThisTurn: number = 0;
  /** Abilities this player activated this turn (↷ and $ abilities of items, characters and rooms). */
  private _activationsThisTurn: number = 0;

  private _engagedInPurchase: number = 0;

  private _attackedIdsThisTurn: (string | "topDeck")[] = [];

  private _curses: ZoneArray<MonsterCard> = ZoneArray.create(makeZone("curse", this));

  private _priceModifier: number = 0;

  /** @private Number of additional votes the player may cast when voting */
  private _additionalVotes: number = 0;

  private _animations: Animation[] = [];

  private _team: Team;

  private _character: CharacterCard | undefined = undefined;

  private _counters: CounterHandler = new CounterHandler();

  private _attackableHandler: attackableHandler = new attackableHandler();

  private _nameHandler: NamedPileHandler;

  private _purchasedThisTurn: {Card: Card, source: "shop" | "topDeck"}[] = [];

  /** Players whose items this player may activate as though they controlled them (e.g. Possession). */
  private _canActivateItemsOf: Player[] = [];

  stats: PlayerStats = new PlayerStats();
  /**
   * Creates a new Player instance.
   * 
   * @param id - Unique identifier for the player (username)
   */
  constructor(
    id: string,
    team: Team,
    user: string = crypto.randomUUID(),
  ) {
    super(id, 0, 0);
    this._color = "#E6E420"; // Default player color
    this._team = team;
    this._hand = new Hand(this);
    this._inPlay = ZoneArray.create(makeZone("inplay", this));
    this._souls = ZoneArray.create(makeZone("soul", this));
    this._remainingLootPlay = 0;
    this.user = user;
    this._nameHandler = new NamedPileHandler(toSerializedTranslation("common.content", {content: id})); // Default name is the player ID
  }

  get team(): Team {
    return this._team;
  }

  get slug(): string {
    return this.character.slug;
  }

  get globalId(): number {
    return this.character.globalId;
  }

  /** "Your max hand size is X" of each card saying it, the latest last: the latest one still there applies. */
  private _maxHandSizeOverrides: { value: number }[] = [];

  get maxHandSize(): number {
    return this._maxHandSizeOverrides.at(-1)?.value ?? this._maxHandSize;
  }

  /** The max hand size without any card's "Your max hand size is X". */
  set maxHandSize(x: number) {
    this._maxHandSize = x;
  }

  /**
   * "Your max hand size is X" while a card says it.
   * @returns what ends it: the max hand size is the latest other card's, or the game's once none is left.
   */
  overrideMaxHandSize(value: number): () => void {
    const entry = { value };
    this._maxHandSizeOverrides.push(entry);
    return () => {
      const index = this._maxHandSizeOverrides.indexOf(entry);
      if (index !== -1) this._maxHandSizeOverrides.splice(index, 1);
    };
  }

  get name(): SerializedTranslation {
    return this._nameHandler.topName;
  }

  changeName(newName: SerializedTranslation, origin: Card): void {
    this._nameHandler.addNamed(newName, origin);
  }

  removeName(origin: Card): void {
    this._nameHandler.removeName(origin);
  }
  /**
   * Gets the list of entities or deck positions this player must attack, with source cards.
   * @returns Array of required attack targets with their source cards
   */
  get mustAttackEntity(): AttackRequirement[] {
    return this._mustAttackEntity;
  }

  get counters(): CounterHandler {
    return this._counters;
  }

  override get attackable(): boolean {
    return this._attackableHandler.attackable;
  }

  override get evasion(): number {
    return this._attackableHandler.evasion;
  }

  addAttackableReason(source: CardAndBox, evasion: number): void {
    this._attackableHandler.addReason(source, evasion);
  }

  removeAttackableReason(source: CardAndBox): void {
    this._attackableHandler.removeReason(source);
  }

  /**
   * Returns the JSON representation of the player's counters and their character's card counters.
   * @returns An array of serialized counters or undefined if no counters exist.
   */
  get countersJson(): SerializedCounter[] | undefined{
    const countersPlayer = this.counters.json;
    if(countersPlayer === undefined || countersPlayer.length === 0)
      return this.character.counters.json;
    const characterCounters = this.character.counters.json;
    if(characterCounters === undefined || characterCounters.length === 0)
      return countersPlayer;
    for(const counter of characterCounters)
    {
      const existingCounter = countersPlayer.find(c => c.type === counter.type);
      // A type only the character has is added as it is (it threw: the player's state couldn't be sent).
      if(existingCounter === undefined)
        countersPlayer.push({ ...counter });
      else
        existingCounter.value += counter.value;

    }
    return countersPlayer;
  }

  requirementListPRINT(): void {
    if(this.mustAttackEntity.length === 0) return;
    for(const req of this.mustAttackEntity)
    {
      if(req.targets === "topDeck")
        console.log(`Must attack top of deck, source: ${req.source.name}`);
      else if(req.targets === "any")
        console.log(`Must attack any, source: ${req.source.name}`);
      else 
        for(const entity of req.targets)
          console.log(`Must attack entity: ${entity.id}, source: ${req.source.name}`);
    }
    return;
  }

  requirementListJSON(game: Game): {target: IdentifierType | "topDeck", source: IdentifierType}[] {
    // Read-only: outdated requirements are skipped, not removed (the game state is built from this).
    const attackable = game.attackableEntities;
    const requirements = this.mustAttackEntity.filter(req => !(req.targets instanceof Array && req.targets.every(t => !attackable.includes(t))));
    if(requirements.length === 0) return [];
    const list: {target: IdentifierType | "topDeck", source: IdentifierType}[] = [];
    let sourceAny = undefined;
    for(const req of requirements)
    {
      if(req.targets === "topDeck")
        list.push({ target: "topDeck", source: req.source.jsonAPI });
      else if(req.targets === "any")
        sourceAny = req.source.jsonAPI;
      else 
        for(const entity of req.targets)
      {
        if(entity instanceof Entity === false)
          continue;
        list.push({ target: entity.card.jsonAPI, source: req.source.jsonAPI });
      }
    }
    if(list.length === 0 && sourceAny !== undefined)
    {
      list.push({ target: "topDeck", source: sourceAny });
      for(const entity of game.attackableEntities)
        list.push({ target: entity.card.jsonAPI, source: sourceAny });
    }
    return list;
  }

  get mayAttackForFree(): { target: Entity | "topDeck", nb: number }[] {
    return this._mayAttackForFree;
  }

  mayAttackForFreeThis(target: Entity | "topDeck", nb: number): void {
    this._mayAttackForFree.push({ target, nb });
  }

  attackForFree(target: Entity | "topDeck"): boolean {
    const freeAttack = this._mayAttackForFree.find(free => free.target === target && free.nb > 0);
    if (freeAttack) {
      freeAttack.nb -= 1;
      return true;
    }
    return false;
  }
  
  get hasFreeAttackRemaining(): boolean {
    return this._mayAttackForFree.some(free => free.nb > 0);
  }
  /**
   * Adds a entity or deck position to the list of required attack targets.
   * @param value - The entity or "topDeck" that must be attacked
   * @param source - The card that gave this requirement
   */
  mustAttack(value: Entity[] | "topDeck" | "any", source: Card, checkAttackRemaining: boolean): void {
    this._mustAttackEntity.push(new AttackRequirement(value, source, checkAttackRemaining));
    if(!checkAttackRemaining)
      this.attackThisTurn = Math.max(this.attackThisTurn, this._mustAttackEntity.length); // Ensure at least 1 attack this turn
  }
  
  /**
   * Returns true if the player has any attack requirement (must attack)
   */
  get hasAttackRequirement(): boolean {
    return this._mustAttackEntity.filter(req => (req.checkAttackRemaining === false || this.attackThisTurn > 0)).length > 0;
  }
  
  /**
   * Returns true if the player has any attack requirement (must attack)
   */
  get hasMandatoryAttackRequirement(): boolean {
    return this._mustAttackEntity.filter(req=> !req.checkAttackRemaining).length > 0;
  }
  
  /**
   * Returns true if player must attack the top of the monster deck
   */
  mustAttackTopDeck(): boolean {
    return this._mustAttackEntity.some(req => req.targets === "topDeck");
  }

  /**
   * Simply registers that the player has purchased a card this turn. This is used to track the number of purchases made in a turn and enforce any game rules related to purchasing.
   * @param card purchased
   * @param source - The source of the purchase, either "shop" or "topDeck"
   */
  purchase(card: Card, source: "shop" | "topDeck"): void {
    this._purchasedThisTurn.push({Card: card, source});
  }
  
  get purchasedThisTurn(): {Card: Card, source: "shop" | "topDeck"}[] {
    return this._purchasedThisTurn;
  }

  /**
   * Returns true if attacking this element satisfies the requirement
   */
  canAttackThisEntity(elem: (Entity | "topDeck")): Capability {
    if(elem === this)
      return toSerializedTranslation("capability.cannotAttackSelf");
    if(elem !== "topDeck" && !elem.attackable) return toSerializedTranslation("capability.unattackable");
    // Requirements with checkAttackRemaining only apply while the player still has attacks left.
    const activeRequirements = this._mustAttackEntity.filter(req => req.checkAttackRemaining === false || this.attackThisTurn > 0);
    if (activeRequirements.length > 0)
    {
      const requirements = activeRequirements.some(
          req => req.targets === elem
          || (Array.isArray(req.targets) && elem instanceof Entity && req.targets.includes(elem)))
          || activeRequirements.every(req => req.targets === "any"); // Must be in the list
      if(requirements !== true){
        return toSerializedTranslation("capability.attackRequirements");
        // + You must attack ${this._mustAttackEntity.map(req => req.targets instanceof Array ? req.targets[0]!.card.name : req.targets).join(", ")}.`;
      }
      return true;
    }
    if (this.attackThisTurn > 0)
    {
      return true; // If no requirement, any attack is valid as long as player has attacks left
    }
    const freeAttack = this.mayAttackForFree.some(free => free.target === elem && free.nb > 0); // Check if it's a free attack
    if (freeAttack === false)
    {
      if(this.mayAttackForFree.length > 0)
        return toSerializedTranslation("capability.freeAttackOnlyFor", { cardArray: this.mayAttackForFree.map(e => e.target instanceof Entity ? e.target.card.nameKey : {key: "common.theTopDeck"}) });
      
      return toSerializedTranslation("capability.noAttacksRemainingForPlayer");
    }
    return true;
  }
  /**
   * Entities can be flushed, or forced removed leading to outdated attack requirements. 
   * This function clears any requirements that can no longer be fulfilled.
   * @param elems 
   * @return true if the player has no more attack requirements, attacks remaining and free attacks, and is currently engaged in combat (used to check if combat should end after clearing requirements)
   */
  clearOutdatedAttackRequirements(elems: Entity[]): boolean {
    this._mustAttackEntity = this._mustAttackEntity.filter(req => {
      return !(req.targets instanceof Array && req.targets.every(t => !elems.includes(t)));
    });
    return (!this.hasAttackRequirement && !this.hasFreeAttackRemaining && this.attackThisTurn <= 0 && this.isEngagedInCombat)
  }

  /**
   * Remove an entity from the must-attack list (call after attacking it)
   */
  clearAttackRequirement(elem?: Entity | "topDeck" | "any"): void {
    
    if (!elem) {
      // Clear all requirements
      this._mustAttackEntity = [];
      return;
    }

    // Otherwise, remove the specific entity from the list
    const index = this._mustAttackEntity.findIndex(req => req.targets === elem || (Array.isArray(req.targets) && elem instanceof Entity && req.targets.includes(elem)));
    if (index !== -1) {
      this._mustAttackEntity.splice(index, 1);
    }
  }

  /** Remove one exact requirement object from the must-attack list. */
  removeAttackRequirement(requirement: AttackRequirement): void {
    this._mustAttackEntity = this._mustAttackEntity.filter(req => req !== requirement);
  }

  /**
   * Remove must-attack requirements registered by a specific source card.
   * If `elem` is provided, only requirements matching that target are removed.
   */
  clearAttackRequirementsFromSource(source: Card, elem?: Entity | "topDeck" | "any"): void {
    this._mustAttackEntity = this._mustAttackEntity.filter((req) => {
      if (req.source !== source) {
        return true;
      }

      if (elem === undefined) {
        return false;
      }

      if (req.targets === elem) {
        return false;
      }

      if (Array.isArray(req.targets) && elem instanceof Entity && req.targets.includes(elem)) {
        return false;
      }

      return true;
    });
  }

  attackThisId(id: string | "topDeck"): void {
    this._attackedIdsThisTurn.push(id);
  }
  
  get attackedIdsThisTurn(): (string | "topDeck")[] {
    return this._attackedIdsThisTurn;
  }

  /**
   * Gets the number of attacks the player has made this turn.
   * @returns Number of attacks this turn
   */
  get attackThisTurn(): number {
    return this._attackThisTurn;
  }
  
  /**
   * Sets the number of attacks made this turn.
   * @param value - New attack count
   */
  set attackThisTurn(value: number) {
    this._attackThisTurn = value;
  }

  /**
   * Gets the number of attack rolls made this turn.
   * @returns Number of attack rolls this turn
   */
  get attackRollThisTurn(): number {
    return this._attackRollThisTurn;
  }  

  /**
   * Gets the number of attack rolls made this turn.
   * @returns Number of attack rolls this turn
   */
  get rollThisTurn(): number {
    return this._rollThisTurn;
  }  
   
  /**
   * Sets the number of attack rolls made this turn.
   * @param value - New attack roll count
   */
  set attackRollThisTurn(value: number) {
    this._attackRollThisTurn = value;
  }
/**
   * Increments the number of attacks made this turn.
   * @param value - Amount to add to attack count
   */
  addAttackThisTurn(value: number): void {
    this._attackThisTurn += value;
  }

  /** Declares an attack: its target is chosen next (see registerAttackDeclaration). */
  declareAttack(): void {
    this._attackTargetPending = true;
    this.engageInCombat();
  }

  /** An attack cancelled before its target is chosen was still declared: it uses up an attack (rules, Attacking). */
  override combatEnded(): void {
    super.combatEnded();
    if (this._attackTargetPending)
      this._attackThisTurn = Math.max(0, this._attackThisTurn - 1);
    this._attackTargetPending = false;
  }

  /**
   * Records that this player completed attack declaration on a target.
   */
  registerAttackDeclaration(targetRequirement: Entity | "topDeck"): void {
    this._attackTargetPending = false;
    const targetKind = targetRequirement === "topDeck" ? "topDeck" : targetRequirement.id;
    if(this.attackThisTurn <= 0 && !this.hasAttackRequirement)
      if(!this.attackForFree(targetRequirement))
        throw new GameError("No attacks remaining for this player this turn.", toSerializedTranslation("capability.noAttacksRemainingForPlayer"));
    if (targetRequirement !== undefined) {
      this.clearAttackRequirement(targetRequirement);
    }
    this.attackThisId(targetKind);
    this.attackThisTurn = Math.max(0, this._attackThisTurn - 1);
  }


  /**
   * Checks if the player can see the top card of the treasure deck.
   * @returns true if the player has this ability active
   */
  get canSeeTopOfTreasureDeck(): boolean {
    return this._canSeeTopOfTreasureDeck > 0;
  }
  /**
   * Checks if the player can see the top card of the loot deck.
   * @returns true if the player has this ability active
   */
  get canSeeTopOfLootDeck(): boolean {
    return this._canSeeTopOfLootDeck > 0;
  }
  /**
   * Checks if the player can play the top card of the loot deck.
   * @returns true if the player has this ability active
   */
  get canPlayTopOfLootDeck(): boolean {
    return this._canPlayTopOfLootDeck > 0;
  }
  
  addAnimation(animation: Animation): void {
    this._animations.push(animation);
  }

  animations(remove: boolean): Animation[] {
    if (remove) {
      const animations = this._animations;
      this._animations = [];
      return animations;
    }
    return [...this._animations];
  }

  get canIUseLootThisTurn(): boolean {
    return this._canIUseLootThisTurn === 0;
  }

  addToCanIUseLootThisTurn(valueToAdd: number): void {
    this._canIUseLootThisTurn += valueToAdd;
    if(this._canIUseLootThisTurn < 0) {
      this._canIUseLootThisTurn = 0;
    }
  }

  resetCanIUseLootThisTurn(): void {
    this._canIUseLootThisTurn = 0;
  }

  get canIActivateThisTurn(): boolean {
    return this._canIActivateThisTurn === 0;
  }

  addToCanIActivateThisTurn(valueToAdd: number): void {
    this._canIActivateThisTurn += valueToAdd;
    if(this._canIActivateThisTurn < 0) {
      this._canIActivateThisTurn = 0;
    }
  }

  get activationsThisTurn(): number {
    return this._activationsThisTurn;
  }

  /** Counts an ability this player activated (before on:card:activated is sent). */
  countActivation(): void {
    this._activationsThisTurn++;
  }

  resetCanIActivateThisTurn(): void {
    this._canIActivateThisTurn = 0;
  }

  /** Whether this player may activate items in owner's in-play area. */
  canActivateItemsOf(owner: Player): boolean {
    return owner === this || this._canActivateItemsOf.includes(owner);
  }

  /**
   * Lets this player activate the items of owner as though they controlled them,
   * until the returned function is called.
   */
  allowActivatingItemsOf(owner: Player): () => void {
    this._canActivateItemsOf.push(owner);
    return () => {
      const index = this._canActivateItemsOf.indexOf(owner);
      if (index !== -1) this._canActivateItemsOf.splice(index, 1);
    };
  }

  get isEngagedInPurchase(): boolean {
    return this._engagedInPurchase > 0;
  }

  purchaseEnded(): void {
    this._engagedInPurchase = Math.max(0, this._engagedInPurchase - 1);

  }

  engageInPurchase(): void {
    this._engagedInPurchase += 1;
  }
  get diceModifier(): number {
    return this._diceModifier;
  }

  addDiceModifier(value: number): void {
    this._diceModifier += value;
  }

  get handRevealed(): boolean {
    return this._handRevealed > 0;
  }
  
  set handRevealed(reveal: boolean) {
    this._handRevealed += reveal ? 1 : -1;
  }

  /**
   * Modifies the player's ability to play the top of the loot deck.
   * @param value - Modifier to add (+1 to enable, -1 to disable)
   * @throws {Error} If the resulting value is not 0 or 1
   */
  addCanPlayTopOfLootDeck(value: number): void {
    const sum = this._canPlayTopOfLootDeck + value;
    if(sum < 0) { // can be set to more than 1 with modelling clay.
      throw new GameError("canPlayTopOfLootDeck can not be set to a value less than 0", toSerializedTranslation("error.behaviorError", {error: "canPlayTopOfLootDeck can not be set to a value less than 0"}));
    }
    this._canPlayTopOfLootDeck = sum;
  }

  /**
   * Modifies the player's ability to see the top of the loot deck.
   * @param value - Modifier to add (+1 to enable, -1 to disable)
   * @throws {Error} If the resulting value is not 0 or 1
   */
  addCanSeeTopOfLootDeck(value: number): void {
    const sum = this._canSeeTopOfLootDeck + value;
    if(sum < 0) { // can be set to more than 1 with modelling clay.
      throw new GameError("canSeeTopOfLootDeck can not be set to a value less than 0", toSerializedTranslation("error.behaviorError", {error: "canSeeTopOfLootDeck can not be set to a value less than 0"}));
    }
    this._canSeeTopOfLootDeck = sum;
  }

  /**
   * Modifies the player's ability to see the top of the treasure deck.
   * @param value - Modifier to add (+1 to enable, -1 to disable)
   * @throws {Error} If the resulting value is not 0 or 1
   */
  addCanSeeTopOfTreasureDeck(value: number): void {
    const sum = this._canSeeTopOfTreasureDeck + value;
    if(sum < 0) { // can be set to more than 1 with modelling clay.
      throw new GameError("canSeeTopOfTreasureDeck can not be set to a value less than 0", toSerializedTranslation("error.behaviorError", {error: "canSeeTopOfTreasureDeck can not be set to a value less than 0"}));
    }
    this._canSeeTopOfTreasureDeck = sum;
  }

  /**
   * Gets the player's current coin count.
   * @returns Number of coins the player has
   */
  get coins(): number {
      return this._coin;
  }

  /**
   * Gets the player's hand of loot cards.
   * @returns The Hand object containing the player's loot cards
   */
  get hand(): Hand {
    return this._hand;
  }

  get souls(): readonly Card[]{
    return this._souls;
  }

  /**
   * Gets the player's collected soul cards.
   * @returns Array of cards that count as souls
   */
  get targetableSouls(): Card[] {
    return this._souls.filter(s => !s.eternal);
  }

  /**
   * Calculates the total number of souls the player has collected.
   * Each soul card may be worth more than 1 soul.
   * A character with a soul value (The Lost) adds it, without being a soul (rulebook, Character Cards).
   * @returns Total soul count from all soul cards
   */
  get totalSouls(): number {
    let total = this.hasCharacter ? this.character.soul : 0;
    for (const soul of this.souls) {
      total += soul.soul;
    }
    return total;
  }

  /**
   * Gets the number of loot cards the player can still play this turn.
   * @returns Number of remaining loot plays
   */
  get remainingLootPlay(): number {
    return this._remainingLootPlay;
  }

  /**
   * Sets the number of loot cards the player can play this turn.
   * @param value - New loot play limit
   */
  set remainingLootPlay(value: number) {
    this._remainingLootPlay = value;
  }

  /**
   * Gets the player's character card.
   * @returns The character card in play
   * @throws {Error} If no character card is in play
   */
  get character(): CharacterCard {
    if(this._character === undefined)
      throw new GameError("No character card in play for this player.", toSerializedTranslation("error.noCharacterCardInPlayForPlayer"));
    return this._character;
  }

  private readonly _characterZone = makeZone("character", this);
  set character(card: CharacterCard){
    if (this._character === card) return;
    this._character?.zoneMarker?.leave(this._characterZone);
    this._character = card;
    card?.zoneMarker?.enter(this._characterZone);
  }

  get hasCharacter(): boolean {
    return this._character !== undefined;
  }

  override get card(): CharacterCard{
    return this.character;
  }
 
  get curses(): readonly MonsterCard[] {
    return this._curses;
  }

  addCurse(curse: MonsterCard): void {
    this._curses.push(curse);
  }

  removeCurse(curse: MonsterCard): boolean {
    const index = this._curses.indexOf(curse);
    if (index !== -1) {
      this._curses.splice(index, 1);
      return true;
    }
    return false;
  }
  
  /**
   * Initializes per-turn action counters for this player.
   */
  initializeTurnCounters(isCurrentPlayer: boolean): void {
    this._remainingLootPlay = 0;
    this._attackThisTurn = isCurrentPlayer ? 1 : 0;
    this._remainingPurchaseThisTurn = isCurrentPlayer ? 1 : 0;
  }

  /**
   * Adds to the number of loot cards the player can play this turn.
   * @param value - Amount to add to loot play limit
   */
  addLootPlay(value: number): void {
    this._remainingLootPlay += value;
  }
////////// In play Methods /////////
  /**
   * Adds a card to the player's in-play area.
   * @param card - The card to add to play
   */
  addInPlay(card: ItemCard, first: boolean = false): void {
    if(card instanceof CharacterCard)
    {
      // if(this.character !== undefined)
      //   throw new GameError("Character already defined", toSerializedTranslation("error.behaviorError", {error: "Character already defined"}))
      this.character = card;
    }
    // else if (card.eternal)
    // {
    //   let idx = this.inPlay.findIndex(c => c.eternal === false);
    //   idx = idx < 0 ? this._inPlay.length : idx;
    //   this._inPlay.splice(idx ,0, card);
    // }
    else if (first)
      this._inPlay.unshift(card); // a starting item
    else
      this._inPlay.push(card);
  }
  
  /**
   * Gets all cards currently in the player's play area.
   * @returns Array of cards in play
   */
  get inPlay(): readonly ItemCard[] {
    return this._inPlay;
  }
  
  /**
   * Removes a card from the player's in-play area.
   * @param card - The card to remove
   * @returns True if the card was successfully removed
   * Note that eternal cards cannot be removed from play by this method and will return false.
   */
  removeInPlay(card: ItemCard): boolean {
    const index = this._inPlay.indexOf(card);
    if(index === -1) return false;
    return this.removeInPlayByIndex(index);
  }
  
  /**
   * Plays a loot card from the player's hand to their in-play area.
   * Decrements the remaining loot plays for this turn.
   * @param index - Index of the card in the hand
   * @returns The played card, or null if invalid
   * @throws {Error} If index is out of bounds or card is not a loot card
   */
  playLootCard(index: number): LootCard | null {
    if (index < 0 || index >= this._hand.cards.length) {
      throw new GameError("Index out of bounds", toSerializedTranslation("error.indexOutOfBounds"));
    }
    const card = this._hand.cards[index]!;
    if (card.type !== "loot") {
      throw new GameError("Card at index is not a loot card", toSerializedTranslation("error.cardAtIndexNotLootCard"));
    }
    this._hand.removeFromHandByPos(index);
    this._remainingLootPlay -= 1;
    this._inPlay.push(card);
    return card;
  }
  
  /**
   * Removes a card from the in-play area by its index.
   * @param index - Index of the card to remove
   * @returns True if successfully removed, false if index invalid or card is eternal
   */
  removeInPlayByIndex(index: number): boolean {
    if (index >= 0) {
      this._inPlay.splice(index, 1);
      return true;
    }
    return false;
  }

  /**
   * Replaces the player's current hand with a new one.
   * @param hand - The new Hand object
   * @returns The previous Hand that was replaced
   */
  setHand(hand: Hand): Hand {
    const previousHand = this._hand;
    this._hand = hand;
    hand.setOwner(this);
    return previousHand;
  }

  /**
   * Removes a specific card from either the player's in-play area or hand.
   * Searches in-play first, then hand.
   * @param target - The card to remove
   * @returns True if the card was found and removed
   */
  removeCard(target: Card): boolean {
    for (let i = 0; i < this.inPlay.length; i++) {
      const card = this.inPlay[i];
      if (card === target) {
        this._inPlay.splice(i, 1);
        return true;
      }
    }
    for (let i = 0; i < this._hand.cards.length; i++) {
      const card = this._hand.cards[i];
      if (card === target) {
        this._hand.removeFromHandByPos(i);
        return true;
      }
    }
    return false;
  }

  get unchargedItems(): ItemCard[] {
    return this.inPlay.filter(card => card instanceof ItemCard && !card.charged) as ItemCard[];
  }
  /**
   * Gets the number of purchases the player can make this turn.
   * @returns Number of remaining purchases
   */
  get remainingPurchaseThisTurn(): number {
    return this._remainingPurchaseThisTurn;
  }
  
  /**
   * Sets the number of purchases allowed this turn.
   * @param value - New purchase limit
   */
  set remainingPurchaseThisTurn(value: number) {
    this._remainingPurchaseThisTurn = value;
  }

  get cardsPlayedThisTurn(): LootCard[]{
    return this.hand._cardPlayedThisTurn;
  }

  /**
   * Resets all turn-based flags and counters.
   * Called at the start of each player's turn.
   * Resets: attacks, attack rolls, purchases, attack requirements, and entity flags.
   */
  resetTurnFlags() : void {
    this._attackThisTurn = 0;
    this._attackRollThisTurn = 0;
    this._rollThisTurn = 0;
    this._remainingPurchaseThisTurn = 0;
    this.resetCanIActivateThisTurn();
    this._activationsThisTurn = 0;
    this.resetCanIUseLootThisTurn();
    this._purchasedThisTurn = [];
    this._attackedIdsThisTurn = [];
    this._mustAttackEntity = [];
    this._mayAttackForFree = [];
    this.hand.newTurn();
    this.resetEntityFlags();
  }
  /**
   * Adds a soul card to the player's collection.
   * @param card - The card to add as a soul
   * @throws {Error} If the card has no soul value (soul < 1)
   */
  addSoul(card: Card): void {
    if(card.soul < 1)
    {
      throw new GameError("Cannot add a card with no soul as a soul card.", toSerializedTranslation("error.behaviorError", {error: "Cannot add a card with no soul as a soul card."}));
    }
    this._souls.push(card);
  }
  
  /**
   * Removes a soul card from the player's collection.
   * @param card - The soul card to remove
   * @returns True if the card was found and removed, false otherwise
   */
  removeSoul(card: Card): boolean {
    const idx = this._souls.indexOf(card);
    if (idx < 0 || idx >= this._souls.length) {
      return false;
    }
    this._souls.splice(idx, 1);
    return true;
  }
  /**
   * Activates an item this player controls, or an item of another player whose items this player
   * may activate (see allowActivatingItemsOf). In that case, this player controls the effect.
   */
  async activateItem(item: ItemCard, targets: any[] = [], effectId: number | "tap" = "tap"): Promise<EffectOnStack> {
    const borrowed = !this._inPlay.includes(item) && this.character !== item;
    if (borrowed) {
      const owner = item.owner;
      if (!(owner instanceof Player) || !owner._inPlay.includes(item))
        throw new GameError("Item is not in play.", toSerializedTranslation("error.itemNotInPlay"));
      if (!this.canActivateItemsOf(owner))
        throw new GameError("Player does not own the specified item.", toSerializedTranslation("error.playerDoesNotOwnItem"));
    }
    if (!item.targetStillValid(this, effectId, targets))
      throw new GameError("Targets are not valid for this effect.", toSerializedTranslation("error.targetsNotValidForEffect"));

    return item.tryActivateEffect(targets, effectId, undefined, borrowed ? this : undefined);
  }
  gainCoins(coins: number): void {
    this._coin += coins;
  }

  rollDice(random: () => number, data: Card | AttackRollData): DiceRoll {
    this._rollThisTurn += 1;
    if(data instanceof AttackRollData)
      this._attackRollThisTurn += 1;
    return new DiceRoll(random, this, data);
  }

  /**
   * A positive price modifier increases the cost.
   */
  set priceModifier(value: number) {
    this._priceModifier = value;
  }

  get priceModifier(): number {
    return this._priceModifier;
  }

  /** Number of additional votes the player may cast when voting. */
  get additionalVotes(): number {
    return this._additionalVotes;
  }

  addAdditionalVotes(value: number): void {
    this._additionalVotes += value;
  }

  /* This methods tries to remove n coins to the player and return true if it does.
   * if the player have less than n coins and asMany is true, all his coins are removed.
   * */
  loseCoins(coins: number, asMany: boolean): number {
    if (this._coin >= coins) {
      this._coin -= coins;
      return coins;
    } else if (asMany) {
      const allCoins = this._coin;
      this._coin = 0;
      return allCoins;
    }
    return 0;
  }

  get json(): EntityType {
    return {
        type: "player",
        color: this.color,
        nameKey: toSerializedTranslation("common.content",{content: this.id}),
        slug: this.character.slug,
        globalId: this.globalId,
        orientation: this.card.type === "room" ? "landscape" : "portrait",
      }
    }
}

type AttackableReason = 
{
  source: CardAndBox,
  evasion: number
}

/** Each ability of a card is its own reason (The Mark: "you can be attacked" and "on your turn, other players can be attacked"). */
function sameAbility(a: CardAndBox, b: CardAndBox): boolean {
  return a.card === b.card && a.visualEffectBox?.startIndex === b.visualEffectBox?.startIndex
    && a.visualEffectBox?.endIndex === b.visualEffectBox?.endIndex;
}

class attackableHandler{
  _reasons: AttackableReason[] = [];

  addReason(source: CardAndBox, evasion: number): void {
    // Already attackable because of that card (e.g. "on your turn" applied as it entered play, then at the turn start):
    // the effect keeps its place in the precedence order.
    const existing = this._reasons.find(reason => sameAbility(reason.source, source));
    if (existing !== undefined) {
      existing.evasion = evasion;
      return;
    }
    this._reasons.push({ source, evasion });
  }

  get reasons(): AttackableReason[] {
    return this._reasons;
  }

  removeReason(source: CardAndBox): void {
    this._reasons = this._reasons.filter(reason => !sameAbility(reason.source, source));
  }

  get attackable(): boolean {
    return this._reasons.length > 0;
  }

  /** The most recent effect takes precedence (rules, Attacking Other Players). */
  get evasion(): number {
    return this._reasons.at(-1)?.evasion ?? 0;
  }
}