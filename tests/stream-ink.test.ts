import assert from "node:assert/strict";
import test from "node:test";
import { inkRamp, inkStart, readyForInk, scheduleInk, wordEnds, type InkStart } from "../packages/design-system/dist/stream-ink.js";

test("CUI-03: a single glyph continuously clears from left to right over 320 ms", () => {
  assert.deepEqual(inkRamp([0]), [[0, 0, 0]]);
  let before = [0, 0, 0];
  for (let age = 8; age < 320; age += 8) {
    const ramp = inkRamp([age])[0]!;
    assert.ok(ramp[0] > ramp[1] && ramp[1] > ramp[2]);
    assert.ok(ramp.every((alpha, i) => alpha > before[i]! && alpha < 1));
    before = ramp;
  }
  assert.equal(inkRamp([160])[0]![1], 0.5);
  assert.deepEqual(inkRamp([320]), [[1, 1, 1]]);
});

test("CUI-03: the next word joins the moving edge without flashing or lightening its neighbour", () => {
  const first = inkRamp([70])[0]!;
  const next = inkRamp([70, 0]);
  assert.deepEqual(next[0], first);
  assert.deepEqual(next[1], [0, 0, 0]);
  const [older, newer] = inkRamp([96, 64]);
  assert.equal(older![2], newer![0]);
  assert.ok(older![1] > inkRamp([96])[0]![1]);
  const paused = inkRamp([264])[0]!;
  assert.deepEqual(inkRamp([264, 0])[0], paused);
});

test("CUI-03: group only at whole-word boundaries, including punctuation, emoji and combining marks", () => {
  const short = "Cafe\u0301, 👩🏽‍💻 now!";
  assert.deepEqual(wordEnds(short), [short.indexOf("now"), short.length]);
  const mixed = "审核，👩‍👩‍👧‍👧テスト Cafe\u0301! ".repeat(50);
  const ends = wordEnds(mixed);
  assert.ok(ends.length > 1 && ends.length <= 7);
  assert.equal(ends.at(-1), mixed.length);
  const boundaries = new Set(Array.from(new Intl.Segmenter().segment(mixed), part => part.index + part.segment.length));
  assert.ok(ends.every((end, i) => boundaries.has(end) && end > (ends[i - 1] ?? 0)));
});

test("CUI-03: the first word after a pause starts at arrival, bursts accelerate only the waiting tail", () => {
  const short = Array.from({ length: 3 }, () => inkStart(1560));
  scheduleInk(short, 250, 1560);
  assert.deepEqual(short.map(word => word.at), [1560, 1592, 1624]);
  const burst = [...short.slice(1), ...Array.from({ length: 7 }, () => inkStart(1570))];
  scheduleInk(burst, 1560, 1570);
  assert.ok(burst[0]!.at >= 1570 && burst[0]!.at < 1592);
  assert.ok(burst[1]!.at < 1624);
  assert.ok(burst.at(-1)!.at <= 1666);
  assert.ok(burst.every((word, i) => !i || word.at >= burst[i - 1]!.at));
});

test("CUI-03: arrivals under load start within 120 ms on slow and fast displays", () => {
  for (const hz of [24, 30, 60, 120]) {
    const frame = 1000 / hz;
    let now = 0, last = -Infinity, read = 0;
    const pending: InkStart[] = [], arrivals: number[] = [];
    for (let i = 0; i < 100; i++) {
      if (i < 90 && i % 5 < 3) {
        for (let part = 0; part < 7; part++) {
          pending.push(inkStart(now));
          arrivals.push(now);
        }
        scheduleInk(pending, last, now);
      }
      while (pending.length && readyForInk(pending[0]!, now, frame)) {
        const word = pending.shift()!;
        last = Math.min(now, word.at);
        assert.ok(now - arrivals[read++]! <= 120, `${hz} Hz missed the display deadline`);
      }
      now += frame;
    }
    assert.equal(read, arrivals.length);
  }
});
