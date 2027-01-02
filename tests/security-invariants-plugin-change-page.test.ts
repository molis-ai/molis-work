import assert from "node:assert/strict";
import test from "node:test";
import "./fixtures/studio-page-words.js";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { entryFile, shownKey, updateView } from "../horizontal/plugin-studio/src/browser/change.js";

// S-studio-sandbox-contained: the Studio's page has what the person's entries say, and its team does not. What goes to the team is what they press to show.
test("S-studio-sandbox-contained of what was found with the person's entries the assistant is given the one they press to show, and the page says before that it stays in the conversation", t => {
  t.after(installTextForTest({ locale: "en", packs: [] }));
  const finding = { code: "entries-changed" as const, capability_id: "costs.list", text: "Two entries read differently", told: [{ before: { id: "1", title: "TRAIN" }, after: { id: "1", title: "Train" } }, { before: { id: "2", title: "DINNER" }, after: { id: "2", title: "Dinner" } }] };
  const own = { partition_id: "own", name: "Mine", held_back: false, entries: { before: 2, after: 2 }, findings: [finding] };
  const drawn = (...seen: string[]) => updateView({ of: "2", told: { spaces: [own, { ...own, partition_id: "trip", name: "Trip", held_back: true }] } } as never, { busy: null, stays: false, trying: false, unfinished: null, resumes: false, gone: [], shown: new Set(seen) }, false);
  const presses = (html: string) => [...html.matchAll(/data-act="show-entry" data-value="([^"]+)"/gu)].map(([, value]) => value);
  const first = shownKey("own", 0, 0), second = shownKey("own", 0, 1);
  assert.deepEqual(presses(drawn()), [first, second], "each entry by itself, and none of a place that is held back");
  assert.ok(drawn().includes("[plugin-builder.page.told.show-note]"));
  assert.deepEqual(presses(drawn(first)), [second], "what they showed is said to be shown");
  const file = entryFile(finding, finding.told[0]!);
  assert.ok(file.includes("TRAIN") && file.includes("costs.list") && !/dinner/iu.test(file), "that entry alone");
});
