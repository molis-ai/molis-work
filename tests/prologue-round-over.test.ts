import assert from "node:assert/strict";
import test from "node:test";
import { onRoundStopped, roundOver, subtaskOver } from "../horizontal/agent-host/dist/adapters/prologue-round-over.js";

/** A round's signal, and whether the work its calls accepted was told to end. */
function round() {
  const controller = new AbortController(), told: unknown[] = [];
  return { controller, told, unfollow: onRoundStopped(controller.signal, reason => told.push(reason)) };
}
const allowed = () => undefined, withdrawn = () => { throw new Error("withdrawn"); };

test("C-09 work a round accepted goes on when the round had run its course, and ends when it was stopped", () => {
  const over = round(), stopped = round(), left = round();
  over.controller.abort(roundOver(true));
  stopped.controller.abort(roundOver(false));
  left.unfollow();
  left.controller.abort();
  assert.deepEqual([over.told.length, stopped.told.length, left.told.length], [0, 1, 0]);
  const late = new AbortController(), told: unknown[] = [];
  late.abort();
  onRoundStopped(late.signal, reason => told.push(reason));
  assert.equal(told.length, 1, "a round already stopped is not missed");
});

test("C-09 work a subtask accepted belongs to the round it worked for: stopping that round ends it, and the round running its course does not", () => {
  for (const [end, ends] of [[false, 1], [true, 0]] as const) {
    const parent = new AbortController(), child = round();
    child.controller.abort(subtaskOver(true, allowed, parent.signal));
    assert.equal(child.told.length, 0, "the subtask ran its course");
    parent.abort(roundOver(end));
    assert.equal(child.told.length, ends, `parent ran its course: ${end}`);
  }
  const alone = round(), refused = round(), cut = round();
  alone.controller.abort(subtaskOver(true, allowed, undefined));
  refused.controller.abort(subtaskOver(true, withdrawn, undefined));
  cut.controller.abort(subtaskOver(false, allowed, undefined));
  assert.deepEqual([alone.told.length, refused.told.length, cut.told.length], [0, 1, 1], "a subtask whose caller lost its authority, or that was stopped, takes its work with it");
});
