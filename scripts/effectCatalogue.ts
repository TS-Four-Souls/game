/**
 * Builds the effect catalogue's leaves (CUSTOM_CARDS_PLAN.md §4): the exact texts the parser knows, with where each one
 * works and its numbers' bounds.
 *
 *   bun scripts/effectCatalogue.ts usage <usage.json>            how official cards use each text (contexts, numbers)
 *   bun scripts/effectCatalogue.ts audit <audit.json> [filter]   runs each text from each kind of card, in both modes
 *   bun scripts/effectCatalogue.ts rolled <audit.json> <out.json>  adds the runs as a roll's result to an older audit
 *   bun scripts/effectCatalogue.ts variant <audit.json> <out.json> <name>
 *                                                                adds the runs from one source (e.g. room) to an older audit
 *   bun scripts/effectCatalogue.ts generate <usage.json> <audit.json>
 *                                                                writes src/shared/effectCatalogueLeaves.ts
 *
 * The audit takes about ten minutes. Run the three steps again when the parser changes: the catalogue test fails when a
 * parser text is neither in the catalogue nor excluded.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createCardFromJson } from "@/models/cards";
import { Game } from "@/models/game";
import { GameParameters } from "@/models/gameParameters";
import { NumberRobustString } from "@/models/effects/parsing/numberRobustString";
import type { GenericCardType } from "@/types/cardTypes";
import type { RunResult } from "./effectAuditWorld";
import { catalogueLabels, instantiate, PATTERN_LABELS } from "./effectAudit";

/* Official usage */

/** One use of a parser text by an official ability. */
export interface Use {
    slug: string;
    type: string;
    subtype?: string;
    /** tap, paid, passive, loot, event: as the engine attaches the ability. */
    kind: string;
    /** The text is the whole ability (after its [Tap Effect]/[Paid Effect] marker and cost). */
    whole: boolean;
    numbers: number[];
    /** For each x of the text: true when the card writes a literal X there ("loot X, where X is ..."). */
    literal: boolean[];
}

function abilityKind(card: GenericCardType, text: string): string {
    if (/^\[paid effect\]/i.test(text)) return "paid";
    if (/^\[tap effect\]/i.test(text)) return "tap";
    if (card.type === "loot" && !(card as { trinket?: boolean }).trinket) return "loot";
    if (card.type === "monster" && /event/.test((card as { subtype?: string }).subtype ?? "")) return "event";
    return "passive";
}

/** Walks the raw text and its masked form together: each x of the masked form is a number or a literal x. */
function literalXs(raw: string, masked: string): boolean[] {
    const out: boolean[] = [];
    let r = 0;
    for (let m = 0; m < masked.length; m++) {
        if (masked[m] === "x" && /\d/.test(raw[r] ?? "")) {
            while (/\d/.test(raw[r] ?? "")) r++;
            if (isStandaloneX(masked, m)) out.push(false);
            continue;
        }
        if (masked[m] === "x" && isStandaloneX(masked, m)) out.push(true);
        r++;
    }
    return out;
}

/** Same rule as `instantiate`: an x that is not part of a word, or followed by an ordinal suffix. */
function isStandaloneX(s: string, i: number): boolean {
    if (/[a-z]/.test(s[i - 1] ?? "")) return false;
    const after = s.slice(i + 1);
    return /^(?:st|nd|rd|th)\b/.test(after) || !/^[a-z]/.test(after);
}

