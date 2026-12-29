import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import type { AgentQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { INTERACTION_CLIENT_SCRIPT, INTERACTION_CLIENT_SCRIPT_TYPED_DATES, renderInteractionField, type createInteractionClient } from "@molis-ai/molis-work-design-system";
import { questionAnswer, questionProblems } from "@molis-ai/molis-work-plugin-sdk";

const amount: AgentQuestion = { index: 0, type: "number", prompt: "Amount", required: true, options: [], multiple: false, allow_other: false };

// Wire the rendered stepper's own input, bounds and +/- buttons to the same embedded client as the workbench.
function mount(value: string, options: { min?: number; max?: number; integer?: boolean; step?: number } = {}, script = INTERACTION_CLIENT_SCRIPT_TYPED_DATES) {
  const html = renderInteractionField("ask", { id: "n0", label: amount.prompt, control: { kind: "number", value, ...options } });
  const tag = /<input[^>]*data-ix-value="n0"[^>]*>/.exec(html)![0];
  const attr = (name: string) => new RegExp(name + '="([^"]*)"').exec(tag)?.[1];
  const listeners = new Map<string, (event: { target: object }) => void>();
  const root = { querySelectorAll: (key: string) => key === "[data-ix-field]" ? [field] : [], contains: () => true,
    addEventListener: (name: string, listen: (event: { target: object }) => void) => listeners.set(name, listen) };
  let focused = false;
  const input = { value: attr("value")!, inputMode: attr("inputmode"), dataset: { ixMin: attr("data-ix-min"), ixMax: attr("data-ix-max") },
    focus() { focused = true; }, closest: (key: string): object | null => key === "[data-ix-field]" ? field : null };
  const field = { dataset: { ixField: "n0" }, querySelectorAll: () => [], querySelector: (key: string) => key === "[data-ix-value]" || key === "input" ? input : null };
  class Button {
    dataset: { ixStepBy: string };
    constructor(by: string) { this.dataset = { ixStepBy: by }; }
    closest(key: string): object | null { return key === "button" ? this : key === ".mw-ix-number" ? field : null; }
    hasAttribute() { return false; }
  }
  const buttons = [...html.matchAll(/data-ix-step-by="([^"]+)"/g)].map(match => new Button(match[1]!));
  const changes: string[] = [];
  const create = runInNewContext(script, { Element: Button }) as typeof createInteractionClient;
  const client = create(root as never, { onChange: event => changes.push(String(event.value)) });
  const press = (sign: "+" | "-") => { listeners.get("click")!({ target: buttons[sign === "+" ? 1 : 0]! }); };
  const read = () => {
    const answer = questionAnswer(client.read());
    assert.ok(answer && "answers" in answer);
    const problems = questionProblems([{ ...amount, ...options }], answer.answers);
    return { visible: input.value, sent: answer.answers[0], problems, focused };
  };
  return { read, press, changes };
}

test("AC-27-8: increasing then decreasing a decimal gives the original answer back without a rounding tail or exponent", () => {
  for (const [original, up] of [["0.1", "1.1"], ["0.0000001", "1.0000001"], ["-0.9", "0.1"], ["-1.25", "-0.25"], ["-1", "0"]] as const) {
    const card = mount(original);
    const initial = card.read();
    card.press("+");
    assert.deepEqual(card.read(), { visible: up, sent: { question: 0, value: Number(up) }, problems: [], focused: false });
    card.press("-");
    assert.deepEqual(card.read(), initial);
    assert.deepEqual(card.changes, [up, original]);
  }
});

test("AC-27-8: a fractional step, an exponential step supplied by the renderer, bounds and integer steps stay in effect", () => {
  const tenths = mount(" .2 ", { min: 0.15, max: 0.35, step: 0.1 }, INTERACTION_CLIENT_SCRIPT);
  for (const step of ["+", "+", "-", "-"] as const) tenths.press(step);
  assert.deepEqual(tenths.changes, ["0.3", "0.35", "0.25", "0.15"]);
  assert.deepEqual(tenths.read().sent, { question: 0, value: 0.15 });
  const small = mount("+0.", { step: 1e-7, min: -1e-7 });
  small.press("-");
  assert.equal(small.read().visible, "-0.0000001");
  assert.deepEqual(small.read().sent, { question: 0, value: -1e-7 });
  const limit = mount("+0.100", { max: 0.1 });
  limit.press("+");
  assert.equal(limit.read().visible, "+0.100");
  assert.deepEqual(limit.changes, []);
  const minutes = mount("10.0", { min: 8, max: 13, step: 5, integer: true });
  minutes.press("+");
  minutes.press("-");
  assert.deepEqual(minutes.changes, ["13", "8"]);
});

test("AC-27-8: blank, invalid, inexact and oversized inputs are left in focus to edit without a new answer", () => {
  for (const value of ["", "  ", "bad", "0x10", "1e2", "0.99999999999999999", "1.0000000000000001", "9007199254740992", "9".repeat(5000),
    "0." + "0".repeat(5000) + "1", "0.10000000000000001", "0.00000000000000001", "9007199254740991", "1.25"]) {
    const card = mount(value, { integer: value === "1.25" });
    const before = card.read();
    card.press("+");
    assert.deepEqual(card.read(), { ...before, focused: true }, value.slice(0, 25));
    assert.deepEqual(card.changes, []);
  }
  const padded = mount("0".repeat(5000) + "1.5" + "0".repeat(5000));
  padded.press("-");
  assert.equal(padded.read().visible, "0.5");
});
