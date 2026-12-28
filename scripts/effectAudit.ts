/**
 * Selection-mode audit of the effect parser (CUSTOM_CARDS_PLAN.md §4.2).
 *
 * Step 1 (this file): extract every exact-text branch ("case" label) of the parser, rebuild a sample text from it and
 * parse it with selectionOnResolve = false and = true.
 *
 *   bun run scripts/effectAudit.ts [out.json]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { GameParameters } from "@/models/gameParameters";
import { Game } from "@/models/game";
import { effectParser } from "@/models/effects/parsing/effectParser";

export interface CaseLabel {
    fn: string;
    label: string;
    line: number;
}

/** Every `case "..."` label of the parser, with the function it belongs to. */
export function extractCaseLabels(path = "src/models/effects/parsing/effectParser.ts"): CaseLabel[] {
    const lines = readFileSync(path, "utf8").split("\n");
    const labels: CaseLabel[] = [];
    let fn = "";
    lines.forEach((line, i) => {
        const f = /^(?:export\s+)?function\s+(\w+)/.exec(line);
        if (f) fn = f[1]!;
        const c = /^\s*case\s+("(?:[^"\\]|\\.)*")\s*:/.exec(line);
        if (c) labels.push({ fn, label: JSON.parse(c[1]!) as string, line: i + 1 });
    });
    return labels;
}

/** Replaces each masked number ("x" standing alone, or before an ordinal suffix) by a sample value. */
export function instantiate(label: string, values: number[] = [1, 2, 3, 4, 5, 6]): string {
    let i = 0;
    return label.replace(/(?<![a-z])x(?=(?:st|nd|rd|th)\b|[^a-z]|$)/g, () => String(values[Math.min(i++, values.length - 1)]));
}

function selectorSummary(selectors: { min: number; max: number; description: any }[]): string {
    return selectors.map(s => `${s.description?.key ?? "?"}[${s.min}..${s.max}]`).join(", ");
}

async function dynamicAudit(filter: string | undefined, file: string): Promise<void> {
    const { runEffectAnyVariant } = await import("./effectAuditWorld");
    const labels = extractCaseLabels().filter(c => filter === undefined || c.label.includes(filter) || String(c.line) === filter);
    const log = console.log;
    const out: any[] = [];
    for (const c of labels) {
        const text = instantiate(c.label);
        console.log = () => {};
        const select = await runEffectAnyVariant(text, "select");
        const resolve = await runEffectAnyVariant(text, "resolve", select.selectors);
        console.log = log;
        out.push({ ...c, text, select, resolve });
        if (filter !== undefined) log(JSON.stringify(out.at(-1), null, 1));
    }
    writeFileSync(file, JSON.stringify(out, null, 1));
    log(`${out.length} labels run`);
}

/** Ways to combine an effect with others; `{e}` is the effect, `{f}` a simple second effect. */
export const COMPOSITES: Record<string, string> = {
    youMay: "you may {e}",
    chooseOne: "choose one-\n{e}\ngain 1¢",
    roll: "roll-\n1-6: {e}",
    then: "gain 1¢, then {e}",
    period: "gain 1¢. {e}",
    ifYouDo: "loot 1. if you do, {e}",
};

/** Runs each effect that works alone in both modes inside each composite form, in both modes. */
async function compositeAudit(runFile: string, file: string, only?: string): Promise<void> {
    const { runEffect, isOk } = await import("./effectAuditWorld");
    const runs = JSON.parse(readFileSync(runFile, "utf8")) as any[];
    const leaves = runs.filter(r => isOk(r.select) && r.select.variant === "item" && isOk(r.resolve) && r.resolve.variant === "item");
    const log = console.log;
    const out: any[] = [];
    for (const [name, form] of Object.entries(COMPOSITES)) {
        if (only !== undefined && name !== only) continue;
        for (const leaf of leaves) {
            const text = form.replace("{e}", leaf.text).replace("{f}", "gain 1¢");
            console.log = () => {};
            const select = await runEffect(text, "select", leaf.select.selectors);
            const resolve = await runEffect(text, "resolve", leaf.select.selectors);
            console.log = log;
            out.push({ form: name, line: leaf.line, leaf: leaf.text, text, select, resolve });
        }
        log(`${name}: ${out.filter(o => o.form === name && !(isOk(o.select) && isOk(o.resolve))).length} of ${leaves.length} fail`);
    }
    writeFileSync(file, JSON.stringify(out, null, 1));
}

if (import.meta.main && process.argv[2] === "run") {
    await dynamicAudit(process.argv[4], process.argv[3] ?? "effect-audit-run.json");
    process.exit(0);
}

if (import.meta.main && process.argv[2] === "compose") {
    await compositeAudit(process.argv[3]!, process.argv[4] ?? "effect-audit-composite.json", process.argv[5]);
    process.exit(0);
}

if (import.meta.main && !["run", "compose"].includes(process.argv[2] ?? "")) {
    const params = new GameParameters(() => {});
    const game = new Game("audit", params);
    const out: any[] = [];
    for (const c of extractCaseLabels()) {
        const text = instantiate(c.label);
        const row: any = { ...c, text };
        for (const mode of [false, true]) {
            try {
                const parsed = effectParser(text, game, mode);
                row[mode ? "resolve" : "select"] = { ok: true, selectors: selectorSummary(parsed.targetSelectors as any) };
            } catch (e) {
                row[mode ? "resolve" : "select"] = { ok: false, error: String((e as Error).message).slice(0, 160) };
            }
        }
        out.push(row);
    }
    const file = process.argv[2] ?? "effect-audit-static.json";
    writeFileSync(file, JSON.stringify(out, null, 1));
    const failed = out.filter(r => !r.select.ok || !r.resolve.ok);
    const leaking = out.filter(r => r.resolve.ok && r.resolve.selectors !== "");
    console.log(`${out.length} labels, ${failed.length} fail to parse in a mode, ${leaking.length} keep target selectors on resolve`);
}
