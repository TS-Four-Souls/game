/**
 * The effect editor (CUSTOM_CARDS_PLAN.md §4.5): reads an ability as it is typed, against the effect catalogue.
 *
 * - `readAbility(text, kind)`: the catalogue trees (effectCatalogue.ts) the text reads as, the valid ones first, each with
 *   its canonical text (renderAbility) and what is wrong with it (validateAbility). Where no tree reads it: where it stops.
 * - `suggest(text, cursor, kind)`: what can be written at the cursor: the catalogue's texts that go on from there, those
 *   that start with what is typed since the last text that is complete and, failing that, those that contain its words.
 *   Each says whether it fits there and, when it doesn't, why (the issue the validator finds once it is in the tree).
 *
 * The reader follows renderAbility: what the catalogue writes reads back as its tree (src/tests/effectEditor.test.ts).
 * Case is ignored, a run of spaces and line breaks is one space (or none next to punctuation), the final period may be
 * left out, and "c", "cents" or "coins" after a number is "¢". The options of "choose one-" and the results of a roll are
 * each on a line of their own. `stopHint` says why a text stops being read.
 *
 * Shared with the client: copy it to front-astro/src/shared/ with effectCatalogue.ts and effectCatalogueLeaves.ts.
 * Issues, hints and the descriptions of words of logic are messages (customIssue, customCards.ts): the client renders them
 * with translateError.
 */
import type { SerializedTranslation } from "./api";
import { customIssue, issueList, type IssueValue } from "./customCards";
import {
    A_CARD, ALL_LEAVES, asThey, BECOMES_ITEM_TAIL, CARD_ABILITIES, CHOICE_LEAVES, CHOSEN_TEXT, CONDITIONS, COSTS, eachText, ENTERS_AS_ITEM, MAX_LEVEL,
    NOT_OFFERED, renderAbility, REPEAT_SLOTS, REPEAT_TEXT, SOUL_TEXT, SUBJECT_TEXT, SUBJECTS, TILL_END_OF_TURN, TILL_END_OF_TURN_SLOTS, TOO_FEW_OPTIONS,
    TRIGGERS, validateAbility, whileText,
    type AbilityNode, type CardKind, type CatalogueIssue, type Chosen, type EffectNode, type Slot, type Subject,
} from "./effectCatalogue";

/* Suggestions */

/** What a suggestion is: an effect, a lasting ability, a trigger, a cost, or a word of logic ("you may", ", then"). */
export type SuggestionRole = "effect" | "static" | "trigger" | "cost" | "logic";

export interface Suggestion {
    /** It replaces the text from here to the cursor. */
    from: number;
    /** The text it puts there, with its numbers. */
    insert: string;
    /** Its catalogue text: "{0}", "{1}" where its numbers go. */
    label: string;
    slots?: readonly Slot[];
    role: SuggestionRole;
    /**
     * What it is about: an effect's category ("damage", "dice": the catalogue's), "trigger" or "cost"; for a word of logic,
     * a message ("a new sentence").
     */
    detail: string | SerializedTranslation;
    /** How many official abilities use it (0 for logic). */
    official: number;
    /** Why it doesn't fit here (a message); undefined when it does. */
    issue?: SerializedTranslation;
    /** Where its numbers are in `insert`: the first one is selected once it is inserted. */
    numbers: [number, number][];
    /** It contains the words typed, rather than starting with them. */
    search: boolean;
}

/* Terms: the texts the reader matches, as pieces of text and numbers */

type Piece = string | number;

interface Term {
    pieces: Piece[];
    /** The catalogue text, "{0}" for a number. */
    label: string;
    role: SuggestionRole;
    detail: string | SerializedTranslation;
    official: number;
    /** Sorts logic among the rest (higher first). */
    rank?: number;
    slots?: readonly Slot[];
    /** What is written after it to check that it fits where it is suggested: the first that fits. */
    probes?: readonly string[];
    /** The leaf, static, trigger or cost it is. */
    id?: string;
    /** For logic: which form it starts ("then", "choose:player:then", "tail:loot"…). */
    tag?: string;
}

function compile(text: string): Piece[] {
    const pieces: Piece[] = [];
    text.toLowerCase().replaceAll("’", "'").split(/\{(\d+)\}/).forEach((part, i) => {
        if (i % 2 === 1) pieces.push(Number(part));
        else if (part) pieces.push(part);
    });
    return pieces;
}

const term = (label: string, role: SuggestionRole, detail: string | SerializedTranslation, extra: Partial<Term> = {}): Term =>
    ({ pieces: compile(label), label, role, detail, official: 0, ...extra });
/** What a word of logic does, for the suggestions (customIssues.editorTerms). */
const about = (name: string, values?: Record<string, IssueValue>): SerializedTranslation => customIssue(`customIssues.editorTerms.${name}`, values);

/** Effects written after a text that needs one, to check that it fits: one of them fits nearly anywhere. */
const PROBE_EFFECTS = ["gain 1¢", "the active player gains 1¢", "deal 1 damage to them", "loot 1"];
const PROBE_LINES = PROBE_EFFECTS.map(e => `${e}.`);
const PROBE_PASSIVES = ["+1 [atk]", "at the start of your turn, gain 1¢", "each time a player rolls a 1, the active player gains 1¢"];

const offered = (id: string) => NOT_OFFERED[id] === undefined && !CHOICE_LEAVES.has(id);
const LEAF_TERMS: readonly Term[] = ALL_LEAVES.filter(l => l.kind !== "static" && offered(l.id))
    .map(l => term(l.text, "effect", l.category, { id: l.id, slots: l.slots, official: l.official }));
/** After "choose another player. they ": "you" is written "they". */
const THEY_LEAF_TERMS: readonly Term[] = LEAF_TERMS.map(t => ({ ...t, label: asThey(t.label), pieces: compile(asThey(t.label)) }));
/** After a trigger's "they" that reads "they may", "they must": a leaf that says "you may …", "you must …". */
const theyMayTerms = (word: "may" | "must"): Term[] => LEAF_TERMS.filter(t => t.label.startsWith(`you ${word} `))
    .map(t => ({ ...t, label: t.label.slice(4), pieces: compile(t.label.slice(4)) }));
const MAY_LEAF_TERMS = theyMayTerms("may");
const MUST_LEAF_TERMS = theyMayTerms("must");
/** After "each other player ": a leaf written for them ("gains {0}¢", eachText). */
const EACH_LEAF_TERMS: readonly Term[] = LEAF_TERMS.flatMap(t => {
    const said = eachText(t.label);
    return said ? [{ ...t, label: said, pieces: compile(said) }] : [];
});
const EACH_HEADS: readonly Term[] = SUBJECTS.map(who => term(`${SUBJECT_TEXT[who]} `, "logic", about("each"), { rank: 3, tag: who, probes: ["gains 1¢", "loses 1¢", "takes 1 damage"] }));
const STATIC_TERMS: readonly Term[] = ALL_LEAVES.filter(l => l.kind === "static" && offered(l.id))
    .map(l => term(l.text, "static", l.category, { id: l.id, slots: l.slots, official: l.official }));
