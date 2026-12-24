import assert from "node:assert/strict";
import test from "node:test";
import { surfaceTextState } from "../apps/workbench/src/browser/language-entry.js";

// The words a page holds beside its own (surface-composition §14.6): the home's until it is replaced, any other answer's for the page's life.
const RISK = "owner-risk", TODO = "owner-todo";

test("the page keeps the words of an answer beside the home's own, and never mixes two halves of a plugin that disagree", async () => {
  const packs: Record<string, { owner: string; locale: string; messages: Record<string, string> }[]> = {
    state: [{ owner: RISK, locale: "en", messages: { "risk.status.mitigating": "Mitigating" } }],
    home: [{ owner: RISK, locale: "en", messages: { "risk.presentation.empty": "No open risks" } }],
    other: [{ owner: TODO, locale: "en", messages: { "todo.status.doing": "Active" } }],
    newer: [{ owner: RISK, locale: "en", messages: { "risk.status.mitigating": "In hand" } }],
  };
  const request = (async (address: string) => ({ texts: new URL(address, "http://page").searchParams.getAll("surface_text").map(ref => ({ ref, owner: packs[ref]![0]!.owner, packs: packs[ref] })) })) as never;
  let selected = 0;
  const state = surfaceTextState(() => request, () => "en", () => { selected++; }), text = globalThis.molisWorkSurfaceText!;
  const shown = () => Object.assign({}, ...state.packs().map(pack => pack.messages)) as Record<string, string>;
  const grant = (ref: string, partition_id: string | null) => [{ ref, owner: packs[ref]![0]!.owner, positions: [], partition_id }], signal = new AbortController().signal;
  await text.keep("/words", grant("state", "project"), signal);
  await text.install("/words", grant("home", "project"), signal);
  text.release(["home"]);
  assert.deepEqual(shown(), { "risk.status.mitigating": "Mitigating" }, "the home gives back only its own words");
  await text.keep("/words", [...grant("newer", null), ...grant("other", null)], signal);
  assert.equal(shown()["risk.status.mitigating"], "Mitigating");
  assert.equal(shown()["todo.status.doing"], "Active", "a half that disagrees costs no other plugin of the same answer its words");
  await text.keep("/words", grant("newer", "project"), signal);
  assert.equal(shown()["risk.status.mitigating"], "In hand", "the same source read again runs a newer release");
  assert.equal(selected, 5);
  await text.install("/words", [...grant("state", "project"), ...grant("newer", null), ...grant("other", null)], signal);
  assert.deepEqual(state.packs().slice(-2).map(pack => pack.messages), [{ "risk.status.mitigating": "Mitigating" }, { "todo.status.doing": "Active" }],
    "the home too leaves out only the half that disagrees with the one before it");
});
