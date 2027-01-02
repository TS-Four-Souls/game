import { Game } from "./game";
import type { Player } from "./entities/player";
import type { Entity } from "./entities/entity";
import { TargetBuilder } from "./targetBuilder";
import type { ItemCard } from "./cards";
import { shuffle } from "@/utils/auxiliary";
import { GameError } from "./GameError";

export enum ActionType {
    ATTACK = "attack",
    DECLARE_ATTACK = "declare_attack",
    PURCHASE = "purchase",
    DECLARE_PURCHASE = "declare_purchase",
    CANCEL_PURCHASE = "cancel_purchase",
    USE_ITEM = "use_item",
    PLAY_LOOT = "play_loot",
    END_TURN = "end_turn",
    ROLL = "roll",
    RESOLVE_STACK = "resolve_stack",
}

abstract class Action {
    type: ActionType;
    execute: (game: Game) => Promise<void> | void;
    me: Player;

    constructor(type: ActionType, execute: (game: Game) => Promise<void> | void, me: Player) {
        this.type = type;
        this.execute = execute;
        this.me = me;
    }

    abstract isFeasible(game: Game): boolean;
}

export class DeclareAttackAction extends Action {
    constructor(me: Player) {
        super(ActionType.DECLARE_ATTACK, (game) => game.actions.declareAttack(me), me);
    }

    isFeasible(game: Game): boolean {
        return game.actions.canDeclareAttack(this.me, false) === true;
    }
}

export class ResolveStackAction extends Action {
    constructor(me: Player) {
        super(ActionType.RESOLVE_STACK, async (game) => game.actions.resolveStack(), me);
    }

    isFeasible(game: Game): boolean {
        return game.stack.size > 0;
    }
}

export class DeclarePurchaseAction extends Action {
    constructor(me: Player) {
        super(ActionType.DECLARE_PURCHASE, (game) => game.actions.declarePurchase(me), me);
    }

    isFeasible(game: Game): boolean {
        return game.actions.canDeclarePurchase(this.me, false) === true;
    }
}

export class EndTurnAction extends Action {
    constructor(me: Player) {
        super(ActionType.END_TURN, async (game) => game.actions.nextTurn(me), me);
    }

    isFeasible(game: Game): boolean {
        // console.log("BOT can end turn:", game.actions.canEndTurn(this.me, false));
        return game.actions.canEndTurn(this.me, false) === true;
    }
}

export class RollAction extends Action {
    constructor(me: Player) {
        super(ActionType.ROLL, (game) => game.actions.attackRoll(me), me);
    }

    isFeasible(game: Game): boolean {
        return game.actions.canRollDice(this.me, false) === true;
    }
}

export class PlayLootAction extends Action {
    private _targets: any[] = [];
    private _index: number;
    constructor(me: Player, index: number) {
        super(ActionType.PLAY_LOOT, async (game) => {await game.actions.playCard(me, this._index, this._targets)}, me);
        this._index = index;
    }

    set targets(targets: any[]) {
        this._targets = targets;
    }

    get index(): number {
        return this._index;
    }

    isFeasible(game: Game): boolean {
        const me = this.me;
        const loot = me.hand.playableCards[this._index];
        if (!loot) return false;
        if (game.actions.canPlayCard(me, false, loot) !== true) return false;
        return TargetBuilder.validTargetExists(game, me, loot, "tap") === true;
    }
}

export class DeclareAttackOnEntityAction extends Action {
    private _target: Entity | "topDeck";
    constructor(me: Player, target: "topDeck" | Entity, drawInIndex: number = 0) {
        if(target === "topDeck") {
            super(ActionType.ATTACK, async (game) => {await game.actions.declareAttackOnEntity(me, "topDeck", drawInIndex)}, me);
        }
        else {
            super(ActionType.ATTACK, async (game) => {await game.actions.declareAttackOnEntity(me, target)}, me);
        }
        this._target = target;
    }
    get target(): Entity | "topDeck" {
        return this._target;
    }