const TRIGGER_TERMS: readonly Term[] = TRIGGERS.map(t => term(t.text, "trigger", "trigger", { id: t.id, slots: t.slots, official: t.official, probes: PROBE_EFFECTS }));
/** "Remove 1 counter from this" (renderCost): the singular too. */
const COST_TERMS: readonly Term[] = COSTS.flatMap(c => [c.text, ...(c.text.includes("{0} counters") ? [c.text.replace("{0} counters", "{0} counter")] : [])]
    .map(text => term(`${text}: `, "cost", "cost", { id: c.id, slots: c.slots, official: c.official, probes: PROBE_EFFECTS })));

const TAP = term("[tap effect] ", "logic", about("tap"), { rank: 9, probes: PROBE_EFFECTS });
const PAID = term("[paid effect] ", "logic", about("paid"), { rank: 8, probes: PROBE_EFFECTS.map(e => `pay 1¢: ${e}`) });
const LEVEL = term("[lv{0} effect] ", "logic", about("level"), { slots: [[1, MAX_LEVEL, "level"]], rank: 3, probes: PROBE_PASSIVES });
const SOUL = term(SOUL_TEXT, "logic", about("soul"), { rank: 7, probes: PROBE_PASSIVES });
const ENTERS = term(ENTERS_AS_ITEM, "logic", about("entersAsItem"), { rank: 7 });
const YOU_MAY = term("you may ", "logic", about("youMay"), { rank: 6, probes: PROBE_EFFECTS });
/** After a trigger's "they" that reads "they may" (Trigger.theyMay). */
const MAY = term("may ", "logic", about("theyMay"), { rank: 6, probes: PROBE_EFFECTS });
const CHOOSE_ONE = term("choose one-", "logic", about("chooseOne"), { rank: 5, probes: [`\n${PROBE_LINES[0]}\n${PROBE_LINES[3]}`] });
const ROLL_HEADS: readonly Term[] = [
    term("roll-", "logic", about("roll"), { rank: 5, tag: "roll", probes: PROBE_LINES.map(l => `\n1-6: ${l}`) }),
    term("roll {0} times-", "logic", about("rollTimes"), { rank: 3, tag: "times", slots: [[2, 3, "times"]], probes: PROBE_LINES.map(l => `\n1-6: ${l}`) }),
    term("the active player rolls-", "logic", about("activePlayerRolls"), { rank: 4, tag: "activePlayer", probes: PROBE_LINES.map(l => `\n1-6: ${l}`) }),
];
const CHOSEN: readonly Chosen[] = ["player", "anotherPlayer", "playerOrMonster"];
const CHOOSE_TERMS: readonly Term[] = CHOSEN.flatMap(who => (who === "anotherPlayer" ? ["period"] : ["then", "period"]).map(link =>
    term(`${CHOSEN_TEXT[who]}${link === "then" ? ", then " : ". "}`, "logic", about("choose"), { rank: 4, tag: `${who}:${link}`, probes: ["deal 1 damage to them", "they gain 1¢"] })));
const THEY = term("they ", "logic", about("they"), { rank: 3, probes: ["gain 1¢"] });
const HELD_TERMS: readonly Term[] = [
    term("at the end of the turn, ", "logic", about("atEndOfTurn"), { rank: 3, tag: "end", probes: PROBE_EFFECTS }),
    term("at the end of the turn this was played, ", "logic", about("atEndOfTurnPlayed"), { rank: 2, tag: "played", probes: PROBE_EFFECTS }),
    term(TILL_END_OF_TURN, "logic", about("tillEndOfTurn"), { rank: 2, tag: "till", slots: TILL_END_OF_TURN_SLOTS, probes: PROBE_EFFECTS }),
    ...CONDITIONS.map(c => term(c.text, "logic", about("condition"), { rank: 2, tag: `if:${c.id}`, slots: c.slots, probes: PROBE_EFFECTS })),
    term(REPEAT_TEXT, "logic", about("repeat"), { rank: 2, tag: "repeat", slots: REPEAT_SLOTS, probes: PROBE_EFFECTS }),
];
/** Before a lasting ability: "while you have {0}¢ or more, " (a condition's). */
const WHILE_TERMS: readonly Term[] = CONDITIONS.filter(c => c.while)
    .map(c => term(whileText(c), "logic", about("while"), { rank: 2, tag: c.id, slots: c.slots, probes: PROBE_PASSIVES.slice(0, 1) }));
const BECOMES_TERMS: readonly Term[] = [
    term("this becomes an item with \"", "logic", about("becomesItem"), { rank: 3, tag: "this", probes: (["loot", "event", "monster"] as const).map(k => `+1 [atk]."${BECOMES_ITEM_TAIL[k]}`) }),
    term("it becomes an item with \"", "logic", about("becomesItemAsItDies"), { rank: 2, tag: "it", probes: [`+1 [atk]."${BECOMES_ITEM_TAIL.monster.replace(/gains it$/, "gains this")}`] }),
];
const TAIL_TERMS: readonly Term[] = [
    term(`"${BECOMES_ITEM_TAIL.loot}`, "logic", about("tailLoot"), { rank: 5, tag: "loot", probes: ["", "."] }),
    term(`"${BECOMES_ITEM_TAIL.event}`, "logic", about("tailEvent"), { rank: 5, tag: "event", probes: ["", "."] }),
    term(`"${BECOMES_ITEM_TAIL.monster}`, "logic", about("tailMonster"), { rank: 5, tag: "monster", probes: ["", "."] }),
    term(`"${BECOMES_ITEM_TAIL.monster.replace(/gains it$/, "gains this")}`, "logic", about("tailMonsterIt", { example: "it becomes …" }), { rank: 5, tag: "monster-it" }),
];
const THEN = term(", then ", "logic", about("then", { then: "then" }), { rank: 6, tag: "then", probes: PROBE_EFFECTS });
const PERIOD = term(". ", "logic", about("period"), { rank: 6, tag: "period", probes: PROBE_EFFECTS });
/** After a text that ends with a period already ("choose one-…"). */
const SPACE = term(" ", "logic", about("space"), { rank: 6, tag: "period", probes: PROBE_EFFECTS });
const AND = term(" and ", "logic", about("and", { and: "and" }), { rank: 5, tag: "and", probes: PROBE_EFFECTS });
const IF_YOU_DO = term(". if you do, ", "logic", about("ifYouDo"), { rank: 5, tag: "ifYouDo", probes: PROBE_EFFECTS });
const OTHERWISE = term(". otherwise, ", "logic", about("otherwise"), { rank: 5, tag: "otherwise", probes: PROBE_EFFECTS });
/** An option, two of them ("choose one-" has 2 at least), or a roll's result. */
const NEW_LINE = term("\n", "logic", about("newLine"), { rank: 7, probes: [...PROBE_LINES, `${PROBE_LINES[0]}\n${PROBE_LINES[3]}`, `1-6: ${PROBE_LINES[0]}`, `6: ${PROBE_LINES[0]}`] });
const FACE_TERMS: readonly Term[] = [
    term("{0}: ", "logic", about("face"), { rank: 6, slots: [[1, 6, "dice"]], probes: PROBE_LINES }),
    term("{0}-{1}: ", "logic", about("faces"), { rank: 6, slots: [[1, 6, "dice"], [1, 6, "dice"]], probes: PROBE_LINES }),
];
const END = term(".", "logic", about("end"), { rank: 7 });

