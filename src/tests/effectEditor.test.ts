import { describe, expect, it } from "bun:test";
import {
    ALL_LEAVES, CARD_ABILITIES, cardKind, CHOICE_LEAVES, COSTS, ENTERS_AS_ITEM, NOT_OFFERED, renderAbility, TRIGGERS, validateAbility,
    type AbilityNode, type CardKind, type EffectNode,
} from "@/shared/effectCatalogue";
import { readAbility, stopHint, suggest, type Suggestion } from "@/shared/effectEditor";
import type { CustomCard } from "@/shared/customCards";
import { BASE_CARDS } from "@/models/handlers/cardHandler";
import { strictEnglish } from "@/utils/englishMessages";
import { layoutFree } from "../../scripts/effectCatalogueText";
import { REBUILT } from "./catalogueRebuilt";

// The effect editor (src/shared/effectEditor.ts): it reads what the catalogue writes, and suggests what fits.

const leaf = (id: string, ...n: number[]): EffectNode => ({ kind: "leaf", id, ...(n.length ? { n } : {}) });
const gain = leaf("gain-xc", 1);
/** stopHint, in English. */
const hint = (text: string, kind: CardKind, stop: number) => {
    const message = stopHint(text, kind, stop);
    return message && strictEnglish(message);
};

/** The text reads back as a valid tree, written the same way. */
function readsBack(ability: AbilityNode, kind: CardKind): string | undefined {
    const text = renderAbility(ability);
    const { readings, stop } = readAbility(text, kind);
    const best = readings[0];
    if (!best) return `${JSON.stringify(text)}: not read (stops at ${stop}: ${JSON.stringify(text.slice(stop ?? 0, (stop ?? 0) + 30))})`;
    if (best.issues.length > 0) return `${JSON.stringify(text)}: read with issues: ${strictEnglish(best.issues[0]!.message)}`;
    if (best.text !== text) return `${JSON.stringify(text)}: read as ${JSON.stringify(best.text)}`;
    return undefined;
}

