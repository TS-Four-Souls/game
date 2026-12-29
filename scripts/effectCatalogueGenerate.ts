/**
 * Writes src/shared/effectCatalogueLeaves.ts from the official usage and the audit of each parser text
 * (scripts/effectCatalogue.ts). Kept apart so that the rules are easy to read and change.
 */
import { writeFileSync } from "node:fs";
import type { Use } from "./effectCatalogue";
import type { RunResult } from "./effectAuditWorld";
import { Game } from "@/models/game";
import { GameParameters } from "@/models/gameParameters";
import { syncEffectParser } from "@/models/effects/parsing/effectParser";
import { catalogueLabels, instantiate } from "./effectAudit";
import { AUDITED_IN } from "./effectCatalogue";

interface AuditRow { fn: string; label: string; line: number; text: string; runs: Record<string, RunResult> }

/** Parser texts a custom card can't use, and why. The catalogue test checks that every other text is in the catalogue. */
export const EXCLUDED: Record<string, string> = {
    "pay x¢:": "a cost marker, not an effect",
    "[paid effect]": "a marker, not an effect",
    "": "an empty roll result",
    "note each goal as players complete them": "a room's bookkeeping",
};
/** Texts that name an official card: a custom set can't rely on that card being in the room. */
const NAMES_A_CARD = /\b(?:card|character|monster)s? named\b|cube of meat|ultra flesh kid/;

/** X that stands for a value the text explains ("where X is ..."), for texts no official card shows. */
const LITERAL_X: Record<string, boolean[]> = {
    "roll-\ngain x¢, where x is x times the result.": [true, true, false],
};

/** Where the automatic static/action rule is wrong (see `isStatic`). */
const KIND_OVERRIDES: Record<string, "static" | "action"> = {
    "look at the top x cards of the treasure deck and reveal one. this becomes a copy of the revealed card": "action",
    "if it had no counters on it, put a counter on it, and put it in a monster slot not being attacked": "action",
    "this gains x [atk]": "action",
    "this item can be attacked": "static",
    "x [atk]": "static",
    "x [hp]": "static",
    // The ability of the item Pills! becomes ("This becomes an item with "…""): its only use is in a loot card's text.
    "prevent the first x damage you would take each turn": "static",
};

/**
 * Where a lasting ability works, when the audit can't see it: the audit's item and room have no stats, so they can't be
 * attacked. Checked by the catalogue test with cards that have them.
 */
const WORKS_OVERRIDES: Record<string, string> = {
    "this item can be attacked": "ps",
    "this room can be attacked": "os",
    // "You" must be a player to be given ¢: the audit's monster never saw another player gain ¢ (the custom set fuzz did).
    "each time another player gains ¢, they must give you x¢": "ps pr ls lr es er os or",
    // "This takes damage" on a player's card is the player taking damage, and a player has no [dc] to gain.
    "every other time this takes damage each turn, it gains x [dc] till end of turn": "ms mr",
    // On a monster, "you" is the monster: it can't loot, nor choose (the audit's monster saw no death, no attack declared).
    "each time a player dies, before paying penalties, loot x": "ps pr ls lr es er os or",
    "if another player declares an attack on a monster, you may choose which monster they attack": "ps pr ls lr es er os or",
    // "This soul": a monster's card, gained as it dies (on a player's card, its listener outlived the card).
    "if the active player would gain this soul, they instead choose another player. that player gains this soul": "ms mr",
};

const ok = (m: RunResult | undefined): boolean =>
    m !== undefined && m.parsed && !m.noTargets && !m.timeout && m.error === undefined && m.ran === true && (m.changed === true || m.returned === true);

/**
 * A static ability lasts while its card is in play ("this can't be attacked", "you have +1 [atk]"): it is only ever a
 * passive ability on its own, never an effect that resolves. Seen as: it leaves a cleaner on its card, or official cards
 * use it as a whole passive ability; it is never part of an official ↷, $ or loot ability; and it isn't temporary.
 */