/* Matching */

const isWs = (c: string | undefined) => c === " " || c === "\n" || c === "\t";
const isWord = (c: string | undefined) => c !== undefined && /[a-z0-9¢]/.test(c);
const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";

type Match = { end: number; n: number[] } | { partial: true; n: number[] } | null;

/** "¢" as it may be typed after a number: "3¢", "3c", "3 cents", "3 coins". */
const COIN_WORDS = ["¢", "cents", "cent", "coins", "coin", "c"];
/** Where the last match that failed stopped: what is typed there is what doesn't read. */
let failedAt = 0;
const fail = (i: number): null => { failedAt = i; return null; };

/**
 * Matches the pieces at p: the end and the numbers; `partial` when the text ends inside them (what is being typed). A space
 * of the pieces matches any run of spaces and line breaks, or none next to punctuation; "+" may come before a number, a
 * place (3rd) after it, and "c", "cents" or "coins" for "¢" after it.
 */
function matchAt(s: string, p: number, pieces: readonly Piece[]): Match {
    let i = p;
    const n: number[] = [];
    // ", then" after "loot 1 ": a space before punctuation that starts a term.
    const first = pieces[0];
    if (typeof first === "string" && /^[,.:]/.test(first)) while (isWs(s[i])) i++;
    for (let k = 0; k < pieces.length; k++) {
        const piece = pieces[k]!;
        if (typeof piece === "number") {
            // "1 - 3:", "+ 1 [atk]"
            const before = pieces[k - 1];
            if (typeof before === "string" && before.endsWith("-")) while (s[i] === " ") i++;
            if (i >= s.length) return { partial: true, n };
            if (s[i] === "+") { i++; while (s[i] === " ") i++; }
            let j = i;
            while (isDigit(s[j])) j++;
            if (j === i) return i >= s.length ? { partial: true, n } : fail(i);
            n[piece] = Number(s.slice(i, j));
            i = j;
            const next = pieces[k + 1];
            if (typeof next === "string" && next.startsWith(" counter is put") && /^(st|nd|rd|th)/.test(s.slice(i, i + 2))) i += 2;
            if (i >= s.length && k < pieces.length - 1) return { partial: true, n };
            continue;
        }
        const afterNumber = k > 0 && typeof pieces[k - 1] === "number";
        for (let c = 0; c < piece.length; c++) {
            const pc = piece[c]!;
            if (isWs(pc)) {
                const run = c;
                while (isWs(piece[c + 1])) c++;
                const before = run > 0 ? piece[run - 1] : afterNumber ? "0" : undefined;
                const after = c + 1 < piece.length ? piece[c + 1] : typeof pieces[k + 1] === "number" ? "0" : undefined;
                const optional = !isWord(before) || !isWord(after);
                let j = i;
                while (isWs(s[j])) j++;
                if (j === i && !optional) return i >= s.length ? { partial: true, n } : fail(i);
                i = j;
                continue;
            }
            if (pc === "¢" && afterNumber && c === 0) {
                let j = i;
                while (s[j] === " ") j++;
                const word = COIN_WORDS.find(w => s.startsWith(w, j) && (w === "¢" || !/[a-z]/.test(s[j + w.length] ?? "")));
                if (word) { i = j + word.length; continue; }
                // Being typed: "gain 3 ", "gain 3 ce"
                if (COIN_WORDS.some(w => w.startsWith(s.slice(j)))) return { partial: true, n };
                return fail(i);
            }
            // "1 [HP] :", "1 [HP] ," as on cards: a space before punctuation.
            if (/[,.:\-]/.test(pc)) while (isWs(s[i]) && s[i] !== "\n") i++;
            if (i >= s.length) return { partial: true, n };
            if (s[i] === pc) { i++; continue; }
            return fail(i);
        }
    }
    return { end: i, n };
}

/** The first characters a term can match from, to try only those that can match there. */
const indexes = new WeakMap<readonly Term[], Map<string, Term[]>>();
function startingWith(terms: readonly Term[], c: string): readonly Term[] {
    let index = indexes.get(terms);
    if (!index) {
        index = new Map();
        const add = (key: string, t: Term) => { const list = index!.get(key); if (list) list.push(t); else index!.set(key, [t]); };
        for (const t of terms) {
            const first = t.pieces[0];
            if (typeof first === "number") { add("#", t); continue; }
            const ch = first?.[0] ?? "";
            add(isWs(ch) ? " " : ch, t);
            if (/[,.:]/.test(ch)) add(" ", t);
            if (ch === "¢") add("c", t);
        }
        indexes.set(terms, index);
    }
    const key = isWs(c) ? " " : c;
    const digits = isDigit(c) || c === "+" ? index.get("#") ?? [] : [];
    return [...(index.get(key) ?? []), ...digits];
}

/** Words too common to look for. */
const STOP_WORDS = new Set(["a", "an", "the", "of", "to", "is", "it"]);

/**
 * What is typed, when it can be looked for in the texts (a few words, no punctuation but at the end): its words, "cents"
 * and "coins" as "¢", a plural as its singular ("rolls": "roll").
 */