describe("Reading", () => {
    it("reads back every leaf, lasting ability, trigger and cost", () => {
        const failures: string[] = [];
        const n = (slots?: readonly (readonly [number, number, string])[]) => slots?.map(([min, max]) => Math.min(max, Math.max(min, 2))) ?? [];
        for (const l of ALL_LEAVES) {
            if (NOT_OFFERED[l.id] || CHOICE_LEAVES.has(l.id)) continue;
            const tries: [CardKind, AbilityNode][] = l.kind === "static"
                ? (["item", "monster", "room"] as const).map(kind => [kind, { kind: "static", id: l.id, n: n(l.slots) }])
                : [["item", { kind: "tap", effect: leaf(l.id, ...n(l.slots)) }], ["loot", { kind: "play", effect: leaf(l.id, ...n(l.slots)) }],
                    ["event", { kind: "event", effect: leaf(l.id, ...n(l.slots)) }], ["monster", { kind: "trigger", id: "this-dies", effect: leaf(l.id, ...n(l.slots)) }],
                    ["item", { kind: "tap", effect: { kind: "choose", who: "player", link: "then", effect: leaf(l.id, ...n(l.slots)) } }],
                    ["item", { kind: "tap", effect: { kind: "roll", results: [{ from: 1, to: 3, effect: leaf(l.id, ...n(l.slots)) }, { from: 4, to: 6, effect: gain }] } }]];
            const valid = tries.find(([kind, a]) => validateAbility(a, kind).length === 0);
            if (!valid) continue; // only after another effect, or about what a trigger gives: see the official abilities below
            const why = readsBack(valid[1], valid[0]);
            if (why) failures.push(why);
        }
        for (const t of TRIGGERS) {
            const probe = t.on.includes("p") && !t.as ? gain : leaf("the-active-player-gains-xc", 1);
            for (const kind of ["item", "monster", "room"] as const) {
                const a: AbilityNode = { kind: "trigger", id: t.id, n: t.slots?.map(([min]) => min), effect: probe };
                if (validateAbility(a, kind).length === 0) { const why = readsBack(a, kind); if (why) failures.push(why); break; }
            }
        }
        for (const c of COSTS) {
            const a: AbilityNode = { kind: "paid", cost: { id: c.id, n: c.slots?.map(([min]) => min) }, effect: gain };
            if (validateAbility(a, "item").length === 0) { const why = readsBack(a, "item"); if (why) failures.push(why); }
        }
        expect(failures).toEqual([]);
    });

    it("reads back the logic: sequences, conditions, choices, rolls, timed effects, items, souls, levels", () => {
        const abilities: [CardKind, AbilityNode][] = [
            ["item", { kind: "tap", effect: { kind: "sequence", link: "then", parts: [leaf("loot-x", 1), gain] } }],
            ["item", { kind: "tap", effect: { kind: "sequence", link: "period", parts: [leaf("loot-x", 1), { kind: "sequence", link: "then", parts: [gain, leaf("loot-x", 2)] }] } }],
            ["item", { kind: "tap", effect: { kind: "sequence", link: "and", parts: [leaf("loot-x", 1), leaf("discard-a-loot-card")] } }],
            ["item", { kind: "tap", effect: { kind: "conditional", link: "otherwise", first: { kind: "youMay", effect: leaf("discard-a-loot-card") }, second: gain } }],
            ["item", { kind: "tap", cost: { id: "pay-coins", n: [3] }, effect: { kind: "chooseOne", options: [leaf("loot-x", 1), gain, leaf("deal-x-damage-to-a-monster", 1)] } }],
            ["item", { kind: "paid", cost: { id: "remove-counters", n: [1] }, effect: { kind: "roll", times: 2, results: [{ from: 1, to: 2, effect: leaf("loot-x", 1) }, { from: 3, to: 6, effect: gain }] } }],
            ["monster", { kind: "trigger", id: "this-dies", effect: { kind: "roll", by: "activePlayer", results: [{ from: 1, to: 6, effect: leaf("the-active-player-gains-xc", 3) }] } }],
            ["item", { kind: "tap", effect: { kind: "choose", who: "anotherPlayer", link: "period", effect: leaf("loot-x", 2), they: true } }],
            ["item", { kind: "tap", effect: { kind: "choose", who: "playerOrMonster", link: "then", effect: leaf("deal-x-damage-to-them", 2) } }],
            ["loot", { kind: "play", effect: { kind: "atEndOfTurn", played: true, effect: { kind: "condition", id: "a-non-active-player-died", effect: leaf("return-this-to-the-hand-of-the-player-who-played-it") } } }],
            ["item", { kind: "tap", effect: { kind: "tillEndOfTurn", n: [1, 2], effect: leaf("deal-x-damage-to-each-monster", 1) } }],
            ["monster", { kind: "trigger", id: "attacking-player-rolls", n: [2], effect: { kind: "youMay", effect: leaf("discard-a-loot-card") } }],
            ["item", { kind: "level", level: 4, ability: { kind: "static", id: "x-atk", n: [1] } }],
            ["monster", { kind: "soul", ability: { kind: "trigger", id: "start-of-your-turn", effect: leaf("loot-x", 1) } }],
            ["event", { kind: "entersAsItem" }],
        ];
        for (const r of REBUILT) {
            const json = BASE_CARDS.find(c => c.slug === r.slug) as unknown as { type: string; subtype?: string; trinket?: boolean };
            const kind = cardKind({ type: (json.type === "eternal" || json.type === "character" ? "treasure" : json.type) as CustomCard["type"], subtype: json.subtype, trinket: json.trinket });
            const own = r.abilities.some(a => a?.kind === "entersAsItem") ? "item" : kind;
            for (const a of r.abilities) if (a) abilities.push([a.kind === "entersAsItem" ? kind : own, a]);
        }
        const failures: string[] = [];
        for (const [kind, a] of abilities) {
            expect(validateAbility(a, kind)).toEqual([]);
            const why = readsBack(a, kind);
            if (why) failures.push(why);
        }
        expect(failures).toEqual([]);
    });

    it("reads every official ability the catalogue builds (scripts/effectCatalogueCoverage.ts: 1073)", () => {
        let built = 0;
        let total = 0;
        for (const card of BASE_CARDS as unknown as { type: string; subtype?: string; trinket?: boolean; effectOutcome?: string[] }[]) {
            if (card.type === "bsoul") continue;
            const kind = cardKind({ type: (card.type === "eternal" || card.type === "character" ? "treasure" : card.type) as CustomCard["type"], subtype: card.subtype, trinket: card.trinket });
            const abilities = card.effectOutcome ?? [];
            const entersAsItem = kind === "event" && abilities.some(t => layoutFree(t) === layoutFree(ENTERS_AS_ITEM));
            for (const text of abilities) {
                total++;
                const own = entersAsItem && layoutFree(text) !== layoutFree(ENTERS_AS_ITEM) ? "item" : kind;
                const best = readAbility(text, own).readings.find(r => r.issues.length === 0 && layoutFree(r.text) === layoutFree(text));
                if (best) built++;
            }
        }
        expect(total).toBe(1103);
        expect(built).toBeGreaterThanOrEqual(1073);
    }, 120_000);

    it("says where a text stops being one of the catalogue", () => {
        const { readings, stop } = readAbility("[Tap Effect] Loot 1, then dance.", "item");
        expect(readings).toEqual([]);
        expect(stop).toBe("[Tap Effect] Loot 1, then ".length);
    });

    it("reads a text typed loosely: case, spaces, no final period, \"c\" for ¢", () => {
        const r = readAbility("[tap effect]   gain 3c,  then LOOT 1", "item").readings[0]!;
        expect(r.issues).toEqual([]);
        expect(r.text).toBe("[Tap Effect] Gain 3¢, then loot 1.");
    });

    it("reads \"cents\" and \"coins\" as ¢, and spaces in faces and bonuses", () => {
        expect(readAbility("[Tap Effect] Gain 3 cents", "item").readings[0]?.text).toBe("[Tap Effect] Gain 3¢.");
        expect(readAbility("Gain 2 coins and loot 1", "loot").readings[0]?.text).toBe("Gain 2¢ and loot 1.");
        const spaced = readAbility("Roll -\n1 - 3 : Loot 1.\n4-6: Gain 1 ¢.", "loot").readings[0]!;
        expect([spaced.issues, spaced.text]).toEqual([[], "Roll-\n1-3: Loot 1.\n4-6: Gain 1¢."]);
    });

    it("keeps each option and each result on its line, and reads what can't be one so that the validator says why", () => {
        const five = readAbility("Choose one-\nGain 1¢.\nLoot 1.\nTake 1 damage.\nGain 2¢.\nLoot 2.", "loot").readings[0]!;
        expect(five.issues.map(i => strictEnglish(i.message))).toContain("\"Choose one\" has 4 options at most.");
        const nested = readAbility("[Tap Effect] Choose one-\nRoll-\n1-6: Loot 1.\nGain 1¢.", "item").readings[0]!;
        expect(nested.issues.map(i => strictEnglish(i.message))).toContain("Can't be inside an option or a roll's result.");
        // A line that isn't a result is no longer read as the end of the result before it.
        const text = "Roll-\n1-3: Gain 3¢.\nGain 1¢";
        const { readings, stop } = readAbility(text, "loot");
        expect([readings, stop]).toEqual([[], "Roll-\n1-3: Gain 3¢.\n".length]);
        expect(hint(text, "loot", stop!)).toBe("Doesn't read from here: each result of a roll starts with its faces (\"4-6:\").");
    });

    it("says why a text stops: what it needs first, or what could go on there", () => {
        const bare = readAbility("Gain 3¢", "item");
        expect(hint("Gain 3¢", "item", bare.stop!)).toBe("On an item, an effect needs \"[Tap Effect]\", \"[Paid Effect]\" and a cost, or a trigger (\"At the start of your turn, \") before it.");
        expect(hint("Deal 2 damage to a monster", "monster", readAbility("Deal 2 damage to a monster", "monster").stop!)).toBe("On a monster, an effect needs a trigger (\"When this dies, \") before it.");
        // It stops at the word that doesn't read, not before the effect.
        const cards = "[Tap Effect] gain 3 cards";
        const { stop } = readAbility(cards, "item");
        expect(stop).toBe("[Tap Effect] gain 3 ".length);
        expect(hint(cards, "item", stop!)).toContain("\"Gain 3¢\"");
        // Unfinished: nothing to say.
        expect(hint("[Tap Effect] Loot 1, then", "item", readAbility("[Tap Effect] Loot 1, then", "item").stop!)).toBeUndefined();
    });

    it("gives the issues of a text the catalogue reads but the engine wouldn't run", () => {
        const r = readAbility("When this dies, you may loot 1.", "monster").readings[0]!;
        expect(r.issues.map(i => strictEnglish(i.message))[0]).toContain("A monster doesn't roll, decide or pick an option");
    });
});