    isFeasible(game: Game): boolean {
        const me = this.me;
        if (!me.isEngagedInCombat) return false;
        return game.actions.canDeclareAttackOnEntity(me, this._target, false) === true;
    }
}

export class PurchaseAction extends Action {
    private _index: number | "top" = 0;
    constructor(me: Player) {
        super(ActionType.PURCHASE, async (game) => {await game.actions.purchase(me, this._index)}, me);
    }

    set index(index: number | "top") {
        this._index = index;
    }

    /** Feasible when any shop item or the top of the treasure deck can be purchased (e.g. an empty shop): picks one when the current index can't be. */
    isFeasible(game: Game): boolean {
        if (game.actions.canPurchase(this.me, this._index, false) === true)
            return true;
        const choices = [...game.shop.itemsInShop.keys(), "top" as const].filter(i => game.actions.canPurchase(this.me, i, false) === true);
        if (choices.length === 0)
            return false;
        // Not game.random: the bot's choices must not draw from the game's generator (a replay wouldn't draw the same).
        this._index = choices[Math.floor(Math.random() * choices.length)]!;
        return true;
    }
}

export class UseItemAction extends Action {
    private _targets: any[] = []
    private _index: number | "tap" = 0;
    private _item: ItemCard;
    private _allows: (index: number | "tap") => boolean;
    /** @param allows the abilities (by index) that may be used: all of them by default. */
    constructor(me: Player, item: ItemCard, allows: (index: number | "tap") => boolean = () => true) {
        super(ActionType.USE_ITEM, async (game) => {await game.activateItem(me, item, this._targets, this._index)}, me);
        this._item = item;
        this._allows = allows;
    }

    /** Whether the ability with this index may be used. */
    allows(index: number | "tap"): boolean {
        return this._allows(index);
    }

    set targets(targets: any[]) {
        this._targets = targets;
    }
    set index(index: number | "tap") {
        this._index = index;
    }
    get index(): number | "tap" {
        return this._index;
    }
    get item(): ItemCard {
        return this._item;
    }

    isFeasible(game: Game): boolean {
        const me = this.me;
        if (!me.canIActivateThisTurn) return false;
        if(!this._item.activeEffectList.some(e => this._allows(e.index) && TargetBuilder.validTargetExists(game, me, this._item, e.index, e.visualEffectBox.startIndex) === true)) return false;
        return game.actions.canActivate(this._item, me) === true;
    }
}

export class CancelPurchaseAction extends Action {
    constructor(me: Player) {
        super(ActionType.CANCEL_PURCHASE, async (game) => {await game.actions.cancelPurchase(me)}, me);
    }

    isFeasible(game: Game): boolean {
        const me = this.me;
        return game.actions.canCancelPurchase(this.me) && me.isEngagedInPurchase;
    }
}

// todo: randomize item targets and index.
export class Bot {
    /**
     * Uses of one ability of one item a turn, at most, by default: a cheap ability used over and over ("Put a counter on
     * this:", each use adding a delayed effect) makes long turns, and stacks, that test nothing more.
     */
    static readonly MAX_SAME_ABILITY_USES_PER_TURN = 3;
    private _game: Game;
    private _me: Player;
    private _maxNbActivationsPerTurn: number = 100; // To avoid long loops.
    public _useItemThisTurnCount: number = 0;
    private _maxSameAbilityUses: number;
    /** This turn's uses of each ability, by item (globalId) and ability index. */
    private _abilityUses = new Map<string, number>();
    private _turnId: number | undefined = undefined;

    /** @param maxSameAbilityUses uses of one ability of one item a turn, at most (Infinity: no limit, as bots had before). */
    constructor(game: Game, me: Player, maxSameAbilityUses: number = Bot.MAX_SAME_ABILITY_USES_PER_TURN) {
        this._game = game;
        this._me = me;
        this._maxSameAbilityUses = maxSameAbilityUses;
    }

