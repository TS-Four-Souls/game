# Rules audit — differences between `extended_rules.md` and the engine

Audit of 2026-12-01. Numbers are stable identifiers: don't renumber, tick or annotate instead.

Status: `[ ]` open · `[x]` fixed · `[R]` documented in `extended_rules.md` ("Four Online Souls" section or corrected rule) · `[P]` fix proposed, awaiting decision · `[-]` deferred · `[~]` omitted (won't fix).

Tags: **Bug** changes outcomes now · **Minor** small deviation · **Simpl.** digital shortcut · **Missing** not implemented · **Added** not in the rules · **Default** a parameter default differs · **Latent** wrong but no current card hits it. ✔ = re-checked in the code, (probe) = reproduced in a test.

Not differences (dropped): cancelling a death heals to 1 HP — matches the rulebook (Cancel, l.419).

## A. Priority, stack, triggers

- [R] 1. **Simpl. ✔** No priority passing: only the active player resolves the stack; others may act any time (`resolveCooldown` defaults to 0); no pass after attack/purchase/end declarations nor between loot step and action phase; "nobody has priority" windows not enforced. → documented as "Four Online Souls" rule.
- [x] 2. **Bug** Simultaneous triggers not ordered (game first, then players in turn order from the active player). → Fixed: `Stack.reorderStack` sorts the triggered abilities of one event by controller (`Stack.controllerOf`: card owner, or the game for monsters/events/rooms/bonus souls), game at the bottom, then players via `TurnHandler.turnOrderFrom(active player)`; groups by controller (game group owned by the active player); dice rolls/damage in the batch no longer disable it. Remembering a player's chosen order as the next default is intended. Tests: `src/tests/triggerOrder.test.ts`.
- [-] 3. **Simpl.** Triggers are put on the stack the moment the event fires, not "the next time a player would receive priority"; never batched across events.
- [-] 4. **Simpl.** Triggered abilities choose targets / "choose one" on resolution (`selectionOnResolve=true` in the trigger parsers) → never fizzle on targets.
- [x] 5. **Missing (partial)** Fizzle: only loot re-checked its targets on resolve. → Fixed for activated abilities (↷/$ of items, characters, rooms, incl. Possession): `EffectOnStack` keeps its `Effect` and, on resolve, runs `targetStillValid` on the targets the cost didn't consume (`data.remaining`, against `effectTargetsSelector`, i.e. without the cost's selectors); fizzles if invalid. Triggered abilities still choose targets on resolution (see 4); non-attack dice rolls unchanged. Tests: `src/tests/fizzle.test.ts`.
- [ ] 6. **Minor** "If you do / Otherwise" part: targets chosen at activation, not on resolution (`effectParser.ts:2355`).
- [ ] 7. **Bug ✔** "then"/period chains stop at the first failing part: `combineSyncEffectFunctions` does `result && effect()` (`activeEffect.ts:3175`). r-flip with no back side: no recharge/discard/loot. Also effectParser 1406, 1707, 1766, 1802, 1927, 2171.
- [ ] 8. **Bug** Replacement effects use the stack: prevention family pushes cancellable `EffectOnStack` (`passiveEffect.ts` 79–222, 1179, 2435, 3000); "As your turn starts…" parsed as a trigger.
- [ ] 9. **Minor** Affected player can't choose the order of replacement effects (coin-gain replacements, Bum-bo).
- [ ] 10. **Bug** Cost inside a ↷ ability paid on resolution: Jar of Flies activatable with 0 counters.
- [ ] 11. **Bug** Item "can't activate" restrictions not enforced server-side (only rooms / UI) — e.g. room "only activate once a turn".
- [ ] 12. **Simpl.** Roll- outcome isn't a stack element and runs as the card's issuer, not the roller (`effectParser.ts:770`).
- [ ] 13. **Minor** Dice: extra `DiceWillRoll` element when some items are in play; roll loops to step 3 even if the value didn't change (`stackElement.ts:270`); "rolls X" skipped if the roll fizzled or changed the turn (`game.ts:483`).
- [ ] 14. **Minor** Copied ability (Placebo, ? Card) runs inline instead of going on the stack.
- [ ] 15. **Added** Infinite-loop vote resets the stack; loot step and end of turn are cancellable stack objects.
- [ ] 16. **Minor** Win checked synchronously on soul gain, not between resolutions.
- [ ] 17. **Missing** Simultaneous win is never a tie.
- [ ] 18. **Minor** `win()` doesn't set `isGameOver`; engine keeps accepting actions.

