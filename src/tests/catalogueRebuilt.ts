/**
 * Official cards rebuilt with the effect catalogue (CUSTOM_CARDS_PLAN.md §4.3). With CATALOGUE_REBUILT=1 (setupEnv.ts),
 * their abilities are the text the catalogue renders from these trees instead of the official text, so that the cards'
 * own tests check what the card maker builds:
 *
 *   CATALOGUE_REBUILT=1 bun test $(bun scripts/catalogueRebuiltTests.ts)
 *
 * - The 18 leaves the audit's games first saw do nothing (§4.1): each is on one of these cards.
 * - The cards built with "at the end of the turn, …", "till end of turn, each time …", "if a non-active player died, …",
 *   and the cards that become items.
 * - The souls with an ability ("while you control this soul, …": Delirium).
 *
 * The trees come from `bun scripts/effectCatalogueCoverage.ts --trees=…`. effectCatalogue.test.ts checks that each is
 * valid on its card and renders the official ability, layout aside (or with the official typo corrected: `typo`).
 */
import { renderAbility, type AbilityNode } from "@/shared/effectCatalogue";

export interface Rebuilt {
    slug: string;
    /** The tree of each ability, in order; null keeps the official text. */
    abilities: (AbilityNode | null)[];
    /** The test files about the card. */
    tests: string[];
    /** [official, canonical]: the official text has a typo the catalogue writes the canonical way. */
    typo?: [string, string];
}

const leaf = (id: string, ...n: number[]) => ({ kind: "leaf", id, n }) as const;

