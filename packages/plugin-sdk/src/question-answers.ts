/**
 * What a question card sends back, as an Agent run takes it (specs/ai-interaction-experience A1, A2, T1).
 *
 * The Assistant and plugin pages share a field convention. A questionnaire uses `q<n>` for choice question `n`,
 * and `t<n>`, `n<n>`, `d<n>`, `w<n>` and `r<n>` for text, number, date, date and time, and reference questions.
 * A single prompt uses `pick` and `text`. The shared client reads these fields into an answer. The Runtime checks
 * the answer against its pending question, including whether each field belongs to that question.
 *
 * A questionnaire is answered question by question (every question once, one left untouched as an empty pick or `null`); a
 * number that reads as one goes as a number and anything else as written, for the rules to refuse; a date and time goes in
 * this computer's time zone. A question in words goes with the words written, or else the option picked. Nothing given is
 * `null`, so the surface asks for an answer instead of sending an empty one. A date and time is written with this
 * computer's offset on that day; one with an unreadable part goes as written. A picked object is held as `<kind> <id>` with the
 * label it was offered with; the Host replaces that label with its owner's before the run sees it (S-26).
 *
 * Self-contained on purpose (no imports at run time, no module state): a page factory embeds it as text.
 */
export function questionAnswer(values: unknown):
  { answers: Array<{ question: number; indexes: number[]; other?: string } | { question: number; value: string | number | null | Array<{ kind: string; id: string; label: string }> }> } | { text: string } | null {
  if (!values || typeof values !== "object" || Array.isArray(values)) return null;
  const held = values as Record<string, unknown>;
  const picked = (value: unknown): string[] => {
    const list = Array.isArray(value) ? value : value && typeof value === "object" ? (value as { picked?: unknown }).picked : typeof value === "string" && value ? [value] : [];
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
  };
  const trim = (value: unknown) => typeof value === "string" ? value.trim() : "";
  const two = (n: number) => String(n).padStart(2, "0");
  const moment = (value: unknown): string | null => {
    const { date: d, time: t } = (value && typeof value === "object" ? value : {}) as { date?: unknown; time?: unknown };
    const date = trim(d), time = trim(t), day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date), at = /^(\d{1,2}):(\d{2})$/.exec(time);
    if (!day || !at) return date || time ? `${date}T${time}` : null;
    const local = new Date(+day[1]!, +day[2]! - 1, +day[3]!, +at[1]!, +at[2]!);
    // A gap in the local clock rolls forward in Date. Keep it visibly invalid for the card to correct.
    if (local.getFullYear() !== +day[1]! || local.getMonth() !== +day[2]! - 1 || local.getDate() !== +day[3]!
      || local.getHours() !== +at[1]! || local.getMinutes() !== +at[2]!) return `${date} ${time}`;
    const off = -local.getTimezoneOffset(), size = Math.abs(off);
    return `${date}T${two(+at[1]!)}:${at[2]}${off < 0 ? "-" : "+"}${two(Math.floor(size / 60))}:${two(size % 60)}`;
  };
  const objects = (value: unknown) => (Array.isArray(value) ? value : []).map(ref => {
    const named = String((ref as { value?: unknown })?.value ?? ""), at = named.indexOf(" ");
    return { kind: named.slice(0, Math.max(at, 0)), id: named.slice(at + 1), label: String((ref as { label?: unknown })?.label ?? "") };
  });
  const typed: Record<string, (value: unknown) => string | number | null | ReturnType<typeof objects>> = {
    t: value => trim(value) || null, d: value => trim(value) || null, w: moment, r: objects,
    n: value => {
      const text = trim(value);
      if (!text) return null;
      if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(text)) return text;
      const parsed = Number(text);
      // Never turn an inexact decimal into an integer answer or round an oversized integer.
      if (Number.isInteger(parsed) && (!Number.isSafeInteger(parsed) || /\.\d*[1-9]/.test(text))) return text;
      return Number.isFinite(parsed) ? parsed : text;
    },
  };
  const numbered = Object.keys(held).filter(id => /^[qtndwr]\d+$/.test(id));
  if (numbered.length) {
    return { answers: numbered.map(id => {
      const question = Number(id.slice(1)), read = typed[id[0]!];
      if (read) return { question, value: read(held[id]) };
      const own = trim(held[id] && typeof held[id] === "object" && !Array.isArray(held[id]) ? (held[id] as { other?: unknown }).other : undefined);
      return { question, indexes: picked(held[id]).map(Number).filter(Number.isSafeInteger), ...(own ? { other: own } : {}) };
    }) };
  }
  const text = trim(held.text);
  const pick = picked(held.pick)[0];
  return text ? { text } : pick ? { text: pick } : null;
}
