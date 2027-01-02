import type { EntityType, TemporaryEffect } from "@/shared/api";
import type { Card } from "../cards";
import { type DiceRoll } from "../stackElement";
import { GameError } from "@/models/GameError";
import { toSerializedTranslation } from "@/utils/translation";
import type { DamageSource } from "../handlers/entityHandler";

/**
 * Who deals damage or kills: an entity, or the game itself (rules, Damage: "X takes damage" is dealt by the game;
 * Destroy and Kill: "X dies" is the game killing it).
 */
export type DamageDealer = Entity | "game";

interface DamageObj {
  dealer: DamageDealer | null;
  with: DamageSource | null;
  damage: number;
}

export abstract class Entity {
  private _currentHealthPoints: number;
  protected _color: string = "#D92D18";
  // Either attacking or being attacked.
    /** @private The evasion value from the monster card */
  private _evasion: number = 0;
  private _engagedInCombat: number;
  private _attackDiceModifier: number = 0;
  private _baseAttackPoints: number = 0;
  private _damageTakenThisTurn: DamageObj[] = [];
  /** The source of each instance of damage this would take this turn, prevented or not ("the first instance of damage"). */
  private _damageInstancesThisTurn: (DamageSource | null)[] = [];
  private _died: boolean = false;
  private _attackable: boolean = true;
  private _temporaryEffects: TemporaryEffect[] = [];

  get evasion(): number {
    return Math.max(0, Math.min(this._evasion, 6));
  }
  
  set evasion(value: number) {
    this._evasion = value; // Value can be set to anything, but getter will ensure it is between 0 and 6.
  }

  set baseAttackPoints(value: number) {
    this.addAttackPoints(value - this._baseAttackPoints);
    this._baseAttackPoints = value;
  }

  get attackable(): boolean {
    return this._attackable;
  }

  set attackable(value: boolean) {
    this._attackable = value;
  }

  constructor(
    readonly id: string,
    private _attackPoints: number,
    private _healthPoints: number
  ) {
    this.id = id;
    this._currentHealthPoints = this._healthPoints;
    this._engagedInCombat = 0;
    this._baseAttackPoints = _attackPoints;
  }

  receiveDamage(damage: number, dealer: DamageDealer | null = null, abilityCard: DamageSource | null = null, isDamage: boolean = true): boolean {
    if(damage <= 0) return true;
    if(isDamage) // paying HP is not damage
      this._damageTakenThisTurn.push({dealer: dealer!, with: abilityCard!, damage: damage});
    this._currentHealthPoints -= damage;
    if (this._currentHealthPoints < 0) {
      this._currentHealthPoints = 0;
      return false;
    }
    return true;
  }

  resetEntityFlags(): void {
    this._engagedInCombat = 0;
    this._damageTakenThisTurn = [];
    this._damageInstancesThisTurn = [];
    this._died = false;

  }

  get damageTakenThisTurn(): DamageObj[] {
    return this._damageTakenThisTurn;
  }

  /** True once this would have taken an instance of damage this turn (taken or prevented), of combat damage if combatOnly. */
  hadDamageInstanceThisTurn(isCombat: (source: DamageSource | null) => boolean = () => true): boolean {
    return this._damageInstancesThisTurn.some(isCombat) || this._damageTakenThisTurn.some(d => isCombat(d.with));
  }

  noteDamageInstance(source: DamageSource | null): void {
    this._damageInstancesThisTurn.push(source);
  }

  get isEngagedInCombat(): boolean {
    return this._engagedInCombat > 0;
  }

  combatEnded(): void{
    this._engagedInCombat = Math.max(0, this._engagedInCombat - 1);
  }

  engageInCombat(): void {
    this._engagedInCombat += 1;
  }

  heal(amount:number|"full" = "full"): void {
    const most = this.mostCurrentHealthPoints;
    this._currentHealthPoints = amount === "full" ? most : Math.min(this._currentHealthPoints + amount, most);
  }

  /** The most HP an entity can have: its HP stat, or none when that is under 0 ("-2 [hp]" on a character with 1 HP). */
  private get mostCurrentHealthPoints(): number {
    return Math.max(this._healthPoints, 0);
  }

  die(): void {
    this._currentHealthPoints = 0;
    this._died = true;
  }
  /**
   * The death was cancelled (or undone before it finished resolving): the entity is alive with at least 1 HP
   * (rules, Cancel: "heals until it has at least 1 HP"), keeping any HP healed meanwhile.
   */
  undoDeath(): void {
    this._died = false;
    this._currentHealthPoints = Math.max(this._currentHealthPoints, Math.min(1, this._healthPoints));
  }
  /** An entity if it has been marked as dead. 
   * Note that an entity may have 0 health points but not be dead if their death has not been resolved.
  */
  get isDead(): boolean {
    return this._died;
  }

  get currentHealthPoints(): number {
    return this._currentHealthPoints;
  }
  
  get healthPoints(): number {
    return this._healthPoints;
  }

  /** Sets the current HP directly (neither damage nor healing), e.g. to keep marked damage when the character changes. */
  setCurrentHealthPoints(value: number): void {
    this._currentHealthPoints = Math.max(0, Math.min(value, this._healthPoints));
  }

  addHealthPoints(amount: number): void {
    this._healthPoints += amount;
    if(amount > 0)
      this._currentHealthPoints += amount;
    this._currentHealthPoints = Math.min(this._currentHealthPoints, this.mostCurrentHealthPoints);
  }
  
  addAttackPoints(amount: number): void {
    // Any sum, as the evasion: shown at 0 at least (the getter). Modifiers then add and come off in any order: refused
    // below 0, a +1 coming off after a -2 would throw as its card leaves play (a room discarded), mid-resolution.
    this._attackPoints += amount;
  }

  addAttackDiceModifier(amount: number): void {
    this._attackDiceModifier += amount;
  }

  get attackPoints(): number {
    return Math.max(0, this._attackPoints);
  }

  get attackDiceModifier(): number {
    return this._attackDiceModifier;
  }

  addTemporaryEffect(effect: TemporaryEffect): void {
    // Add temporary effect to the list
    this._temporaryEffects.push(effect) ;
  }

  removeTemporaryEffect(effect: TemporaryEffect): void {
    const index = this._temporaryEffects.indexOf(effect);
    if (index !== -1) {
      this._temporaryEffects.splice(index, 1);
    }
  }

  get color(): string {
    return this._color;
  }

  set color(value: string) {
    this._color = value;
  }

  get temporaryEffects(): TemporaryEffect[] {
    return this._temporaryEffects;
  }
  abstract get json(): EntityType;
  abstract get card(): Card;
}