    /** The counts of this turn: a new turn starts them again. */
    private startTurnCounts(): void {
        const turnId = this._game.turnHandler.turnId;
        if (turnId === this._turnId) return;
        this._turnId = turnId;
        this._abilityUses.clear();
        this._useItemThisTurnCount = 0;
    }

    private static abilityKey(item: ItemCard, index: number | "tap"): string {
        return `${item.globalId}:${index}`;
    }

    /** Whether the bot may still use this ability of the item this turn. */
    mayUse(item: ItemCard, index: number | "tap"): boolean {
        this.startTurnCounts();
        return (this._abilityUses.get(Bot.abilityKey(item, index)) ?? 0) < this._maxSameAbilityUses;
    }

    /**
     * Picks one of the item's abilities the bot may still use this turn, with random valid targets, and counts the use.
     * @returns false when there is none (none it may use has valid targets, or can be paid).
     */
    chooseUse(action: UseItemAction): boolean {
        const chosen = TargetBuilder.buildRandomValidTargets(this._game, this._me, action.item, "inPlay", index => action.allows(index));
        if (typeof chosen === "string") return false;
        action.targets = chosen.targets;
        action.index = chosen.index;
        const key = Bot.abilityKey(action.item, chosen.index);
        this._abilityUses.set(key, (this._abilityUses.get(key) ?? 0) + 1);
        return true;
    }

    get game(): Game {
        return this._game;
    }

    get me(): Player {
        return this._me;
    }

    get allActions(): Action[] {
        // console.log(`Generating all possible actions for bot ${this._me.id} in with items:`, this._me.inPlay.filter(card => card.activeEffectList.length > 0).map(card => card.name));
        return [
            new DeclareAttackAction(this._me),
            new DeclarePurchaseAction(this._me),
            new EndTurnAction(this._me),
            new RollAction(this._me),
            new ResolveStackAction(this._me),
            ...this._me.hand.playableCards.map((card, index) => new PlayLootAction(this._me, index)),
            ...this._me.inPlay.filter(card => card.activeEffectList.length > 0).map(card => new UseItemAction(this._me, card as ItemCard, index => this.mayUse(card as ItemCard, index))),
            ...(this._me.isEngagedInCombat ? [new DeclareAttackOnEntityAction(this._me, "topDeck"), ...this.game.attackableEntities.map(e => new DeclareAttackOnEntityAction(this._me, e))] : []),
            new PurchaseAction(this._me),
            new CancelPurchaseAction(this._me),
        ];
    }  

    /**
     * Whether the action can be taken now, answering even when a check throws (a custom card's ability the engine can't
     * check): that action just isn't taken, the bot goes on with another.
     */
    static feasible(action: Action, game: Game): boolean {
        try {
            // It only reads the game: an item's walks through its targets, made to list its abilities, are canActivate's.
            return TargetBuilder.withWalksRemembered(game, () => action.isFeasible(game));
        } catch (error) {
            if (!(error instanceof GameError)) console.error(`Could not check a bot action (${action.type}):`, error);
            return false;
        }
    }

    get randomFeasibleAction(): Action | null {
        this.startTurnCounts();
        const all = this.allActions;
        shuffle(this._game.random, all);
        for(const action of all) {
            if(Bot.feasible(action, this.game) && (action.type !== ActionType.USE_ITEM || this._useItemThisTurnCount < this._maxNbActivationsPerTurn)) {
                if(action.type === ActionType.USE_ITEM)
                    this._useItemThisTurnCount++;
                return action;
            }
        }
        return null;
    }

    get playableActions(): Action[] {
        const playableActions: Action[] = [];
        const allActions = this.allActions;
        
        for (const action of allActions) {
            if (Bot.feasible(action, this.game)) {
                playableActions.push(action);
            }
        }
        
        return playableActions;
    }
}