function isStatic(label: string, runs: Record<string, RunResult>, uses: Use[]): boolean {
    if (KIND_OVERRIDES[label]) return KIND_OVERRIDES[label] === "static";
    // Measured from the items, monsters, events and loot (the "room" runs were added later: they don't change it).
    const persistent = Object.entries(runs).some(([key, r]) => key !== "monster/rolled" && !key.startsWith("room/") && r.persistent);
    const wholePassive = uses.some(u => u.whole && u.kind === "passive");
    const activated = uses.some(u => ["tap", "paid", "loot"].includes(u.kind));
    // A whole passive ability that says when it acts ("each time a player gains a soul, they skip their next turn"):
    // what it does may last a turn, the ability lasts while its card is in play.
    if (wholePassive && !activated && /^(when |each time |every other time |at the start |at the end |the first time )/.test(label)) return true;
    return (persistent || wholePassive) && !activated && !/\btill\b|\bthis turn\b|\bnext\b/.test(label);
}

/**
 * The variants of effectAuditWorld and the letter of where they run: "o" is a room, "t" a trinket (run only where the
 * item didn't work: "p" works for both), "p" for referents and statics.
 */
const FAMILIES = { item: "p", loot: "l", event: "e", monster: "m", room: "o", trinket: "t" } as const;
/** Referents: a player, a monster, a dice roll, the ¢ being gained ("c"), the damage being dealt ("i", an instance). */
const REFERENT_VARIANTS = { "item+player": ["p", "p"], "item+monster": ["p", "m"], "item+dice": ["p", "d"], "monster+player": ["m", "p"], "item+coins": ["p", "c"], "item+damage": ["p", "i"] } as const;
/** The ¢ or the damage given as a number: only a text about it uses it ("gain double…", "add 1 to that instance of damage"). */
const ABOUT_REFERENT: Partial<Record<string, RegExp>> = { c: /¢/, i: /\bdamage\b/ };

/* Numbers */

type SlotKind = "coins" | "damage" | "loot" | "treasure" | "souls" | "counters" | "hp" | "atk" | "dc" | "dice" | "cards" | "times" | "items" | "number";
const SLOT_BOUNDS: Record<SlotKind, [number, number]> = {
    coins: [1, 30], damage: [1, 6], loot: [1, 6], treasure: [1, 3], souls: [1, 2], counters: [1, 10], hp: [1, 10],
    atk: [1, 5], dc: [1, 5], dice: [1, 6], cards: [1, 10], times: [1, 4], items: [1, 4], number: [1, 6],
};

/** What the x at `index` in `label` counts, from the words around it. */
function slotKind(label: string, index: number): SlotKind {
    const around = label.slice(Math.max(0, index - 40), index + 30);
    const after = label.slice(index + 1, index + 30);
    const before = label.slice(Math.max(0, index - 40), index);
    if (/^ ?(¢|cents)/.test(after)) return "coins";
    if (/^ (\w+ )?damage/.test(after)) return "damage";
    if (/^ \[hp\]/.test(after)) return "hp";
    if (/^ \[atk\]/.test(after)) return "atk";
    if (/^\+? \[dc\]/.test(after)) return "dc";
    if (/^ to (your |their |the )?(first )?(attack |dice )?rolls?\b/.test(after)) return "dc";
    if (/(rolls?|rolled|roll of|result to|becomes a|change the result to a) (an attack roll of |a |an )?$/.test(before) || /^(-x| or x)/.test(after) || /x-$/.test(before) || /^-x/.test(after) || /^\+?x?:/.test(label.slice(index)) ) return "dice";
    if (/^ (\w+ )?counters?/.test(after)) return "counters";
    if (/loots? $/.test(before) || /^ (more |additional )?loot cards?/.test(after) || /^ loot\b/.test(after)) return "loot";
    if (/^ treasures?/.test(after)) return "treasure";
    if (/^ souls?/.test(after)) return "souls";
    if (/^ (non-eternal |other )?items?/.test(after)) return "items";
    if (/^ (\w+ )?cards?/.test(after)) return "cards";
    if (/^ times?\b/.test(after)) return "times";
    void around;
    return "number";
}