function searchWords(rest: string): string[] | undefined {
    const t = rest.trim().replace(/[,.:]+$/, "").trim();
    if (t.length < 2 || /[,.:"\n[\]]/.test(t)) return undefined;
    const words = t.split(/\s+/).filter(w => !/^\+?\d+$/.test(w) && !STOP_WORDS.has(w))
        .map(w => /^(\d*)(cents?|coins?)$/.test(w) ? "¢" : w.length > 4 && w.endsWith("s") && !/(ss|is|us)$/.test(w) ? w.slice(0, -1) : w);
    return words.length > 0 && words.length <= 6 ? words : undefined;
}

/** The numbers typed, for a text found by its words ("each time you roll a 6": "rolls a 6"), where they fit its slots. */
function typedNumbers(rest: string, t: Term): number[] {
    const typed = [...rest.matchAll(/\d+/g)].map(m => Number(m[0]));
    // A number that doesn't fit its slot is left out: the slot gets one that reads well (filled).
    return (t.slots ?? []).map(([min, max], i) => typed[i] !== undefined && typed[i]! >= min && typed[i]! <= max ? typed[i]! : undefined) as number[];
}

/** How many of the words the text has, when it has enough of them: all of one or two words, all but one of more. */
function searchScore(label: string, words: readonly string[]): number | undefined {
    const found = words.filter(w => label.includes(w)).length;
    return found >= (words.length <= 2 ? words.length : words.length - 1) ? found : undefined;
}

/* Reading */

const HOLE = "\u0001";
const HOLE_ID = "\u0001hole";
const MAX_HITS = 160;

interface Hit<T> { node: T; end: number }
interface Expected {
    from: number; term: Term; n: number[]; search: boolean;
    /** Why it doesn't fit, known as it is read (an effect with nothing before it on an item). */
    issue?: SerializedTranslation;
    /** For a search: how many of the words typed it has. */
    score?: number;
}
type Stop = "end" | "quote";
type Passive = Extract<AbilityNode, { kind: "static" | "trigger" }>;

/** The forms the renderer writes, read from the text: every reading, a few hundred at most at each place. */
class Reader {
    readonly expected: Expected[] = [];
    /** Where each node of the trees was read. */
    readonly spans = new WeakMap<object, [number, number]>();
    /** The furthest a term was read to. */
    furthest = 0;
    /** Where a term starts that is read up to the end of the text: what is typed there is complete, not searched. */
    readonly complete = new Set<number>();
    private readonly memo = new Map<string, Hit<unknown>[]>();

    /** @param completing the text ends at the cursor: what could go on there is kept (`expected`). */
    constructor(readonly s: string, readonly completing: boolean) {}

    private span<T extends object>(node: T, from: number, to: number): T {
        this.spans.set(node, [from, to]);
        return node;
    }

    private expect(from: number, t: Term, n: number[] = [], issue?: SerializedTranslation): void {
        if (this.completing) this.expected.push({ from, term: t, n, search: false, ...(issue ? { issue } : {}) });
    }

    /**
     * The terms read at p, with where each ends and its numbers. `issue`: why they don't fit there, for those offered
     * (what is read isn't returned).
     */
    private terms(p: number, terms: readonly Term[], defaults?: number[], issue?: SerializedTranslation): { term: Term; end: number; n: number[] }[] {
        const s = this.s;
        const out: { term: Term; end: number; n: number[] }[] = [];
        if (p >= s.length) {
            if (p === s.length) for (const t of terms) this.expect(p, t, defaults ?? [], issue);
            return out;
        }
        if (s[p] === HOLE) return out;
        const words = this.completing ? searchWords(s.slice(p)) : undefined;
        for (const t of words ? terms : startingWith(terms, s[p]!)) {
            const m = matchAt(s, p, t.pieces);
            if (m === null) {
                const score = words && searchScore(t.label, words);
                if (score) this.expected.push({ from: p, term: t, n: typedNumbers(s.slice(p), t), search: true, score, ...(issue ? { issue } : {}) });
                // How far it read before what doesn't: from the start of the word it stopped in ("gain 3 |cards").
                else if (!issue && failedAt > p) {
                    let at = failedAt;
                    if (isWord(s[at])) while (at > p && isWord(s[at - 1])) at--;
                    this.furthest = Math.max(this.furthest, at);
                }
                continue;
            }
            if ("partial" in m) { this.expect(p, t, m.n.length > 0 ? m.n : defaults ?? [], issue); continue; }
            if (issue) continue;
            if (m.end >= s.trimEnd().length) this.complete.add(p);
            this.furthest = Math.max(this.furthest, m.end);
            out.push({ term: t, end: m.end, n: m.n });
        }
        return out;
    }

    private memoized<T>(key: string, f: () => Hit<T>[]): Hit<T>[] {
        const known = this.memo.get(key);
        if (known) return known as Hit<T>[];
        this.memo.set(key, []); // a form that starts with itself reads nothing more
        const hits = f().slice(0, MAX_HITS);
        this.memo.set(key, hits);
        return hits;
    }

    private numbers(t: { term: Term; n: number[] }): { n?: number[] } {
        return t.term.slots?.length ? { n: t.term.slots.map((_, i) => t.n[i]!) } : {};
    }

    /** After the ability: its final period (it may be left out), then the end of the text or the quote it is in. */
    private finish(p: number, stop: Stop): number | null {
        const s = this.s;
        let e = p;
        let dot = p;
        while (s[dot] === " " || s[dot] === "\t") dot++; // "+1 [ATK] ." as on cards
        if (s[dot] === ".") e = dot + 1;
        else if (e === s.length && !/[.)\-:]$/.test(s.slice(0, e).trimEnd())) this.expect(e, END);
        while (isWs(s[e])) e++;
        // Read up to there: a text that stops there is unfinished ("…with "+1 [HP]." without its closing quote), not wrong.
        this.furthest = Math.max(this.furthest, e);
        if (stop === "end") return e === s.length ? e : null;
        return s[e] === "\"" || (this.completing && e === s.length) ? e : null;
    }

    ability(p: number, kind: CardKind, stop: Stop): Hit<AbilityNode>[] {
        const forms = CARD_ABILITIES[kind];
        const out: Hit<AbilityNode>[] = [];
        const push = (node: AbilityNode, end: number | null) => { if (end !== null) out.push({ node: this.span(node, p, end), end }); };
        if (forms.includes("tap")) for (const tap of this.terms(p, [TAP])) {
            for (const c of this.terms(tap.end, COST_TERMS)) {
                const cost = this.span({ id: c.term.id!, ...this.numbers(c) }, tap.end, c.end);
                for (const e of this.effect(c.end)) push({ kind: "tap", cost, effect: e.node }, this.finish(e.end, stop));
            }
            for (const e of this.effect(tap.end)) push({ kind: "tap", effect: e.node }, this.finish(e.end, stop));
        }
        if (forms.includes("paid")) for (const paid of this.terms(p, [PAID])) for (const c of this.terms(paid.end, COST_TERMS)) {
            const cost = this.span({ id: c.term.id!, ...this.numbers(c) }, paid.end, c.end);
            for (const e of this.effect(c.end)) push({ kind: "paid", cost, effect: e.node }, this.finish(e.end, stop));
        }
        if (forms.includes("play") || forms.includes("event"))
            for (const e of this.effect(p)) push(forms.includes("play") ? { kind: "play", effect: e.node } : { kind: "event", effect: e.node }, this.finish(e.end, stop));
        // An effect with nothing before it, where one is needed ("gain 3¢" on an item): offered, with what it needs.
        else if (this.completing) this.terms(p, LEAF_TERMS, undefined, needsHead(kind));
        this.passive(p, forms, stop, push);
        if (forms.includes("level")) for (const lv of this.terms(p, [LEVEL]))
            this.passive(lv.end, ["static", "trigger"], stop, (ability, end) => push({ kind: "level", level: lv.n[0]!, ability }, end));
        if (forms.includes("soul")) for (const soul of this.terms(p, [SOUL]))
            this.passive(soul.end, ["static", "trigger"], stop, (ability, end) => push({ kind: "soul", ability }, end));
        if (forms.includes("entersAsItem")) for (const t of this.terms(p, [ENTERS])) push({ kind: "entersAsItem" }, this.finish(t.end, stop));
        return out;
    }

    /** A lasting ability, or a trigger and its effect. */
    private passive(p: number, forms: readonly AbilityNode["kind"][], stop: Stop, push: (node: Passive, end: number | null) => void): void {
        const at = (node: Passive, end: number | null) => push(end === null ? node : this.span(node, p, end), end);
        if (forms.includes("static")) {
            for (const st of this.terms(p, STATIC_TERMS)) at({ kind: "static", id: st.term.id!, ...this.numbers(st) }, this.finish(st.end, stop));
            for (const w of this.terms(p, WHILE_TERMS)) for (const st of this.terms(w.end, STATIC_TERMS))
                at({ kind: "static", id: st.term.id!, ...this.numbers(st), while: this.span({ id: w.term.tag!, ...this.numbers(w) }, p, w.end) }, this.finish(st.end, stop));
        }
        if (forms.includes("trigger")) for (const tr of this.terms(p, TRIGGER_TERMS)) {
            const trigger = TRIGGERS.find(t => t.id === tr.term.id)!;
            const effects: Hit<EffectNode>[] = [...this.effect(tr.end)];
            // "They may …", "they must …": "you may …" for that player (Trigger.theyMay).
            if (trigger.theyMay) {
                for (const may of this.terms(tr.end, [MAY]))
                    for (const e of this.effect(may.end)) effects.push({ node: this.span({ kind: "youMay", effect: e.node }, tr.end, e.end), end: e.end });
                for (const l of this.terms(tr.end, [...MAY_LEAF_TERMS, ...MUST_LEAF_TERMS])) effects.push({ node: this.span({ kind: "leaf", id: l.term.id!, ...this.numbers(l) }, tr.end, l.end), end: l.end });
            }
            for (const e of effects) at({ kind: "trigger", id: trigger.id, ...this.numbers(tr), effect: e.node }, this.finish(e.end, stop));
        }
    }

    /** An effect: one form, or forms one after the other ("A, then B", "A. B", "A and B"), or "A. If you do, B". */
    effect(p: number): Hit<EffectNode>[] {
        return this.memoized(`e${p}`, () => {
            const out: Hit<EffectNode>[] = [];
            const singles = this.single(p);
            out.push(...singles);
            for (const first of singles) {
                // "A. B": the period after A is its own, unless A ends with one ("choose one-…").
                const ended = /[.)\-:]/.test(this.s[first.end - 1] ?? "");
                for (const sep of this.terms(first.end, [THEN, ended ? SPACE : PERIOD, AND])) {
                    // Effects one after the other are on one line: the next line is another option or result.
                    if (this.s.slice(first.end, sep.end).includes("\n")) continue;
                    const link = sep.term.tag as "then" | "period" | "and";
                    for (const rest of this.effect(sep.end)) {
                        if (rest.node.kind === "conditional") continue;
                        const parts = rest.node.kind === "sequence" && rest.node.link === link ? [first.node, ...rest.node.parts] : [first.node, rest.node];
                        out.push({ node: this.span({ kind: "sequence", link, parts }, p, rest.end), end: rest.end });
                    }
                }
                if (first.node.kind === "leaf" || (first.node.kind === "youMay" && first.node.effect.kind === "leaf"))
                    for (const sep of this.terms(first.end, ended ? [] : [IF_YOU_DO, OTHERWISE])) if (!this.s.slice(first.end, sep.end).includes("\n")) for (const second of this.effect(sep.end))
                        out.push({ node: this.span({ kind: "conditional", link: sep.term.tag as "ifYouDo" | "otherwise", first: first.node, second: second.node }, p, second.end), end: second.end });
            }
            return out;
        });
    }

    /** One form: a leaf, "you may", "choose one-", a roll, a choice, what happens later, this card becoming an item. */
    private single(p: number): Hit<EffectNode>[] {
        return this.memoized(`s${p}`, () => {
            const out: Hit<EffectNode>[] = [];
            const add = (node: EffectNode, end: number) => out.push({ node: this.span(node, p, end), end });
            if (this.s[p] === HOLE) add({ kind: "leaf", id: HOLE_ID }, p + 1);
            for (const l of this.terms(p, LEAF_TERMS)) add({ kind: "leaf", id: l.term.id!, ...this.numbers(l) }, l.end);
            for (const may of this.terms(p, [YOU_MAY])) for (const e of this.effect(may.end)) add({ kind: "youMay", effect: e.node }, e.end);
            for (const c of this.terms(p, [CHOOSE_ONE])) for (const lines of this.lines(c.end)) add({ kind: "chooseOne", options: lines.node }, lines.end);
            for (const r of this.terms(p, ROLL_HEADS)) for (const results of this.results(r.end, 1)) {
                const how = r.term.tag === "activePlayer" ? { by: "activePlayer" as const } : r.term.tag === "times" ? { times: r.n[0]! } : {};
                add({ kind: "roll", ...how, results: results.node }, results.end);
            }
            for (const c of this.terms(p, CHOOSE_TERMS)) {
                const [who, link] = c.term.tag!.split(":") as [Chosen, "then" | "period"];
                for (const e of this.effect(c.end)) add({ kind: "choose", who, link, effect: e.node }, e.end);
                for (const they of this.terms(c.end, [THEY])) {
                    if (this.s[they.end] === HOLE) add({ kind: "choose", who, link, effect: this.span({ kind: "leaf", id: HOLE_ID }, they.end, they.end + 1), they: true }, they.end + 1);
                    for (const l of this.terms(they.end, THEY_LEAF_TERMS))
                        add({ kind: "choose", who, link, effect: this.span({ kind: "leaf", id: l.term.id!, ...this.numbers(l) }, they.end, l.end), they: true }, l.end);
                }
            }
            for (const h of this.terms(p, HELD_TERMS)) for (const e of this.effect(h.end)) {
                const tag = h.term.tag!;
                if (tag.startsWith("if:")) {
                    const condition = { kind: "condition" as const, id: tag.slice(3), ...this.numbers(h) };
                    add({ ...condition, effect: e.node }, e.end);
                    // "If …, A. Otherwise, B." (not after options or a roll's results: they end with their own line).
                    if (!this.s.slice(h.end, e.end).includes("\n")) for (const o of this.terms(e.end, [OTHERWISE])) if (!this.s.slice(e.end, o.end).includes("\n"))
                        for (const b of this.effect(o.end)) add({ ...condition, effect: e.node, otherwise: b.node }, b.end);
                    continue;
                }
                add(tag === "end" ? { kind: "atEndOfTurn", effect: e.node }
                    : tag === "played" ? { kind: "atEndOfTurn", played: true, effect: e.node }
                    : tag === "repeat" ? { kind: "repeat", times: h.n[0]!, effect: e.node }
                    : { kind: "tillEndOfTurn", n: [h.n[0]!, h.n[1]!], effect: e.node }, e.end);
            }
            for (const h of this.terms(p, EACH_HEADS)) {
                const who = h.term.tag as Subject;
                // Where a suggestion is checked: the leaf it would be (holeReadings).
                if (this.s[h.end] === HOLE) add({ kind: "each", who, effect: this.span({ kind: "leaf", id: HOLE_ID }, h.end, h.end + 1) }, h.end + 1);
                for (const l of this.terms(h.end, EACH_LEAF_TERMS))
                    add({ kind: "each", who, effect: this.span({ kind: "leaf", id: l.term.id!, ...this.numbers(l) }, h.end, l.end) }, l.end);
            }
            for (const b of this.terms(p, BECOMES_TERMS)) for (const a of this.ability(b.end, "item", "quote")) for (const tail of this.terms(a.end, TAIL_TERMS)) {
                const it = b.term.tag === "it";
                if (it !== (tail.term.tag === "monster-it")) continue;
                const card = tail.term.tag === "loot" ? "loot" : tail.term.tag === "event" ? "event" : "monster";
                add({ kind: "becomesItem", card, ability: a.node, ...(it ? { it: true } : {}) }, tail.end);
            }
            return out;
        });
    }

    /** At the end of a line: its period, unless it ends with one (it may be left out before a line break or at the end). */
    private endLine(e: number): number | null {
        if (/[.)\-:]/.test(this.s[e - 1] ?? "")) return e;
        const dot = /^[ \t]*\./.exec(this.s.slice(e)); // "2 [HP] ." as on cards
        if (dot) return e + dot[0].length;
        if (e === this.s.length) { this.expect(e, END); return e; }
        // Before a line break, the end, or the quote that closes the ability of a card that becomes an item.
        return /^[ \t]*(\n|"|$)/.test(this.s.slice(e)) ? e : null;
    }

    /** A line break (and spaces around it). */
    private newLine(p: number): number | null {
        let e = p;
        let broken = false;
        while (isWs(this.s[e])) { broken ||= this.s[e] === "\n"; e++; }
        if (e === this.s.length && !broken) { this.expect(p, NEW_LINE); return null; }
        return broken ? e : null;
    }

    /** The options of "choose one-", each on its own line, for each number of lines. */
    private lines(p: number): Hit<EffectNode[]>[] {
        return this.memoized(`l${p}`, () => {
            const out: Hit<EffectNode[]>[] = [];
            const begin = this.newLine(p);
            if (begin === null) return out;
            // Any effect, even one that isn't a line ("you may …", a roll): the validator says why it can't be one.
            for (const line of this.effect(begin)) {
                const e = this.endLine(line.end);
                if (e === null) continue;
                out.push({ node: [line.node], end: e });
                for (const more of this.lines(e)) out.push({ node: [line.node, ...more.node], end: more.end });
            }
            return out;
        });
    }

    /** The results of a roll, each on its own line ("1-3: …"), the faces from `next` on. */
    private results(p: number, next: number): Hit<{ from: number; to: number; effect: EffectNode }[]>[] {
        return this.memoized(`r${p}:${next}`, () => {
            const out: Hit<{ from: number; to: number; effect: EffectNode }[]>[] = [];
            const begin = this.newLine(p);
            if (begin === null || next > 6) return out;
            for (const face of this.terms(begin, FACE_TERMS, next < 6 ? [next, 6] : [next])) {
                const from = face.n[0]!;
                const to = face.n[1] ?? from;
                for (const line of this.effect(face.end)) {
                    const e = this.endLine(line.end);
                    if (e === null) continue;
                    const result = { from, to, effect: line.node };
                    out.push({ node: [result], end: e });
                    for (const more of this.results(e, to + 1)) out.push({ node: [result, ...more.node], end: more.end });
                }
            }
            return out;
        });
    }
}