export function officialUsage(): Record<string, Use[]> {
    const labels = new Set(catalogueLabels().map(c => c.label));
    // A text read with a regular expression isn't seen through `normalizedMasked`: found in the ability's text instead.
    const patterns = PATTERN_LABELS.map(label => [label, normalizeMasked(label)] as const);
    const game = new Game("catalogue-usage", new GameParameters(() => {}));
    const seen: { nm: string; raw: string; masked: string; numbers: number[] }[] = [];
    const proto = NumberRobustString.prototype as unknown as Record<string, unknown>;
    Object.defineProperty(proto, "normalizedMasked", {
        configurable: true,
        get(this: { _normalizedMasked: string; _raw: string; _masked: string; _numbers: number[] }) {
            seen.push({ nm: this._normalizedMasked, raw: this._raw, masked: this._masked, numbers: [...this._numbers] });
            return this._normalizedMasked;
        },
    });
    const usage: Record<string, Use[]> = {};
    const log = console.log;
    for (const file of readdirSync("data/cards")) {
        if (!file.endsWith(".json")) continue;
        const json = JSON.parse(readFileSync(`data/cards/${file}`, "utf8")) as GenericCardType;
        if (json.type === "bsoul") continue;
        const outcomes = (json as { effectOutcome?: string[] }).effectOutcome ?? [];
        outcomes.forEach((text) => {
            seen.length = 0;
            console.log = () => {};
            try {
                const card = createCardFromJson(-1, -1, { ...json, effectOutcome: [text] } as never);
                game.cardHandler.attachEffectsToCard(card, true);
            } catch {
                // Reported by the coverage step, not here.
            } finally {
                console.log = log;
            }
            const kind = abilityKind(json, text);
            const body = new NumberRobustString(prepare(text, kind)).normalizedMasked;
            const done = new Set<string>();
            for (const [label, masked] of patterns) {
                const i = body.indexOf(masked);
                const after = body.slice(i + masked.length);
                if (i < 0 || !(i === 0 || /[\s,.:-]$/.test(body.slice(0, i))) || !(after === "" || /^[.,\n]/.test(after))) continue;
                done.add(label);
                (usage[label] ??= []).push({ slug: json.slug, type: json.type, subtype: (json as { subtype?: string }).subtype, kind, whole: masked === body, numbers: [], literal: [] });
            }
            for (const s of seen) {
                if (!labels.has(s.nm) || done.has(s.nm)) continue;
                done.add(s.nm);
                (usage[s.nm] ??= []).push({
                    slug: json.slug, type: json.type, subtype: (json as { subtype?: string }).subtype, kind,
                    whole: s.nm === body, numbers: s.numbers, literal: literalXs(s.raw, s.masked),
                });
            }
        });
    }
    delete proto.normalizedMasked; // back to the class getter
    return usage;
}

/** As NumberRobustString's `normalizedMasked` (numberRobustString.ts): no "+" before a number, no final period. */
function normalizeMasked(label: string): string {
    return label.trim().replace(/(^|[^\w])\+*x/gu, "$1x").replace(/\s*[.?!,]+$/gu, "").trim();
}

/** The ability's text as the parser sees its effect: lowercased, without marker nor cost. */
function prepare(text: string, kind: string): string {
    let s = text.replace(/^\[(tap|paid) effect\]\s*/i, "");
    if (kind === "paid" || s.split("\n")[0]!.trim().endsWith(":")) s = s.substring(s.indexOf(":") + 1);
    s = s.replaceAll("!", "").toLowerCase().replace(/[❶➀]/g, "1").replace(/[❷➁]/g, "2").replace(/[❸➂]/g, "3")
        .replace(/[❹➃]/g, "4").replace(/[❺➄]/g, "5").replace(/[❻➅]/g, "6");
    return s.trim();
}

/* Audit */

/**
 * Texts audited inside the text they need, as official cards have them: "roll again" is a roll's result, "it" and "that
 * loot card" are what the effect before them gave (effectCatalogue.ts, ONLY_AFTER and ONLY_RESULT).
 */
export const AUDITED_IN: Record<string, string> = {
    "roll again": "roll-\n1-3: roll again.\n4-6: gain 1¢.",
    "recharge it": "flip an eternal item you control if able, then recharge it.",
    "you must play that loot card if able. this doesn't use a loot play": "they give you a loot card. reveal it, then you must play that loot card if able. this doesn't use a loot play.",
};

/** Numbers to audit a text with, where the first ones (1, 2, 3…) make it do nothing (the active player holds 2 loot cards). */
const AUDIT_NUMBERS: Record<string, number[]> = {
    "if the active player has x or fewer loot cards in their hand, they take x damage": [3, 1],
};

/**
 * Variants added after the first audits, run only where the item didn't work: a trinket for a text about "this" (a loot
 * card in play: "return this to your hand"), the ¢ being gained or the damage being dealt for any text.
 */
function skipVariant(name: string, label: string, runs: Record<string, RunResult>, isOk: (r: RunResult) => boolean): boolean {
    const itemWorks = (mode: string) => runs[`item/${mode}`] !== undefined && isOk(runs[`item/${mode}`]!);
    if (name === "trinket") return !/\bthis\b/.test(label) || itemWorks("select") || itemWorks("resolve");
    if (name === "item+coins" || name === "item+damage") return itemWorks("resolve");
    return false;
}

/** Runs the text as the result of a roll the active player makes from a monster. */
async function runRolled(text: string): Promise<RunResult> {
    const { runEffect, VARIANTS } = await import("./effectAuditWorld");
    const line = /[.)\-:]$/.test(text) ? text : `${text}.`;
    return runEffect(`the active player rolls-\n1-6: ${line}`, "resolve", undefined, VARIANTS.find(v => v.name === "monster")!);
}

