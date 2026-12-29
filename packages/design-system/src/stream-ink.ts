/** The two clocks of a reply. A word starts within 120 ms of its packet;
 * the ink itself can keep coming clear while later words start. */
export const INK_MS = 320;
export const LIVE_INK = 6, MAX_GROUPS = LIVE_INK + 1;
const STEP_MS = 32, HORIZON_MS = 96, DEADLINE_MS = 120;
let words: Intl.Segmenter | undefined;

export type InkStart = { at: number; deadline: number };

/** Offsets in a fresh Text node, never in the owner's HTML. Word boundaries
 * preserve grapheme clusters. Spaces and punctuation stay with the word before. */
export function wordEnds(text: string, limit = MAX_GROUPS): number[] {
  if (limit <= 1 || typeof Intl.Segmenter !== "function") return [text.length];
  words ??= new Intl.Segmenter(undefined, { granularity: "word" });
  const ends: number[] = [];
  for (const part of words.segment(text)) {
    const end = part.index + part.segment.length;
    if (!part.isWordLike && ends.length) ends[ends.length - 1] = end;
    else ends.push(end);
  }
  // A burst has at most seven display opportunities over the next 96 ms.
  if (ends.length <= limit) return ends;
  return Array.from({ length: limit }, (_, i) => ends[Math.ceil((i + 1) * ends.length / limit) - 1]!);
}

/** Replan only the unreleased tail. Extra traffic can bring an existing
 * deadline forward but cannot push a single word further back. */
export function scheduleInk(pending: InkStart[], last: number, now: number) {
  const steps = pending.length - (now - last >= STEP_MS ? 1 : 0);
  const stride = Math.min(STEP_MS, HORIZON_MS / Math.max(1, steps));
  let next = Math.max(now, last + stride);
  for (const part of pending) {
    part.at = Math.min(part.at, next, now + HORIZON_MS);
    next = part.at + stride;
  }
}

export function inkStart(now: number): InkStart {
  return { at: now + HORIZON_MS, deadline: now + DEADLINE_MS };
}

export function readyForInk(start: InkStart, now: number, frame: number) {
  return start.at <= now || start.deadline <= now + frame;
}

const smooth = (x: number) => x * x * (3 - 2 * x);
const joining = (age: number) => smooth(Math.min(1, age / 44));

/** Left, centre and right opacity of each live fragment, oldest first.
 * Neighbouring soft edges meet. A long pause never lightens a previous
 * word, and a single character still has a moving edge inside it. */
export function inkRamp(ages: readonly number[]): [number, number, number][] {
  const phase = ages.map((age, i) => {
    let overlap = 0;
    for (let n = i + 1; n < ages.length; n++) overlap += joining(ages[n]!);
    return Math.min(1, age / INK_MS + overlap / LIVE_INK);
  });
  return phase.map((p, i) => {
    const width = 0.92 * p * (1 - p);
    const left = Math.min(p + width, i ? (phase[i - 1]! + p) / 2 : 1);
    // Ease the shared edge in at the same rate as the arriving neighbour.
    // Otherwise even a completely transparent new glyph darkens its predecessor.
    const edge = p - width;
    const right = i + 1 < phase.length
      ? edge + joining(ages[i + 1]!) * Math.max(0, (phase[i + 1]! + p) / 2 - edge)
      : edge;
    return [smooth(left), smooth(p), smooth(right)];
  });
}
