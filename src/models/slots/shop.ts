import { Game } from "@/models/game";
import { GameError } from "@/models/GameError";
import { type Deck, type TreasureCard } from "../cards";
import { Player } from "../entities/player";
import { Slots } from "./slots";
import { toSerializedTranslation } from "@/utils/translation";
/**
 * Manages the shop where players can purchase treasure cards.
 *
 * The Shop maintains a fixed number of slots that display cards from the treasure deck.
 * Empty slots are automatically filled from the deck. Players can purchase cards
 * from these slots or directly from the top of the deck.
 *
 * @example
 * ```typescript
 * const shop = new Shop(2, treasureDeck);
 * shop.purchase(player, 1, 10, game); // Purchase from slot 1 for 10 coins
 * shop.flush(); // Discard all current shop cards and refill
 * ```
 */
export class Shop extends Slots<TreasureCard> {
    _shopPrice: number;
    _topTreasurePrice: number;
    /**
     * Creates a new Shop instance.
     *
     * @param nbItemsInShop - Number of slots in the shop
     * @param deck - The treasure deck to draw cards from
     */
    constructor(nbItemsInShop: number, shopPrice: number, deck: Deck<TreasureCard>, private readonly _game: Game) {
        super(nbItemsInShop, deck);
        this._shopPrice = shopPrice;
        this._topTreasurePrice = shopPrice;
        this.fillEmptySpots();
    }

    /** A treasure revealed in a shop slot enters play: its "enters play" abilities apply (see shopItemEntersPlay). */
    override draw(position: number): void {
        super.draw(position);
        this._game.cardHandler.shopItemEntersPlay(this._slots[position]!.at(-1)!);
    }

    get itemsInShop(): (TreasureCard | undefined)[] {
        return this.cardsOnTop;
    }

    get topTreasurePrice(): number{
        return this._topTreasurePrice;
    }
    get shopPrice(): number{
        return this._shopPrice
    }

    set shopPrice(x: number){
        this._shopPrice = x;
    }

    /**
     * "The next shop item you purchase this turn costs x¢": the price of one player's next shop item (of anyone's
     * when player is null), till it is purchased or the turn ends. turnId: the turn it was given in.
     */
    readonly priceOverrides: { player: Player | null; price: number; turnId: number }[] = [];

    priceAt(idx: number | "top", player: Player)
    {
        if(idx === "top")
            return this._topTreasurePrice
        return this.shopItemPrice(player);
    }

    /** The price of a shop item (any slot) for this player: never below 0 (discounts larger than the price). */
    shopItemPrice(player: Player): number {
        const override = this.priceOverrides.find((o) => o.player === null || o.player === player);
        if (override) return Math.max(0, override.price);
        return Math.max(0, this.shopPrice + player.priceModifier);
    }

    /**
     * Purchases the top card of the treasure deck without seeing it.
     * The player pays the specified price and the card goes directly to their in-play area.
     * @param player - The player making the purchase
     * @param price - Cost in coins
     * @param game - The game instance
     * @returns True if purchase was successful (player had enough coins)
     */
    purchaseTopDeck(player: Player, price: number, game: Game): boolean {
        if (game.loseCoins(player, price, false, "purchase") === price) {
            const card = this._deck.draw();
            if (card) {
                game.cardHandler.addInPlay(player, card);
                player.purchase(card, "topDeck");
                return true;
            }
        }
        return false;
    }

    /**
     * Purchases a card from the shop.
     * Index 0 purchases from top of deck, index > 0 purchases from shop slots.
     * @param player - The player making the purchase
     * @param index - 0 for top deck, 1+ for shop slot (1-indexed)
     * @param price - Cost in coins
     * @param game - The game instance
     * @returns True if purchase was successful
     */
    purchase(player: Player, index: number | "top", price: number, game: Game): boolean {
        if (index === "top")
            return this.purchaseTopDeck(player, price, game);
        const card = this.itemsInShop[index];
        if (card === undefined)
            throw new GameError(`Cannot purchase from shop slot ${index}, it is empty. The deck has ${this._deck.cards.length} cards left.`
            , toSerializedTranslation("error.behaviorError", {error: `Cannot purchase from shop slot ${index}, it is empty. The deck has ${this._deck.cards.length} cards left.`}));
        if (game.loseCoins(player, price, false, "purchase") === price) {
            // Take the card out of the shop before it enters play, so enter-play listeners see a consistent shop.
            const slot = this._slots[index]!;
            slot.splice(slot.lastIndexOf(card), 1);
            game.cardHandler.addInPlay(player, card);
            player.purchase(card, "shop");
            this.fillEmptySpots();
            return true;
        }
        return false;
    }
}