/* The text as it is read: lowercase, the same length */

/** Dice faces as on cards ("rolls a ❷"), as numbers. */
const SAME_LENGTH: Record<string, string> = { "\r": " ", "\u00a0": " ", "\u0001": "?", "!": " ", "’": "'", "❶": "1", "➀": "1", "❷": "2", "➁": "2", "❸": "3", "➂": "3", "❹": "4", "➃": "4", "❺": "5", "➄": "5", "❻": "6", "➅": "6" };

/** Lowercase, "!" as a space and dice faces as numbers: the same length, so that positions are the typed text's. */
function lower(text: string): string {
    return text.split("").map(c => { const l = SAME_LENGTH[c] ?? c.toLowerCase(); return l.length === 1 ? l : c; }).join("");
}

/** Where the ability starts: after spaces, and "[Curse Effect]" (a curse's ability, or a cursed monster's, is written as any other). */
function start(s: string): number {
    let p = 0;
    while (isWs(s[p])) p++;
    if (s.startsWith("[curse effect]", p)) p += "[curse effect]".length;
    while (isWs(s[p])) p++;
    return p;
}

/**
 * What an effect needs before it on a card where an effect can't stand alone ("gain 3¢" on an item): "[Tap Effect]",
 * "[Paid Effect]" and a cost, or a trigger, as the card has them (CARD_ABILITIES). Each set of them is a sentence of its
 * own: an item has all three, a room the last two, a trinket, a monster or a curse a trigger.
 */