## B. Turn structure

- [ ] 19. **Bug ✔** End phase order: room step (3) and till-end-of-turn expiry (4) run before the hand-size discard (2) (`stackElement.ts:561`, `game.ts:785`).
- [ ] 20. **Latent** Game-controlled objects never recharged in the recharge step.
- [ ] 21. **Bug** "Each round" uses the global round: rwz-focus LV2 can give a non-starting player 2 recharges between their own turns.
- [ ] 22. **Minor** Turn-ending effects do nothing during the end phase; a death in the end phase doesn't restart it.

## C. Attacking

- [ ] 23. **Bug ✔** Monster revealed from the deck never fires "attack declared on this": `on:attack:declared:monster` only emitted for slot monsters (`actionHandler.ts:145`). Pride, Dogma, Rag Mega, Sisters Vis, Grandparent; Ultra Greed's extra attack rolls.
- [ ] 24. **Minor** g2-pills "monsters you attack" modifier misses deck-revealed monsters.
- [ ] 25. **Minor** Deck attack: slot chosen before the reveal.
- [ ] 26. **Minor** Off-by-one slot check (`> length`, `actionHandler.ts:138`); bad index throws after the attack is consumed.
- [ ] 27. **Minor** Attack cancelled before target choice doesn't consume the attack.
- [ ] 28. **Possibly intentional** Forced attack on a specific target also clears a separate "any" requirement (test expects it).
- [ ] 29. **Minor** Attack continues if attacker/target is at 0 HP without dying.
- [ ] 30. **Minor** Pending `DiceWillRoll` attack rolls survive the end of the attack and fire roll triggers.
- [ ] 31. **Bug** "Attacking player misses" triggers fire on helpers' misses (r-charmed_globin cancel, rwz-peeper).
- [ ] 32. **Bug** Simultaneous lethal: player's death resolves first (rule: monster first). Mama Mega pushes player damage on top.
- [ ] 33. **Latent** Evasion not re-clamped to 1–6 after per-roll modifiers.
- [ ] 34. **Bug ✔** Ambush: no forced additional attack; slot chosen at play time.
- [ ] 35. **Bug ✔** Attackable player's evasion = lowest value instead of most recent effect (`player.ts:1047`).
- [ ] 36. **Missing** Team Up, Familiar, Dig keywords (no current card).

## D. Purchasing

- [~] 37. **Missing** No trigger window after a purchase target is chosen. → Omitted: no card reacts between choosing the target and paying.
- [x] 38. **Minor** Backing out of a declared purchase was only allowed if the first shop slot was unaffordable; with a shop discount (shop cheaper than the top of the deck) the player was forced to buy. → Fixed: `actionHandler.canCancelPurchase` allows it when any target (shop slot or top) is unaffordable (also used by the bot). Choosing an unaffordable target is still rejected rather than ending the purchase — same outcome. Tests: `src/tests/purchaseCancel.test.ts`.

## E. Slots and shop