/** The index of each standalone x (same rule as `instantiate`). */
function xIndexes(label: string): number[] {
    return [...label.matchAll(/(?<![a-z])x(?=(?:st|nd|rd|th)\b|[^a-z]|$)/g)].map(m => m.index!);
}

/* Categories, for the card maker's lists */

const CATEGORIES: [string, RegExp][] = [
    ["stack", /\bcancel\b|\bability\b|\babilities\b|on the stack|being played/],
    ["dice", /\broll|\bdice\b/],
    ["damage", /\bdamage\b|\bkill|\bdies?\b|\bheal/],
    ["coins", /¢|\bcents\b/],
    ["loot", /\bloot\b|\bhand\b/],
    ["souls", /\bsouls?\b/],
    ["items", /\bitems?\b|\btreasure|\bshop\b|\brecharge/],
    ["combat", /\battack|\bmonsters?\b|\[atk\]|\[dc\]|\[hp\]/],
    ["counters", /\bcounters?\b/],
    ["players", /\bplayers?\b|\bturn\b/],
];

function category(label: string): string {
    return CATEGORIES.find(([, re]) => re.test(label))?.[0] ?? "other";
}

/* Writing */

function slug(label: string): string {
    return label.toLowerCase().replace(/(?<![a-z])x(?![a-z])/g, "x").replace(/¢/g, "c").replace(/\[(\w+)\]/g, "$1").replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "").slice(0, 64).replace(/-$/, "") || "empty";
}