function needsHead(kind: CardKind): SerializedTranslation {
    const forms = CARD_ABILITIES[kind];
    const has = (form: AbilityNode["kind"]) => (forms.includes(form) ? "1" : "0");
    const key = NEEDS_HEAD[`${has("tap")}${has("paid")}${has("trigger")}`] ?? "customIssues.editor.needsHead.trigger";
    return customIssue(key, {
        card: A_CARD[kind],
        ...(forms.includes("tap") ? { tap: "[Tap Effect]" } : {}),
        ...(forms.includes("paid") ? { paid: "[Paid Effect]" } : {}),
        example: `${kind === "monster" ? "When this dies" : "At the start of your turn"}, `,
    });
}
/** By "[Tap Effect]", "[Paid Effect]", a trigger: 1 where the card has it. */
const NEEDS_HEAD: Partial<Record<string, `customIssues.${string}`>> = {
    "111": "customIssues.editor.needsHead.tapPaidTrigger",
    "011": "customIssues.editor.needsHead.paidTrigger",
    "001": "customIssues.editor.needsHead.trigger",
};

/* Reading a whole ability */

export interface Reading {
    tree: AbilityNode;
    /** Empty when the engine runs it as written. */
    issues: CatalogueIssue[];
    /** Its canonical text (renderAbility). */
    text: string;
}

export interface AbilityReading {
    /** The valid ones first, the one written as typed first among them. */
    readings: Reading[];
    /** Where no tree reads the text: how far it reads. */
    stop?: number;
}