describe("Suggestions", () => {
    const at = (text: string, kind: CardKind) => suggest(text, text.length, kind);
    /** The suggestion, its issue in English. */
    const find = (list: Suggestion[], insert: string) => {
        const found = list.find(s => s.insert === insert);
        return found && { ...found, issue: found.issue && strictEnglish(found.issue) };
    };

    it("starts an ability with what the card can have", () => {
        const item = at("", "item");
        expect(find(item, "[Tap Effect] ")?.issue).toBeUndefined();
        expect(find(item, "At the start of your turn, ")?.issue).toBeUndefined();
        expect(find(item, "+1 [atk]")?.issue).toBeUndefined();
        expect(find(item, "While you control this soul, ")).toBeUndefined();
        const monster = at("", "monster");
        expect(find(monster, "While you control this soul, ")?.issue).toBeUndefined();
        expect(find(monster, "[Tap Effect] ")).toBeUndefined();
        // A trigger a monster can't have is there, with why.
        expect(find(monster, "At the start of your turn, ")?.issue).toBe("A trigger about the player who controls the card: it doesn't fit a monster.");
        // A loot card: its effect.
        expect(find(at("", "loot"), "Loot 1")?.issue).toBeUndefined();
    });

    it("completes the text being typed, with its numbers", () => {
        const text = "[Tap Effect] Deal 2 dam";
        const s = find(at(text, "item"), "Deal 2 damage to a monster")!;
        expect(s.from).toBe("[Tap Effect] ".length);
        expect(s.issue).toBeUndefined();
        expect(s.insert.slice(...s.numbers[0]!)).toBe("2");
        // Words found anywhere in a text, when no text starts with them.
        const search = at("[Tap Effect] spider counter", "item");
        expect(search.some(sg => sg.search && sg.label.includes("spider counter"))).toBe(true);
    });

    it("goes on after a complete effect: \", then\", \". \", \"and\", the end", () => {
        const list = at("[Tap Effect] Loot 1", "item");
        for (const insert of [", then ", ". ", " and ", "."]) expect(find(list, insert)?.issue).toBeUndefined();
        expect(find(list, ". If you do, ")?.issue).toBeUndefined();
        // "Otherwise" follows "you may".
        expect(find(list, ". Otherwise, ")?.issue).toBe("\"Otherwise\" follows a \"you may\".");
        expect(find(at("[Tap Effect] You may loot 1", "item"), ". Otherwise, ")?.issue).toBeUndefined();
    });

    it("says what fits after a choice: what happens to the chosen one", () => {
        const list = at("[Tap Effect] Choose a player, then ", "item");
        expect(find(list, "deal 1 damage to them")?.issue).toBeUndefined();
        expect(find(list, "loot 1")?.issue).toBe("Say what happens to the chosen player (\"them\", \"that player\").");
        const fitting = list.filter(s => s.role === "effect" && !s.issue);
        expect(fitting.length).toBeGreaterThan(5);
        expect(list.filter(s => s.role === "effect" && s.issue).length).toBeGreaterThan(fitting.length);
    });

    it("has a monster's ability not decide: \"you may\" doesn't fit, with why", () => {
        expect(find(at("When this dies, ", "monster"), "you may ")?.issue).toContain("A monster doesn't roll, decide or pick an option");
        expect(find(at("When this dies, ", "monster"), "the active player rolls-")?.issue).toBeUndefined();
    });

    it("writes a roll's results line by line, the faces from where the last one stopped", () => {
        expect(find(at("[Tap Effect] Roll-", "item"), "\n")?.issue).toBeUndefined();
        expect(find(at("[Tap Effect] Roll-\n", "item"), "1-6: ")?.issue).toBeUndefined();
        const after = "[Tap Effect] Roll-\n1-3: Loot 1.";
        expect(find(at(after, "item"), "\n")?.issue).toBeUndefined();
        expect(find(at(`${after}\n`, "item"), "4-6: ")?.issue).toBeUndefined();
        expect(find(at(`${after}\n`, "item"), "4: ")?.issue).toBeUndefined();
    });

    it("writes the ability of a card that becomes an item, then the wording of its kind of card", () => {
        const inside = at("Roll-\n1-4: Loot 1.\n5-6: This becomes an item with \"", "loot");
        expect(find(inside, "+1 [atk]")?.issue).toBeUndefined();
        const closed = at("Roll-\n1-4: Loot 1.\n5-6: This becomes an item with \"+1 [atk].", "loot");
        expect(find(closed, "\"\nGain it")?.issue).toBeUndefined();
        expect(find(closed, "\" and loses all other abilities. Gain it")?.issue).toBe("Written for another kind of card: the wording for a loot card.");
    });

    it("writes \"they …\" after \"choose another player.\" with \"you\" as \"they\"", () => {
        const list = at("[Tap Effect] Choose another player. They ", "item");
        expect(find(list, "recharge an item they control")?.issue).toBeUndefined();
    });

    it("checks what is written in an option or a roll's result where it is", () => {
        const options = at("[Tap Effect] Choose one-\n", "item");
        expect(find(options, "Gain 1¢")?.issue).toBeUndefined();
        expect(find(options, "Roll-")?.issue).toContain("no \"you may\", roll or choice");
        expect(find(options, "You may ")?.issue).toContain("no \"you may\", roll or choice");
        // The line break after "choose one-" fits: the second option isn't written yet.
        expect(find(at("[Tap Effect] Choose one-", "item"), "\n")?.issue).toBeUndefined();
        // After a result, the next line starts with its faces: an effect there would end the result before.
        const next = at("[Tap Effect] Roll-\n1-3: Gain 3¢.\n", "item");
        expect(find(next, "Gain 1¢")).toBeUndefined();
        expect(find(next, "4-6: ")?.issue).toBeUndefined();
    });

    it("offers an effect where it needs something before it, with what", () => {
        expect(find(at("Gain 3", "item"), "Gain 3¢")?.issue).toBe("On an item, an effect needs \"[Tap Effect]\", \"[Paid Effect]\" and a cost, or a trigger (\"At the start of your turn, \") before it.");
        expect(find(at("[Tap Effect] Gain 3", "item"), "Gain 3¢")?.issue).toBeUndefined();
    });

    it("finds a text by its words, with the numbers typed, and ¢ typed as cents", () => {
        const found = at("Each time you roll a 6, ", "item").find(s => s.label === "each time a player rolls a {0}, ");
        expect([found?.insert, found?.search, found?.issue]).toEqual(["Each time a player rolls a 6, ", true, undefined]);
        expect(at("gain 3 ce", "loot")[0]?.insert).toBe("Gain 3¢");
        // A text typed whole isn't searched for.
        expect(at("When this dies, ", "monster").some(s => s.search && s.from === 0)).toBe(false);
    });

    it("puts first, on a monster, the effects that say who does them", () => {
        const effects = at("When this dies, ", "monster").filter(s => s.role === "effect" && !s.issue);
        expect(effects.slice(0, 5).map(s => s.label).filter(l => !/^(the active player|each player)\b/.test(l))).toEqual([]);
    });

    it("every kind of card can start an ability", () => {
        for (const kind of Object.keys(CARD_ABILITIES) as CardKind[])
            expect(at("", kind).filter(s => !s.issue).length).toBeGreaterThan(10);
    });

    it("puts a space after a period typed right before, and blames what follows an effect that must come last", () => {
        // "reveal it." is a valid ability by itself: what follows it is what makes it wrong.
        const list = at("[Tap Effect] Choose a player. They give you a loot card. reveal it.", "item");
        const discard = list.find(s => s.label === "discard a loot card")!;
        expect(discard.insert).toBe(" Discard a loot card");
        expect(discard.issue && strictEnglish(discard.issue)).toBe("Has several sentences: put it last, or join with \", then\".");
        expect(find(at("[Tap Effect] Loot 1.", "item"), " Gain 1¢")?.issue).toBeUndefined();
    });

    it("ends a roll's last line at the quote that closes the ability of a card that becomes an item", () => {
        const text = "This becomes an item with \"At the start of your turn, roll-\n1-3: Loot 1.\n4-6: Gain 1¢\"\ngain it";
        // Read, so it is the validator that says why: not where the reading stops.
        expect(readAbility(text, "loot").readings[0]?.issues.map(i => strictEnglish(i.message))).toEqual(["Takes several lines: the item's ability is written on one line."]);
        // Unfinished, not wrong: read up to its end.
        const open = "Roll-\n5-6: This becomes an item with \"+1 [atk].";
        expect(readAbility(open, "loot").stop).toBe(open.length);
    });

    it("writing only what fits gives a valid ability: random walks through the suggestions", () => {
        let seed = 5;
        const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
        const kinds = Object.keys(CARD_ABILITIES) as CardKind[];
        const failures: string[] = [];
        let valid = 0;
        for (let run = 0; run < 140; run++) {
            const kind = kinds[run % kinds.length]!;
            let text = "";
            for (let step = 0; step < 14; step++) {
                const best = readAbility(text, kind).readings[0];
                const fits = at(text, kind).filter(s => !s.issue && !s.search);
                if ((best?.issues.length === 0 && rand(3) === 0) || fits.length === 0) break;
                const s = fits[rand(Math.min(fits.length, 25))]!;
                text = text.slice(0, s.from) + s.insert;
            }
            const r = readAbility(text, kind);
            const best = r.readings[0];
            if (best && best.issues.length > 0) failures.push(`${kind} ${JSON.stringify(text)}: ${strictEnglish(best.issues[0]!.message)}`);
            else if (best) valid++;
            // Not finished (the walk stopped there): read up to its end.
            else if ((r.stop ?? 0) < text.trimEnd().length) failures.push(`${kind} ${JSON.stringify(text)}: stops at ${r.stop}`);
        }
        expect(failures).toEqual([]);
        expect(valid).toBeGreaterThan(100);
    }, 60_000);
});
