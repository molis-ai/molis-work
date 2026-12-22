import type { FragmentOffersInput } from "@molis-ai/molis-work-contracts/platform/actions";

/** A selected passage as something to keep: what to call it, its words as they were selected, and where they came from. */
export interface PassageDraft {
  /** The heading the passage is under, else its own first line; kept whole. */
  readonly title: string;
  readonly text: string;
  readonly source?: string;
}

const firstLine = (text: string) => text.split(/\r?\n/u).map(line => line.trim()).find(Boolean) ?? "";

/**
 * For an entry's `prepare` that keeps a passage as it is, with no model. `null` when there is no passage in what was selected: nothing
 * but blanks, a single word, or whole objects.
 */
export function passageDraft({ fragment }: FragmentOffersInput): PassageDraft | null {
  if (fragment.granularity === "word" || fragment.granularity === "object" || fragment.granularity === "objects") return null;
  const parts = fragment.targets;
  if (!parts.some(part => part.text.trim())) return null;
  const nearest = (fragment.heading_path ?? []).map(heading => heading.trim()).filter(Boolean).at(-1) ?? "";
  const source = fragment.object.title?.trim();
  return { title: (parts[0]!.role === "heading" ? firstLine(parts[0]!.text) : nearest) || parts.map(part => firstLine(part.text)).find(Boolean)!,
    text: parts.map(part => part.text).join("\n"), ...(source ? { source } : {}) };
}