export const REBUILT: readonly Rebuilt[] = [
    // The 18 leaves.
    { slug: "box-teratoma", tests: ["src/tests/UnboxingOfIsaac/monsters.test.ts"], abilities: [
        { kind: "trigger", id: "this-takes-damage", effect: leaf("put-a-spider-counter-on-it") },
        { kind: "trigger", id: "this-dies", effect: leaf("the-active-player-deals-x-damage-divided-as-they-choose-to-any-n-2") }] },
    { slug: "r-marbles", tests: ["src/tests/Requiem/treasures.test.ts"], abilities: [
        { kind: "tap", effect: leaf("choose-a-non-eternal-card-in-play-put-a-counter-on-it-of-a-type") }] },
    { slug: "rwz-the_purple_shirted_eye_stabber", tests: ["src/tests/WarpZone/monsters.test.ts"], abilities: [
        { kind: "trigger", id: "end-of-each-turn", effect: leaf("if-the-active-player-played-a-loot-card-this-turn-this-deals-x-d", 1) }] },
    { slug: "rwz-quote", tests: ["src/tests/WarpZone/eternals.test.ts"], abilities: [
        { kind: "tap", effect: { kind: "sequence", link: "then", parts: [leaf("flip-an-eternal-item-you-control-if-able"), leaf("recharge-it")] } }] },
    { slug: "rwz-water_bottle", tests: ["src/tests/WarpZone/treasure.test.ts"], abilities: [
        { kind: "tap", effect: { kind: "roll", results: [
            { from: 1, to: 3, effect: leaf("roll-again") },
            { from: 4, to: 4, effect: { kind: "sequence", link: "period", parts: [leaf("roll-again"), leaf("deal-x-damage-to-a-monster-or-player", 1)] } },
            { from: 5, to: 5, effect: leaf("deal-x-damage-to-a-monster-or-player", 1) },
            { from: 6, to: 6, effect: leaf("if-it-is-your-turn-end-it-cancel-everything-that-hasn-t-resolved") }] } }] },
    { slug: "fsp2-distant_admiration", tests: ["src/tests/FourSoulsPlus2/treasures.test.ts", "src/tests/reveal.test.ts"], abilities: [
        { kind: "tap", effect: { kind: "choose", who: "anotherPlayer", link: "period", effect: { kind: "sequence", link: "then", parts: [
            leaf("they-give-you-a-loot-card-reveal-it"), leaf("you-must-play-that-loot-card-if-able-this-doesn-t-use-a-loot-pla")] } } }] },
    ...["b2-butter_bean", "fsp2-butter_bean", "r-butter_bean"].map((slug): Rebuilt => ({ slug, tests: ["src/tests/lootCard.test.ts"], abilities: [
        { kind: "play", effect: leaf("cancel-the-or-ability-of-an-item-or-a-loot-being-played") }] })),
    { slug: "r-friendly_ball", tests: ["src/tests/Requiem/treasures.test.ts", "src/tests/regressions/underThis.test.ts"], abilities: [
        { kind: "tap", effect: { kind: "chooseOne", options: [
            leaf("put-a-monster-not-being-attacked-under-this-if-there-are-no-card"), leaf("put-a-monster-from-under-this-in-a-monster-slot-not-being-attack")] } }] },
    { slug: "box-three_dollar_bill", tests: ["src/tests/UnboxingOfIsaac/treasures.test.ts"], typo: ["4-5;", "4-5:"], abilities: [
        { kind: "trigger", id: "you-would-deal-damage", effect: { kind: "roll", results: [
            { from: 4, to: 5, effect: leaf("you-heal-x-hp", 1) }, { from: 6, to: 6, effect: leaf("add-x-to-that-instance-of-damage", 1) }] } }] },
    { slug: "fsp2-poker_chip", tests: ["src/tests/FourSoulsPlus2/loots.test.ts", "src/tests/regressions/perTurnAbilities.test.ts"], abilities: [
        { kind: "trigger", id: "first-coin-gain-on-your-turn", effect: { kind: "roll", results: [
            { from: 1, to: 3, effect: leaf("gain-x-c-instead", 1) }, { from: 4, to: 6, effect: leaf("gain-double-the-number-of-c-you-would-ve-gained") }] } }] },
    { slug: "fsp2-20_20", tests: ["src/tests/FourSoulsPlus2/treasures.test.ts"], abilities: [
        { kind: "tap", effect: leaf("add-up-to-x-to-an-attack-roll", 2) }] },
    { slug: "b2-crystal_ball", tests: ["src/tests/treasures/various3.test.ts"], abilities: [
        { kind: "tap", effect: leaf("before-a-dice-is-rolled-choose-a-number-if-the-next-roll-is-that", 3) }] },
    { slug: "fsp2-red_candle", tests: ["src/tests/FourSoulsPlus2/treasures.test.ts"], abilities: [
        { kind: "tap", effect: leaf("before-a-dice-is-rolled-choose-a-number-till-the-end-of-turn-eac", 1) }] },
    { slug: "rwz-loot_card", tests: ["src/tests/WarpZone/loots.test.ts"], abilities: [
        { kind: "trigger", id: "enters-play", effect: leaf("loot-x", 1) },
        { kind: "trigger", id: "end-of-your-turn", effect: { kind: "youMay", effect: leaf("return-this-to-your-hand") } }] },
    { slug: "rwz-hubert_cumberdale", tests: ["src/tests/WarpZone/monsters.test.ts", "src/tests/regressions/awaits.test.ts"], abilities: [
        { kind: "trigger", id: "this-dies", effect: leaf("if-it-dealt-combat-damage-to-a-player-this-turn-put-it-in-a-mons") },
        { kind: "static", id: "when-this-dies-choose-another-player-they-die" }] },
    { slug: "r-red_vise", tests: ["src/tests/Requiem/rooms.test.ts"], abilities: [
        { kind: "trigger", id: "end-of-the-turn", effect: leaf("if-the-active-player-has-x-or-fewer-loot-cards-in-their-hand-the", 1, 1) }] },
    // Timed effects (Murder is one of the 18 too: "return this to the hand of the player who played it").
    { slug: "rwz-murder", tests: ["src/tests/WarpZone/loots.test.ts"], abilities: [
        { kind: "play", effect: leaf("players-can-be-attacked-till-end-of-turn-they-have-x-dc-for-the", 4) },
        { kind: "play", effect: { kind: "atEndOfTurn", played: true, effect: { kind: "condition", id: "a-non-active-player-died", effect: leaf("return-this-to-the-hand-of-the-player-who-played-it") } } }] },
    { slug: "g2-plan_c", tests: ["src/tests/GoldBox2/treasures.test.ts"], abilities: [
        { kind: "tap", effect: { kind: "conditional", link: "ifYouDo", first: leaf("destroy-this"), second: { kind: "sequence", link: "period", parts: [
            leaf("kill-a-monster"), { kind: "atEndOfTurn", effect: leaf("kill-all-players") }] } } }] },
    { slug: "g2-lemon_mishap", tests: ["src/tests/GoldBox2/treasures.test.ts"], abilities: [
        { kind: "tap", effect: { kind: "tillEndOfTurn", n: [1, 2], effect: leaf("deal-x-damage-to-each-monster", 1) } }] },
    // Cards that become items.
    { slug: "rwz-balrog", tests: ["src/tests/WarpZone/monsters.test.ts", "src/tests/standIns.test.ts"], abilities: [
        { kind: "trigger", id: "this-dies", effect: { kind: "becomesItem", card: "monster", ability: { kind: "tap", effect: {
            kind: "conditional", link: "ifYouDo", first: leaf("destroy-this"), second: leaf("kill-a-player-or-monster") } } } }] },
    { slug: "rwz-peeper", tests: ["src/tests/WarpZone/monsters.test.ts", "src/tests/attacking.test.ts"], abilities: [
        { kind: "trigger", id: "this-dies", effect: { kind: "becomesItem", card: "monster", it: true, ability: { kind: "static", id: "x-hp", n: [1] } } },
        { kind: "trigger", id: "when-attacking-player-misses", effect: leaf("cancel-the-attack") }] },
    { slug: "rwz-brea_in_distress", tests: ["src/tests/WarpZone/monsters.test.ts"], abilities: [
        { kind: "event", effect: { kind: "roll", results: [
            { from: 1, to: 4, effect: leaf("skip-your-next-turn") },
            { from: 5, to: 6, effect: { kind: "becomesItem", card: "event", ability: { kind: "static", id: "x-hp", n: [1] } } }] } }] },
    { slug: "rwz-nightmare_tick", tests: ["src/tests/WarpZone/monsters.test.ts"], abilities: [
        { kind: "event", effect: { kind: "roll", results: [
            { from: 1, to: 4, effect: leaf("you-die") },
            { from: 5, to: 6, effect: { kind: "becomesItem", card: "event", ability: { kind: "static", id: "when-you-would-roll-a-x-you-may-change-the-result-to-a-x-or-x", n: [1, 2, 3] } } }] } }] },
    { slug: "box-pills_2", tests: ["src/tests/UnboxingOfIsaac/loots.test.ts", "src/tests/Requiem/loots.test.ts"], abilities: [
        { kind: "play", effect: { kind: "roll", results: [
            { from: 5, to: 6, effect: { kind: "becomesItem", card: "loot", ability: { kind: "static", id: "prevent-the-first-x-damage-you-would-take-each-turn", n: [1] } } }] } }] },
    { slug: "box-pills_3", tests: ["src/tests/UnboxingOfIsaac/loots.test.ts"], abilities: [
        { kind: "play", effect: { kind: "roll", results: [
            { from: 5, to: 6, effect: { kind: "becomesItem", card: "loot", ability: { kind: "static", id: "x-atk", n: [1] } } }] } }] },
    { slug: "rwz-golden_idol", tests: ["src/tests/WarpZone/monsters.test.ts", "src/tests/Requiem/treasures.test.ts", "src/tests/deathSteps.test.ts"], abilities: [
        { kind: "entersAsItem" },
        { kind: "trigger", id: "end-of-your-turn", effect: leaf("gain-xc", 10) },
        { kind: "static", id: "other-players-may-attack-you-you-have-x-dc-for-the-attack", n: [4] },
        { kind: "static", id: "when-another-player-kills-you-give-this-to-them" }] },
    { slug: "rwz-grubfather", tests: ["src/tests/WarpZone/monsters.test.ts", "src/tests/standIns.test.ts"], abilities: [
        { kind: "entersAsItem" },
        { kind: "static", id: "while-you-control-x-or-more-non-eternal-items-monsters-have-x-dc", n: [1, 1] },
        { kind: "paid", cost: { id: "destroy-an-item" }, effect: leaf("give-this-to-another-player") }] },
    // Souls with an ability. Delirium says "while you control this soul" inside its trigger: the catalogue puts it first.
    { slug: "box-delirium", tests: ["src/tests/UnboxingOfIsaac/monsters.test.ts", "src/tests/regressions/cheats.test.ts", "src/tests/interactions/copy.test.ts"],
        typo: ["Each time you would deal damage while you control this soul, roll-", "While you control this soul, each time you would deal damage roll-"], abilities: [
        { kind: "soul", ability: { kind: "static", id: "each-time-you-would-deal-damage-roll-x-prevent-that-damage", n: [1] } }] },
    { slug: "box-delirium_2", tests: ["src/tests/UnboxingOfIsaac/monsters.test.ts"], abilities: [
        { kind: "soul", ability: { kind: "static", id: "your-death-penalty-item-is-chosen-at-random" } }] },
];

/** Puts the rendered texts in the official cards (before any game is made). */
export async function useRebuiltTexts(): Promise<void> {
    const { BASE_CARDS } = await import("@/models/handlers/cardHandler"); // not for scripts/catalogueRebuiltTests.ts
    for (const { slug, abilities } of REBUILT) {
        const card = BASE_CARDS.find(c => c.slug === slug);
        if (!card?.effectOutcome) throw new Error(`catalogueRebuilt: no card ${slug}`);
        abilities.forEach((ability, i) => { if (ability) card.effectOutcome![i] = renderAbility(ability); });
    }
}