/** The same text, layout aside (case, spaces and line breaks, a final period, "+" before a number). */
const loose = (text: string) => lower(text).replace(/\+(?=\d)/g, "").replace(/\s+/g, " ").replace(/\s*([.,:"])\s*/g, "$1").replace(/\.$/, "").trim();

export function readAbility(text: string, kind: CardKind): AbilityReading {
    const s = lower(text);
    const reader = new Reader(s, false);
    const seen = new Set<string>();
    const readings: Reading[] = [];
    for (const hit of reader.ability(start(s), kind, "end")) {
        const key = JSON.stringify(hit.node);
        if (seen.has(key)) continue;
        seen.add(key);
        readings.push({ tree: hit.node, issues: validateAbility(hit.node, kind), text: renderAbility(hit.node) });
    }
    const typed = loose(text);
    const score = (r: Reading) => (r.issues.length > 0 ? 4 : 0) + (r.text === text.trim() ? 0 : loose(r.text) === typed ? 1 : 2);
    readings.sort((a, b) => score(a) - score(b) || a.issues.length - b.issues.length);
    return readings.length > 0 ? { readings } : { readings, stop: reader.furthest };
}

/**
 * Why the text doesn't read from `stop` on (readAbility's), in words: what it needs first, or what could be written there.
 * Undefined when the text only stops at its end (it is unfinished).
 */
export function stopHint(text: string, kind: CardKind, stop: number): SerializedTranslation | undefined {
    const s = lower(text);
    const from = start(s);
    const forms = CARD_ABILITIES[kind];
    // "Gain 3¢" on an item: an effect, where one needs "[Tap Effect]" or a trigger before it.
    if (!forms.includes("play") && !forms.includes("event") && new Reader(s, false).effect(from).some(e => e.end >= stop)) return needsHead(kind);
    if (s.slice(stop).trim() === "") return undefined;
    const next = suggest(text.slice(0, stop), stop, kind).filter(x => !x.issue && !x.search && x.insert.trim() !== "").slice(0, 3)
        .map(x => x.insert === "\n" || x.insert.startsWith("\n") ? null : `"${x.insert.trim()}"`);
    if (next.length === 0) return customIssue("customIssues.editor.stop.nothing");
    // A roll's result starts with its faces: say so when that is what is missing.
    const first = next[0];
    if (first !== null && first !== undefined && /^\d/.test(first.slice(1)) && /^\s*\D/.test(s.slice(stop)))
        return customIssue("customIssues.editor.stop.faces", { faces: next.find(x => x !== null && /^"\d+-\d+:/.test(x)) ?? first });
    const items = next.map((x): IssueValue => x ?? customIssue("customIssues.editor.newLine"));
    return customIssue("customIssues.editor.stop.goOn", { next: issueList(items, "or") });
}

/* Suggestions */

/**
 * A number for each slot: as typed, else one that reads well: 2 before a plural ("discard 2 loot cards"), the one before
 * plus 1 in a pair ("attack rolls of 1 or 2", "1-2"), else the lowest.
 */
function filled(t: Term, n: number[]): number[] {
    const out: number[] = [];
    (t.slots ?? []).forEach(([min, max], i) => {
        if (n[i] !== undefined) { out.push(n[i]!); return; }
        const k = t.pieces.indexOf(i);
        const after = t.pieces[k + 1];
        const before = t.pieces[k - 1];
        const previous = typeof t.pieces[k - 2] === "number" ? out[t.pieces[k - 2] as number] : undefined;
        let value = min;
        if (previous !== undefined && typeof before === "string" && /^( or |-|, )$/.test(before)) value = previous + 1;
        else if (typeof after === "string" && /^ (\w+ )?\w+s\b/.test(after) && !/^ (\w+ )?\w+'s\b/.test(after)) value = Math.max(min, 2);
        out.push(Math.min(max, value));
    });
    return out;
}

/** The term's text with its numbers, as written on cards ("+1 [atk]", "the 3rd counter"), and where the numbers are. */
function written(t: Term, n: number[]): { text: string; numbers: [number, number][] } {
    let text = "";
    const numbers: [number, number][] = [];
    t.pieces.forEach((piece, k) => {
        if (typeof piece === "string") { text += piece; return; }
        const value = n[piece] ?? 1;
        // A stat bonus, as renderAbility writes it (STAT_BONUS): "+1 [atk]", "they gain +1 [atk] till end of turn", "+1 [hp] and +1 [atk]".
        const prev = t.pieces[k - 1];
        const bonus = typeof t.pieces[k + 1] === "string" && (t.pieces[k + 1] as string).startsWith(" [")
            && (k === 0 || (typeof prev === "string" && (/\b(gains?|have|has|gets?) $/.test(prev) || (/^ \[\w+\] and $/.test(prev) && text.endsWith(prev) && /\+\d+$/.test(text.slice(0, -prev.length))))));
        if (bonus) text += "+";
        const next = t.pieces[k + 1];
        const place = typeof next === "string" && next.startsWith(" counter is put")
            ? (value % 100 >= 11 && value % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[value % 10] ?? "th") : "";
        numbers.push([text.length, text.length + String(value).length]);
        text += `${value}${place}`;
    });
    if (t.role === "cost") text = text.replace(/: $/, ":\n");
    // As on cards: "[Tap Effect]", "[LV4 Effect]" (the same length).
    text = text.replace("[tap effect]", "[Tap Effect]").replace("[paid effect]", "[Paid Effect]").replace(/\[lv(\d+) effect\]/, "[LV$1 Effect]");
    // A sentence or a line starts with a capital, as on cards (". If you do, ", "\nGain it.").
    text = text.replace(/(\. |\n)([a-z])/g, (_, at: string, c: string) => at + c.toUpperCase());
    return { text, numbers };
}

/** Whether a sentence starts at p: the text starts with a capital there, as renderAbility writes it. */
function sentenceStarts(s: string, p: number): boolean {
    const before = s.slice(0, p);
    return /^\s*$/.test(before) || /([.:\-\]"]|\n)\s*$/.test(before);
}

interface Context { tree: AbilityNode; spans: WeakMap<object, [number, number]>; hole?: object }

/** The readings of the text up to `from`, a leaf written there (the hole). */
/** After a quote left open (the ability of a card that becomes an item): the ways the text closes it, to read it whole. */
function closings(prefix: string): string[] {
    return (prefix.match(/"/g)?.length ?? 0) % 2 === 1 ? Object.values(BECOMES_ITEM_TAIL).map(tail => `"${tail}`) : [""];
}

function holeReadings(prefix: string, kind: CardKind): Context[] {
    const out: Context[] = [];
    for (const closing of closings(prefix)) {
        const s = prefix + HOLE + closing;
        const reader = new Reader(s, false);
        for (const hit of reader.ability(start(s), kind, "end").slice(0, 12)) {
            let hole: object | undefined;
            const find = (node: unknown): void => {
                if (hole || !node || typeof node !== "object") return;
                if ((node as { id?: string }).id === HOLE_ID) { hole = node; return; }
                for (const v of Object.values(node)) find(v);
            };
            find(hit.node);
            if (hole) out.push({ tree: hit.node, spans: reader.spans, hole });
        }
    }
    return out;
}

function substitute<T>(node: T, hole: object, by: object): T {
    if (node === hole) return by as T;
    if (Array.isArray(node)) return node.map(x => substitute(x, hole, by)) as T;
    if (node && typeof node === "object") return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, substitute(v, hole, by)])) as T;
    return node;
}

/**
 * Whether an issue is about what is written at `from` or after it: the node it was found on (the deepest node read on its
 * path) doesn't end before it. An issue about an effect written before stays that effect's, unless it ends right there:
 * what follows it is what the issue is about ("Can't be followed by another effect").
 */
function blames(ctx: Context, path: readonly (string | number)[], from: number): boolean {
    let node: unknown = ctx.tree;
    let span = ctx.spans.get(ctx.tree);
    for (const key of path) {
        const next = (node as Record<string | number, unknown>)?.[key];
        if (!next || typeof next !== "object") break;
        node = next;
        span = ctx.spans.get(next) ?? span;
    }
    return span === undefined || span[1] >= from;
}

/**
 * Why it doesn't fit, checked in each context: undefined when one context has no issue about it, or none can tell. After a
 * text that is a valid ability by itself (`clean`), every issue is what is added's: what was written had none
 * ("Has several sentences" is about the effect before, but only once something follows it). A reading with an issue about
 * the text before is no way to read it, unless every reading has one ("Takes all that follows it" where the text goes on).
 */
function firstIssue(contexts: Context[], check: (ctx: Context) => CatalogueIssue[], from: number, clean = false): SerializedTranslation | undefined {
    let first: SerializedTranslation | undefined;
    let firstFlawed: SerializedTranslation | undefined;
    let flawedFits = false;
    for (const ctx of contexts) {
        const issues = check(ctx);
        const blamed = issues.filter(i => clean || blames(ctx, i.path, from));
        if (blamed.length < issues.length) {
            flawedFits ||= blamed.length === 0;
            firstFlawed ??= blamed[0]?.message;
            continue;
        }
        if (blamed.length === 0) return undefined;
        first ??= blamed[0]!.message;
    }
    if (first !== undefined) return first;
    return flawedFits ? undefined : firstFlawed;
}

/** The issues of an ability being typed: a "choose one-" with one option so far gets more. */
const checkTyped = (tree: AbilityNode, kind: CardKind) => validateAbility(tree, kind).filter(i => i.message.key !== TOO_FEW_OPTIONS.key);

/** Checks already made, as the same text is typed on: by card kind, text before it and term. */
const checked = new Map<string, SerializedTranslation | undefined>();

/** What can be written at the cursor, what fits first. */
export function suggest(text: string, cursor: number, kind: CardKind): Suggestion[] {
    cursor = Math.max(0, Math.min(cursor, text.length));
    const s = lower(text.slice(0, cursor));
    const reader = new Reader(s, true);
    reader.ability(start(s), kind, "end");
    const unique = new Map<string, Expected>();
    for (const x of reader.expected) {
        if (x.search && reader.complete.has(x.from)) continue;
        const key = `${x.from}|${x.term.label}|${x.term.role}`;
        const known = unique.get(key);
        if (!known || (known.search && !x.search) || (known.issue !== undefined && x.issue === undefined)) unique.set(key, x);
    }
    const holes = new Map<number, Context[]>();
    const cleans = new Map<number, boolean>();
    const isClean = (from: number) => {
        let clean = cleans.get(from);
        if (clean === undefined) {
            const before = s.slice(0, from);
            clean = before.trim() !== "" && readAbility(before, kind).readings.some(r => r.issues.length === 0);
            cleans.set(from, clean);
        }
        return clean;
    };
    const out: Suggestion[] = [];
    const scores = new Map<Suggestion, number>();
    for (const x of unique.values()) {
        const n = filled(x.term, x.n);
        const { text: raw, numbers: at } = written(x.term, n);
        const capital = sentenceStarts(s, x.from) ? raw.replace(/^[a-z]/, c => c.toUpperCase()) : raw;
        // After a word, "." or "," typed right before: a space, as on cards ("reveal it. Discard a loot card", ", then gain 1¢").
        const spaced = /[.,:;\w\]¢]/.test(s[x.from - 1] ?? "") && /^[a-z0-9[+]/i.test(capital);
        const insert = spaced ? ` ${capital}` : capital;
        const numbers = spaced ? at.map(([a, b]) => [a + 1, b + 1] as [number, number]) : at;
        const prefix = s.slice(0, x.from);
        const key = `${kind}|${prefix}|${x.term.role}|${x.term.id ?? x.term.label}|${n.join(",")}`;
        let issue: SerializedTranslation | undefined;
        if (x.issue !== undefined) issue = x.issue;
        else if (checked.has(key)) issue = checked.get(key);
        else {
            if (x.term.role === "effect") {
                // Put in the tree where the text so far leaves a leaf to write.
                let contexts = holes.get(x.from);
                if (!contexts) { contexts = holeReadings(prefix, kind); holes.set(x.from, contexts); }
                const leaf = { kind: "leaf" as const, id: x.term.id!, ...(x.term.slots?.length ? { n } : {}) };
                issue = firstIssue(contexts, ctx => checkTyped(substitute(ctx.tree, ctx.hole!, leaf), kind), x.from, isClean(x.from));
            } else {
                // Written there with what it needs after it (a probe effect, a line…), and read whole.
                let first: SerializedTranslation | undefined;
                let fits = false;
                let read = false;
                const typed = lower(raw); // the reader reads lowercase text ("[Tap Effect]", ". If you do, ")
                const wholes = (x.term.probes ?? [""]).flatMap(probe => closings(prefix + typed + probe).map(closing => prefix + typed + probe + closing));
                for (const whole of wholes) {
                    const r = new Reader(whole, false);
                    const contexts = r.ability(start(whole), kind, "end").slice(0, 12).map(h => ({ tree: h.node, spans: r.spans }));
                    if (contexts.length === 0) continue;
                    read = true;
                    const why = firstIssue(contexts, ctx => checkTyped(ctx.tree, kind), x.from, isClean(x.from));
                    if (why === undefined) { fits = true; break; }
                    first ??= why;
                }
                issue = fits || !read ? undefined : first;
            }
            checked.set(key, issue);
            if (checked.size > 20_000) checked.clear();
        }
        const suggestion: Suggestion = {
            from: x.from, insert, label: x.term.label, slots: x.term.slots, role: x.term.role, detail: x.term.detail,
            official: x.term.official, issue, numbers, search: x.search,
        };
        if (x.score) scores.set(suggestion, x.score);
        out.push(suggestion);
    }
    // Words of logic first, then what official cards use most. On a monster, the effects that say who does them first
    // ("the active player gains 3¢"): a monster's effect is rarely its own.
    const who = /^(the active player|each player|the attacking player|the player)\b/;
    const rank = (sg: Suggestion) => sg.role === "logic" ? 100_000 + (LOGIC_RANK.get(sg.label) ?? 0)
        : sg.official + (kind === "monster" && sg.role === "effect" && who.test(sg.label) ? 10_000 : 0);
    // A search: the texts with the most words typed first, a long text after the short ones.
    const found = (sg: Suggestion) => (scores.get(sg) ?? 0) * 10 - (sg.label.length > 100 ? 5 : 0);
    out.sort((a, b) => Number(a.issue !== undefined) - Number(b.issue !== undefined) || Number(a.search) - Number(b.search)
        || b.from - a.from || found(b) - found(a) || rank(b) - rank(a) || a.label.length - b.label.length || a.label.localeCompare(b.label));
    return out;
}

const LOGIC_RANK = new Map([TAP, PAID, LEVEL, SOUL, ENTERS, YOU_MAY, MAY, CHOOSE_ONE, ...ROLL_HEADS, ...CHOOSE_TERMS, THEY, ...HELD_TERMS, ...BECOMES_TERMS,
    ...TAIL_TERMS, THEN, PERIOD, SPACE, AND, IF_YOU_DO, OTHERWISE, NEW_LINE, ...FACE_TERMS, END].map(t => [t.label, t.rank ?? 0]));