/** Adds the "monster/rolled" run to an audit made before it existed. */
async function addRolled(file: string, out: string): Promise<void> {
    const rows = JSON.parse(readFileSync(file, "utf8")) as { text: string; runs: Record<string, unknown> }[];
    const log = console.log;
    console.log = () => {};
    try {
        for (const row of rows) if (!row.text.includes("\n")) row.runs["monster/rolled"] = await runRolled(row.text);
    } finally {
        console.log = log;
    }
    writeFileSync(out, JSON.stringify(rows));
    log(`${rows.length} labels, "monster/rolled" added`);
}

/** Runs the text from one source in both modes (into `runs`), stopping when it doesn't parse; false then. */
async function runVariant(text: string, keys: string[], variant: import("./effectAuditWorld").Variant, runs: Record<string, unknown>,
    firstSelect?: import("./effectAuditWorld").RunResult): Promise<boolean> {
    const { runEffect, isOk } = await import("./effectAuditWorld");
    for (const mode of ["select", "resolve"] as const) {
        let r = mode === "select" && firstSelect ? firstSelect : await runEffect(text, mode, keys, variant);
        // The first valid targets may be the issuer's own ("steal an item a player controls"): try the last.
        if (mode === "select" && r.parsed && !isOk(r)) {
            const last = await runEffect(text, mode, keys, variant, "last");
            if (isOk(last)) r = last;
        }
        runs[`${variant.name}/${mode}`] = r;
        if (!r.parsed) return false;
    }
    return true;
}

/** Adds the runs from one source (a variant of effectAuditWorld) to an audit made before it existed. */
async function addVariant(file: string, out: string, name: string): Promise<void> {
    const { runEffect, VARIANTS } = await import("./effectAuditWorld");
    const variant = VARIANTS.find(v => v.name === name);
    if (!variant) throw new Error(`No variant ${name}`);
    const rows = JSON.parse(readFileSync(file, "utf8")) as { text: string; runs: Record<string, unknown> }[];
    const log = console.log;
    console.log = () => {};
    try {
        for (const row of rows) {
            const keys = (await runEffect(row.text, "select", undefined, VARIANTS[0])).selectors;
            await runVariant(row.text, keys, variant, row.runs);
        }
    } finally {
        console.log = log;
    }
    writeFileSync(out, JSON.stringify(rows));
    log(`${rows.length} labels, "${name}" added`);
}

async function audit(file: string, filter?: string): Promise<void> {
    const { runEffect, VARIANTS, isOk } = await import("./effectAuditWorld");
    const labels = catalogueLabels().filter(c => filter === undefined || c.label.includes(filter) || String(c.line) === filter);
    const log = console.log;
    const out: unknown[] = [];
    let n = 0;
    for (const c of labels) {
        const text = AUDITED_IN[c.label] ?? instantiate(c.label, AUDIT_NUMBERS[c.label]);
        const runs: Record<string, RunResult> = {};
        console.log = () => {};
        try {
            const select = await runEffect(text, "select", undefined, VARIANTS[0]);
            const keys = select.selectors;
            for (const variant of VARIANTS)
                if (!skipVariant(variant.name, c.label, runs, isOk)) await runVariant(text, keys, variant, runs, variant === VARIANTS[0] ? select : undefined);
            // A result of a roll the active player makes from a monster ("When this dies, the active player rolls-").
            if (!text.includes("\n") && !AUDITED_IN[c.label]) runs["monster/rolled"] = await runRolled(text);
        } finally {
            console.log = log;
        }
        out.push({ ...c, text, runs });
        if (++n % 50 === 0) log(`${n}/${labels.length}`);
    }
    writeFileSync(file, JSON.stringify(out));
    log(`${out.length} labels audited`);
}

if (import.meta.main) {
    const [cmd, a, b] = process.argv.slice(2);
    if (cmd === "usage") {
        const usage = officialUsage();
        writeFileSync(a ?? "effect-catalogue-usage.json", JSON.stringify(usage, null, 1));
        console.log(`${Object.keys(usage).length} parser texts used by official cards`);
    } else if (cmd === "audit") {
        await audit(a ?? "effect-catalogue-audit.json", b);
    } else if (cmd === "rolled") {
        await addRolled(a!, b!);
    } else if (cmd === "variant") {
        await addVariant(a!, b!, process.argv[5]!);
    } else if (cmd === "generate") {
        const { generate } = await import("./effectCatalogueGenerate");
        generate(JSON.parse(readFileSync(a!, "utf8")), JSON.parse(readFileSync(b!, "utf8")));
    } else {
        console.log("usage | audit | rolled | variant | generate: see the comment at the top of the file");
    }
    process.exit(0);
}