export function generate(usage: Record<string, Use[]>, audit: AuditRow[], file = "src/shared/effectCatalogueLeaves.ts"): void {
    const game = new Game("catalogue-generate", new GameParameters(() => {}));
    const parsesAsPassive = (label: string): boolean => {
        try {
            return syncEffectParser(AUDITED_IN[label] ?? instantiate(label), game) !== null;
        } catch {
            return false;
        }
    };
    const byLabel = new Map(audit.map(a => [a.label, a]));
    const ids = new Set<string>();
    const lines: string[] = [];
    const excluded: [string, string][] = [];
    let dropped = 0;
    const seenLabels = new Set<string>();
    for (const c of catalogueLabels()) {
        if (seenLabels.has(c.label)) continue; // a text matched by two branches: the first wins
        seenLabels.add(c.label);
        const reason = EXCLUDED[c.label] ?? (NAMES_A_CARD.test(c.label) ? "names an official card" : undefined);
        if (reason) { excluded.push([c.label, reason]); continue; }
        const row = byLabel.get(c.label);
        if (!row) throw new Error(`Not audited: ${c.label}. Run the audit again.`);
        const uses = usage[c.label] ?? [];
        const runs = row.runs;
        const works: string[] = [];
        for (const [variant, f] of Object.entries(FAMILIES))
            for (const mode of ["select", "resolve"] as const)
                if (ok(runs[`${variant}/${mode}`])) works.push(f + mode[0]);
        // "ma": a result of a roll the active player makes from a monster. A roll always "succeeds": the state must change.
        const rolled = runs["monster/rolled"];
        if (ok(rolled) && rolled!.changed === true) works.push("ma");
        // A referent ("they", "it"): only given by a trigger, so only on resolve.
        const needs: string[] = [];
        const presetBy = new Set<string>();
        for (const [variant, [f, r]] of Object.entries(REFERENT_VARIANTS)) {
            const withRef = runs[`${variant}/resolve`];
            const alone = runs[`${f === "p" ? "item" : "monster"}/resolve`];
            if (!ok(withRef) || !(ABOUT_REFERENT[r]?.test(c.label) ?? true)) continue;
            if (!ok(alone)) needs.push(f + r);
            // The referent was taken as one of its targets instead of being chosen (fewer choices than alone).
            else if ((withRef!.prompts ?? 0) < (alone!.prompts ?? 0)) presetBy.add(r);
        }
        if (WORKS_OVERRIDES[c.label]) works.splice(0, works.length, ...WORKS_OVERRIDES[c.label]!.split(" "));
        let kind = isStatic(c.label, runs, uses) ? "static" : "action";
        // A passive ability is parsed by syncEffectParser alone: a lasting ability it doesn't read can't be one.
        if (kind === "static" && !parsesAsPassive(c.label)) { excluded.push([c.label, "a lasting ability read only inside another ability"]); continue; }
        // Read only as a passive ability (not by effectParser, which the audit uses): where official cards have it.
        if (works.length === 0 && needs.length === 0 && parsesAsPassive(c.label) && uses.some(u => u.whole && u.kind === "passive")) {
            kind = "static";
            for (const f of new Set(uses.map(u => (u.type === "monster" ? "m" : "p")))) works.push(`${f}s`);
        }
        if (works.length === 0 && needs.length === 0) { dropped++; excluded.push([c.label, "did nothing in the test games"]); continue; }
        // About a player no trigger gives, that a choice ("choose a player, then") can't give either: it doesn't name them.
        if (works.length === 0 && needs.every(n => n === "pp" || n === "mp") && !/\b(them|they|their|that player)\b/.test(c.label)) {
            excluded.push([c.label, "about a player only a trigger could give, and none does"]);
            continue;
        }
        // Numbers: literal X ("loot X, where X is ...") stays, the others are slots with bounds.
        const xs = xIndexes(c.label);
        const literal = LITERAL_X[c.label] ?? xs.map((_, i) => uses.length > 0 && uses.every(u => u.literal[i] === true));
        let text = "";
        let last = 0;
        const slots: string[] = [];
        xs.forEach((index, i) => {
            text += c.label.slice(last, index);
            last = index + 1;
            if (literal[i]) { text += "X"; return; }
            const kind = slotKind(c.label, index);
            const official = uses.map(u => u.numbers[i]).filter((n): n is number => typeof n === "number");
            let [min, max] = SLOT_BOUNDS[kind];
            if (official.length > 0) { min = Math.min(min, ...official); max = Math.max(max, ...official); }
            // "the 1st, 3rd and 4th": the suffix is part of the text, so the number stays.
            if (/^(?:st|nd|rd|th)\b/.test(c.label.slice(index + 1)) && official.length > 0) [min, max] = [Math.min(...official), Math.max(...official)];
            text += `{${slots.length}}`;
            slots.push(`[${min}, ${max}, "${kind}"]`);
        });
        text += c.label.slice(last);
        let id = slug(text.replace(/\{\d+\}/g, "x"));
        for (let k = 2; ids.has(id); k++) id = `${slug(text.replace(/\{\d+\}/g, "x"))}-${k}`;
        ids.add(id);
        const fields = [
            `id: ${JSON.stringify(id)}`,
            `text: ${JSON.stringify(text)}`,
            ...(slots.length ? [`slots: [${slots.join(", ")}]`] : []),
            ...(kind === "static" ? [`kind: "static"`] : []),
            `works: ${JSON.stringify(works.join(" "))}`,
            ...(needs.length ? [`needs: ${JSON.stringify(needs.join(" "))}`] : []),
            ...(presetBy.size ? [`presetBy: ${JSON.stringify([...presetBy].join(" "))}`] : []),
            `category: "${category(c.label)}"`,
            `official: ${uses.length}`,
            ...(uses[0] ? [`seen: ${JSON.stringify(uses[0].slug)}`] : []),
        ];
        lines.push(`    { ${fields.join(", ")} },`);
    }
    const out = `// Generated by scripts/effectCatalogue.ts (usage, audit, generate) from the parser and the official cards. Don't edit:
// change the parser or the rules in scripts/effectCatalogueGenerate.ts, then generate again.
// ${lines.length} leaves, ${excluded.length} parser texts left out (LEFT_OUT).
import type { Leaf } from "./effectCatalogue";

/** Parser texts that aren't leaves, and why. */
export const LEFT_OUT: Record<string, string> = {
${excluded.map(([label, why]) => `    ${JSON.stringify(label)}: ${JSON.stringify(why)},`).join("\n")}
};

export const LEAVES: readonly Leaf[] = [
${lines.join("\n")}
];
`;
    writeFileSync(file, out);
    console.log(`${lines.length} leaves written to ${file}, ${excluded.length} left out (${dropped} did nothing)`);
}
