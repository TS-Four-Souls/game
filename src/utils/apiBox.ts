import type { VisualEffectBox } from "@/shared/api";

/** A box as the state sends it: its indices only (the engine's may have the ability's text, a description). */
export function apiBox(box: VisualEffectBox | null | undefined): VisualEffectBox | undefined {
    return box ? { startIndex: box.startIndex, endIndex: box.endIndex } : undefined;
}