- [ ] 39. **Simpl.** Slots refill instantly, not at the next priority.
- [ ] 40. **Bug ✔** Monster death steps 5/6 swapped: refill before soul/discard (`entityHandler.ts:338`); `Slots.discardTop` also refills before discarding.
- [ ] 41. **Minor** Rerolling a shop item that covers a card reveals the covered card instead of the top treasure.
- [ ] 42. **Bug (probe)** Shop items: "enters play" triggers don't fire on entering a shop slot, fire on purchase instead (Keeper's Box).
- [ ] 43. **Bug (probe)** "Enters play" effects re-fire on steal/give/swap: Keeper's Box 4→6 slots; "enters play deactivated" deactivates a stolen charged Mom's Shovel (R Key, Eden's Soul); Golden Trinket, Loot Card.

## F. Monster / object death

- [ ] 44. **Minor** No temporary holding zone; monster stays in its slot during steps 2–4.
- [ ] 45. **Bug ✔** Pre-/post-reward death triggers not distinguished; fixed rewards gained before death triggers resolve; roll rewards resolve before them.
- [ ] 46. **Minor** `on:death:rewards` fires before roll rewards resolve; shopItem reward goes on the stack (cancellable).
- [ ] 47. **Bug ✔** Gus's soul never gained; non-monster attackable objects don't follow the monster death steps (`entityHandler.ts:344`).
- [ ] 48. **Bug** Destroying an attackable item/room outside combat gives no rewards (Punching Bag).
- [ ] 49. **Minor** "Each time you kill a monster or player" (Head of the Keeper) fires on non-monster kills.
- [ ] 50. **Latent** No generic "return to slot" for monsters that can't be discarded.
- [ ] 51. **Minor** Eternal objects can die (death on stack, triggers and rewards fire).
- [ ] 52. **Bug** Kill doesn't set HP to 0 → preventing a kill-caused death leaves full HP instead of 1.
- [ ] 53. **Minor** 0 HP only detected after damage/HP payment; death pushed before `on:damage:taken` triggers.
- [ ] 54. **Minor** Heal allowed while own death is on the stack; cancelling that death then sets exactly 1 HP.
- [ ] 55. **Minor** Dead players can be healed.

## G. Player death

- [ ] 56. **Bug ✔** Unspecified-timing death triggers run after the penalty (rule: before): Girlfriend, Soulbond ("each time you die"), Golden Idol (victim can destroy it as penalty item), The Nail, Impostor, curse discard.
- [ ] 57. **Minor ✔** Penalty order: coin lost first; item/loot lost after deactivation.
- [ ] 58. **Minor** Dying active player's attack/purchase cancelled only after the pre-penalty triggers.
- [ ] 59. **Bug** Death can be undone after it started resolving: "cancel everything" in the pre-penalty window revives at 1 HP, no penalty/rewards; it also drops the End step → dead active player's turn never ends.
- [ ] 60. **Minor** Curse discard-on-death doesn't use the stack.

## H. Damage

- [ ] 61. **Bug** "Takes damage" credits the issuer, not the game: XVI The Tower kill counts as "killed by another player" (The Nail), skews stats.
- [ ] 62. **Bug ✔** "Deal combat damage" triggers (Abel, Brimstone) fire when damage is pushed, even if prevented (`entityHandler.ts:476`).
- [ ] 63. **Bug ✔** Replacing a character erases marked damage (2-HP player with 1 damage → 2/2) (`cardHandler.ts:1244`).

## I. "Each" ordering and voting

- [ ] 64. **Bug ✔** "Each player dies / takes damage" resolves last seat first, not turn order from the controller (`activeEffect.ts:3890`, 2729, 2774, 3043).
- [ ] 65. **Minor** Other "each player…" effects start from seat 0, not controller/active player (decides who draws which loot).
- [ ] 66. **Minor** "Each monster…": no chooser, fixed slot order.
- [ ] 67. **Minor** "Reroll each item you control": no order choice; "each item in play" seat order from 0; that room runs its steps in reverse of its text (`roomEffects.ts:530`).
- [ ] 68. **Simpl.** Voting is simultaneous, not in turn order.

## J. Gaining vs giving

- [x] 69. **Bug ✔** Stealing ¢ / forced giving fire "gain ¢" triggers (+X¢, Bum-bo, Magnet, room "each other player gains that much"); "can't make you lose ¢" blocks steals; steal emits no `on:coin:given` (Social Goals). → Explained: rules (Gaining and Giving, Steal, Lose ¢): stealing ¢ is the target *giving* you ¢, not you gaining ¢ from the game's pool, and it isn't the target *losing* ¢ (lose = back to the game's pool). Engine: `stealCoins` = `loseCoins("effect")` + `gainCoins(source)`, and a forced give (`forceGiveCoins` with `forcedBy`) also calls `gainCoins` with the card as source, so both fire `on:coin:gained` (+x¢ replacements, Bum-bo leveling up instead, "the first time you would gain ¢ on each of your turns") and `on:coin:gained:after` (Equality: each other player gains that much). Rib of Greed ("can't make you lose ¢") cancels steals, since they go through `loseCoins` with reason `effect`. A steal emits no `on:coin:given`, so Social Goals' "give 6¢ at one time" ignores it. Only voluntary gifts (source `"gift"`) skip the gain triggers. → Fixed: steals and gives (`stealCoins`, `forceGiveCoins`, accepted gifts) are a transfer (`Game.transferCoins`): no `on:coin:gained`/`lost` events, only `on:coin:given` (with `forcedBy`, the stealing card for a steal). So no +x¢ (Counterfeit Penny), Bum-bo, Magnet, Equality or "first time you would gain ¢" on them, and Rib of Greed no longer stops steals. "Have x¢" checks also listen to `on:coin:given`: Soul of Greed (25¢), "while you have x¢" (Empty Vessel). Social Goals' give goal now sees steals. Tests: `src/tests/gainGive.test.ts`.
- [x] 70. **Bug** Giving/stealing a soul fires "gain soul" triggers (Haunted); "can't gain souls" destroys a stolen soul. → Explained: not the rules' behaviour. Gaining a soul ≠ being given/stealing one (rules l.102 and Gaining and Giving; Focus says "each time you gain or are given a soul", so the two are distinct). Engine: `stealSoul`/`give` call `addSoul`, which emits `on:soul:gained`: Haunted! ("each time a player gains a soul, skip next turn") hits a thief, and All Hallows' Eve / Curse Of The Soulless ("can't gain souls") discard a stolen or given soul instead of allowing it. Fix would need a separate "given" path (and the win check on it). → Fixed: `addSoul(..., given)`; `give`/`stealSoul` pass `given = true`, flagged on `on:soul:gained(:before)` (`OnSoulGainedOrRemovedData.given`). Abilities about *gaining* ignore given souls: "can't gain souls" (All Hallows' Eve, Curse Of The Soulless), Haunted!, Charmed Monstro ("would gain this soul"), Mom's Heart ("when a player gains this soul"). Abilities about controlling souls still see them: win check, soul counts (Soul of Envy, "x+ souls" stats, fewest souls rooms, Cube of Meat), and Focus ("gain or are given"). Tests: `src/tests/gainGive.test.ts`.
- [x] 71. **Bug** Reroll grants a treasure even when the destruction was replaced. → Fixed: `cardHandler.destroyAndGetDestroyed` returns the cards actually destroyed after replacement effects; `reroll` gives the treasure only if the item is among them (The Chest becoming a soul, Bag Lunch getting a counter). Tests: `src/tests/destroyDiscard.test.ts`.
- [~] 72. **Minor** Multi-card destroy is all-or-nothing. → Checked: the rules destroy each object that can be (eternal ones just stay, l.540); the engine refuses the whole batch if one card is invalid. Unreachable today: multi-card callers already filter eternals (Magic Skin "destroy it and all other items you control", R Key "destroy all souls"), and Contract From Below's "Destroy 2 items you control" is a cost, where all-or-nothing is right. Only left: a batch containing a card already destroyed in response. → Omitted.
- [x] 73. **Minor** `eachNonActivePlayerDiscardsLoot` bypasses "can't make you discard". → Fixed: it discards through `discardFromHandAtIndex("effect")`, and players who can't be made to discard (`cardHandler.canBeMadeToDiscardLoot`) aren't asked to choose (Rag Mega). Also `eachOtherPlayerDiscardsLootEffect` stopped making the next players discard once one couldn't (`success && discard(...)`). Tests: `src/tests/destroyDiscard.test.ts`.
- [ ] 74. **Low confidence** "Discard x and lose x": coins lost after a partial discard. → Checked: only Curse Of The Hollow ("discard x loot cards and lose x cents, where x is the number of souls you control"). Losing x¢ after discarding fewer cards is right: "and", not "If you do" (rules l.651), and you do as much as you can. Not a difference.
- [x] 75. **Minor** Eternal doesn't block put-into-discard; `addSoul` clears eternal permanently. → Fixed: `cardHandler.discard` refuses an eternal card in play (`cardHandler.isInPlay`: item, soul, curse, monster in a slot, active room). `addSoul` still makes the soul non-eternal but keeps the card's Eternal in `Card.eternalOutsideSoul`, given back by `removeSoul`. (An eternal object staying eternal as a soul is still simplified: the only eternal item that becomes a soul, The Bone, loses all abilities.) Tests: `src/tests/destroyDiscard.test.ts`; `standIns.test.ts` takes Grubfather out of play before discarding it.

## K. Counters, levels, copying

- [x] 76. **Bug** Monster counters never removed on leaving play (bounty persists in discard). Note: card at `monsterEffects.ts:681` relies on this. → Fixed: counters are forgotten (`CounterHandler.clear`, no counter events: the `Monster` entity holding DC/HP modifiers such as Bow And Arrow's is replaced anyway) when a card enters a slot as a new monster (`Encounters.createMonsterAtSlot`, so a covered-then-revealed monster has none) or becomes a curse, and when it leaves play: `obtainMonsterSoulOrDiscard` (after its death triggers, which may read them: Ballos, Teratoma, Bow And Arrow's payout), `removeCurse`, and any card put into a deck or discard pile (`Deck.addCardAtPosFromTop`/`addDiscardTop`). Social Goals' display counter is gone once the room is in the discard. Tests: `src/tests/counters.test.ts`.
- [x] 77. **Bug** Starting counters not re-applied on re-entry (Dead Cat 9 → 0 → 0); Modeling Clay copies too. → Fixed: "starts with x counters / at level x" is guarded by `Card.startingCountersGiven` instead of "counter already defined". It is reset when the item leaves play (`removeInPlay`, which now also forgets its counters: `CounterHandler.clear`) and when it becomes a copy of another card (restored with the original state), so a copy starts with them (Modeling Clay: its own counters + 9). Stealing, giving and swapping keep the flag and the counters; Battle Royale's "gives the active player the item" now transfers it as a change of control too (it removed the counters). Test: `src/tests/counters.test.ts`.
- [~] 78. **Minor** Named counters don't count as "counters" (checks read `"normal"`); bounty missing from add/remove list. → Explained: rules (Counters) say a named counter (gold, spider, gut, bounty) is still a "counter" for generic text, and "remove a counter" may remove a named one, but "put a counter" means a generic one. The engine reads/removes only `"normal"` for "x+ counters", "has counters", "remove a counter": e.g. Golden Trinket's gold counter on Spelunking Pack can't be paid with (and would end the copy), and Dead Cat with only a gold counter stops preventing damage. Playdough Cookie's list (`activeEffect.ts:3866`) lets you *put* a named counter (a gold one grants Golden Trinket's copy) and lacks bounty; the missing bounty is harmless (bounty only goes on monsters, Cookie targets items; Marbles uses the counters on the card). → Omitted, except Playdough Cookie, fixed: it let you put any counter type (normal, gold, spider, gut); "put a counter" now puts a generic counter only (a named type can only be removed: the type list is generic + the types on the item), so it can't give Golden Trinket a copy. Test: `src/tests/counters.test.ts`.
- [x] 79. **Minor** LV abilities go on the stack when reached; levels stored as generic counters. → Fixed (stack): `lvlXaddListenerEffect` switches the LV abilities on as soon as the level is reached and off when it drops, without a stack element (they are abilities the object has at that level, not triggers; all are synchronous). Levels are still generic counters (omitted with 78: only matters for named-counter interactions). Tests: `src/tests/counters.test.ts` (Levels); `blood_puppy die` no longer relies on the order of its LV8/LV10 start-of-turn triggers.
- [x] 80. **Bug ✔** Pop Pop's loot copy reused the original's targets/choice and issuer. → Fixed: the copy is controlled by Pop Pop's controller, who chooses its targets/choice as it is put on the stack (`TargetBuilder.buildTargetsOnResolve`, like Blank Card). Test: `src/tests/lootCopy.test.ts`.
- [x] 81. **Bug ✔** Cancelled loot copy went into the loot discard as a duplicate. → Fixed: `LootCardEffect.onCancel` only discards cards that can be discarded (copies can't). Test: `src/tests/lootCopy.test.ts`.
- [x] 82. **Latent** A card that becomes a copy kept its own triggered/static abilities. → Fixed: `becomesCopyOf(..., losesOwnAbilities)` unsubscribes them for "becomes a copy" effects (Modeling Clay, Diplopia, Lil Delirium, Undefined, Birthright) and `restore()` subscribes them again; "gains the abilities" (Is You) keeps them. Undefined's copy now ends at the very start of the turn so its own start-of-turn ability triggers. Test: `src/tests/mechanics/complexCopyBehavior.test.ts`.
- [~] 83. **Missing** HP/ATK/Eternal/Indomitable/level counters; "also named" replaces the name; Indomitable rooms. → Omitted: no current card uses them.
- [x] 84. **Minor** An ability granted by Glitch/Golden Trinket did nothing if its source had left play. → Fixed: the granted ability resolves anyway (its "choose a card" isn't a target: `Effect.checksTargetsOnResolve = false`, no fizzle). Test: `src/tests/Requiem/loots.test.ts`.

## L. Zones and card types

- [x] 85. **Bug (probe)** Flushed/discarded Ambush monster went to the monster discard as a monster; its loot card was lost. → Fixed: `Card.standsFor` marks a copy standing in for another card; `cardHandler.discard` and the `Deck` add methods send the original to its own discard instead (`cardHandler.discardStandIn`). The ambush's special on-death listener is removed. Tests: `src/tests/standIns.test.ts`.
- [x] 86. **Bug (probe)** Event that becomes an item (Grubfather, Golden Idol; also Balrog, Brea, Nightmare Tick) was in play and in the monster discard at once. → Fixed: `turnMonsterIntoItem` keeps the monster card out of the discard and the item stands for it; when the item leaves play, the monster card goes to the monster discard. Tests: `src/tests/standIns.test.ts`.
- [~] 87. **Minor** An event's multiple abilities are one stack object. → Omitted: low impact (5 events; only Fuck Bloat's order could matter).
- [~] 88. **Missing** Event leaving play doesn't remove its abilities from the stack (`encounters.ts:312` commented out). → Omitted: unreachable — event slots can't be chosen or flushed while their event resolves.
- [x] 89. **Minor** The Lost's character was stored as a soul object (shown among the soul cards). → Fixed: the character is no longer added to `player.souls`; `Player.totalSouls` adds the character's soul value. Test: `src/tests/misc.test.ts` (Character souls).
- [x] 90. **Minor** Characters are flagged Eternal (kept on purpose: it keeps them out of item selectors); "cards in play" excluded souls → Marbles couldn't target characters or souls. → Fixed: Marbles' selector (`selectNonEternalCardInPlay`) also offers characters and targetable souls. Test: `src/tests/Requiem/treasures.test.ts`.
- [x] 91. **Minor** Envy and Sloth bonus souls gained via the stack; if cancelled, never gainable. → Fixed: a cancelled Envy/Sloth effect marks the soul `granted` (given, no longer gainable, shown as such). Test: `src/tests/Requiem/bonusSouls.test.ts`.
- [~] 92. **Low confidence** A card leaving and returning as the same object wouldn't fizzle. → Omitted.

## M. Setup and variants

- [x] 93. **Minor (probe)** Starting room entered play after dealing (workaround for Laser Eye); Dice Room 2 → 3 cards instead of 6. → Fixed with 94: the room is placed and its "enters play" abilities resolve before dealing.
- [x] 94. **Minor** Eden's start trigger ran after dealing; starting loot was dealt via the loot action (fired loot events). → Fixed: `cardHandler.dealLoot` (no loot events); `atGameStartDecisions` resolves the starting room's abilities, then start-of-game abilities (Eden, Cain), then `dealStartingResources`, then the mini-draft. During setup (turn step `"settingUp"`, until the first turn starts), refilled monster slots follow the setup rule: events go to the bottom (e.g. Dice Room 5/6 discarding the monsters). Saved-log replays unaffected (draws don't consume random values). Tests: `src/tests/setupOrder.test.ts`.
- [x] 95. **Bug ✔** Mini-draft uses seat order, not turn order (wrong when Cain goes first). → Fixed: `miniDraft` uses `turnHandler.turnOrderFrom(currentPlayer)` and its reverse. Test: `src/tests/variants.test.ts`.
- [~] 96. **Default** Mini-draft off (rules recommend it for 1v1). → Omitted.
- [R] 97. **Default** 3+ player filter skipped in custom deck mode. → Intended: a custom deck is used as chosen. Documented (Four Online Souls › Game Parameters).

## N. Solo, co-op, challenges

- [R] 98. **Default** Bonus souls on in co-op (rules: none). → Intended: fixed parameter set, players change defaults. Documented (Four Online Souls › Game Parameters).
- [R] 99. **Default** Coin donation allowed, also between co-op characters (rules: no free giving). → Intended: fixed parameter set, players change defaults. Documented (Four Online Souls › Game Parameters).
- [R] 100. **Default** Timer off; when on it applies in any mode, and its countdown overwrites the `timer` setting. → Intended: fixed parameter set, players change defaults. Documented (Four Online Souls › Game Parameters).
- [x] 101. **Minor** "Room unchanged for a whole round" discard could fire a turn early when the room appeared mid-turn (that partial turn counted). → Fixed: `Rooms.registerTurnStart` (called in `startTurn` and for skipped turns) records the rooms in place; a turn only counts if the room was there when it started. Tests: `src/tests/coopRooms.test.ts`.
- [R] 102. **Missing** Optional souls-per-character cap. → Not enforced, documented (Four Online Souls › Unavailable Modes).
- [R] 103. **Added** Teams in general (2v2…). → Documented (Four Online Souls › Teams).
- [R] 104. **Missing** Four Souls Challenges (`slots/challenge.ts` is a stub). → Documented (Four Online Souls › Unavailable Modes).
- [R] 105. **Missing** Eden Only variant (workaround: pick Eden for everyone). → Documented (Four Online Souls › Unavailable Modes).

## Other bugs found (not rule differences)

- [x] 106. `giveCoins` threw when coin donation was off, even for card-forced transfers (Auction) → only voluntary gifts are refused now (`game.ts`). `initializeBonusSouls` threw (game over) with < 3 bonus souls → draws the ones available (`cardHandler.ts`). Tests: `src/tests/parameterEdgeCases.test.ts`. (Dropped: the reported "toggling `nbPlayerCardRestriction` doesn't recompute deck counts" was wrong — `setParameterByKey` recomputes; checked.)
- [x] 107. **Bug** A monster whose death or encounter set `afterEffect` to `"handled"`/`"nothing"` kept it: killed again later, it went nowhere (not discarded, no soul). E.g. Ballos's second death lost its 2 souls; Balrog/Brea/Nightmare Tick back from the discard; monsters put back into the deck. → Fixed: `MonsterCard.resetAfterEffect()` once `obtainMonsterSoulOrDiscard` or the event resolution used it (curses keep `"nothing"`). Test: `src/tests/counters.test.ts` (Ballos).
- [x] 108. **Bug** (reported on prod) Golden Trinket only had the abilities of gold-counter items its controller controlled (`issuer.inPlay`): an opponent's item with a gold counter was ignored, and an item that changed control kept being copied after losing its counter or leaving play. → Fixed: any item in play with a gold counter is copied, and the copy ends when its gold counters reach 0, wherever it is (`copyAbilitiesFromGoldCounterItemsEffect`). Tests: `src/tests/Requiem/loots.test.ts` (golden trinket: items with gold counters controlled by another player).
