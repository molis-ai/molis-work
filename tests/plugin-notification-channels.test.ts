// 125-3a: a Manifest's `notifications.channels`, the kinds of notification a person sees under a plugin in Settings. Every rule has a
// Manifest that passes and one that breaks only that rule, with what the author is told written out.
import assert from "node:assert/strict";
import test from "node:test";
import { NOTIFICATION_LEVELS, REMINDER_CHANNEL_ID } from "@molis-ai/molis-work-contracts/platform/notifications";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { DECLARATION_UI, declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";

const channel = (over: Record<string, unknown> = {}) => ({ channel_id: "nudge", name: "Time to nudge", description: "Someone you wait for is past the date you set", recommended: "gentle", ...over });
const problems = (notifications: unknown, parts: Record<string, unknown> = {}) => manifestProblems(declarationManifest({ notifications, ...parts }));
const kinds = (...channels: unknown[]) => problems({ channels });

test("declared kinds are kept as written, at any level, and a plugin without them is unchanged", () => {
  const channels = NOTIFICATION_LEVELS.map(recommended => channel({ channel_id: `kind-${recommended}`, recommended }));
  assert.deepEqual(parsePluginManifest(declarationManifest({ notifications: { channels } })).notifications, { channels });
  assert.equal(parsePluginManifest(declarationManifest()).notifications, undefined);
});

test("notifications holds a non-empty list of kinds and nothing else", () => {
  assert.equal(problems([channel()]), "notifications must be an object");
  assert.equal(problems({}), "notifications.channels must declare at least one kind; omit notifications otherwise");
  assert.equal(kinds(), "notifications.channels must declare at least one kind; omit notifications otherwise");
  assert.equal(problems({ channels: [channel()], level: "strong" }), "Unknown fields in notifications: level");
  assert.equal(kinds("nudge"), "Each entry in notifications.channels must be an object");
  assert.equal(kinds(channel({ sound: true })), "Unknown fields in notifications.channels: sound");
});

test("a kind has an id of its own, a name, a line saying when it is sent, and one of the four levels", () => {
  const badId = "notifications.channels channel_id must start with a lowercase letter and use only lowercase letters, digits, and '-' (at most 64 chars)";
  assert.equal(kinds(channel({ channel_id: "Nudge" })), badId);
  assert.equal(kinds(channel({ channel_id: `n${"x".repeat(64)}` })), badId);
  // A kind without a usable id is named by its place in the list, so its other problems still say which one.
  assert.equal(kinds(channel(), channel({ channel_id: 7, name: "" })), `${badId}；Notification kind #2 requires a name on one line (at most 80 chars)`);
  assert.equal(kinds(channel(), channel()), "Duplicate notifications.channels channel_id: nudge");
  for (const name of [" ", undefined, "x".repeat(81), "a\nb"]) assert.equal(kinds(channel({ name })), "Notification kind nudge requires a name on one line (at most 80 chars)");
  for (const description of ["", undefined, "x".repeat(201), "a\nb"]) {
    assert.equal(kinds(channel({ description })), "Notification kind nudge requires a description on one line (at most 200 chars)");
  }
  for (const recommended of ["loud", undefined, 0]) assert.equal(kinds(channel({ recommended })), "Notification kind nudge recommended must be one of strong, gentle, silent, off");
});

test("the due reminder is the platform's kind: a plugin has it already and may not declare it", () => {
  assert.equal(kinds(channel({ channel_id: REMINDER_CHANNEL_ID })), "Notification kind reminder is the platform's: a plugin that keeps reminder times has it without declaring it");
});

test("localized words of a kind are checked like the Manifest's other declarations", () => {
  const texts = { name_text: { key: "declaration-rules.nudge.name" }, description_text: { key: "declaration-rules.nudge.about" } };
  assert.equal(problems({ channels: [channel(texts)] }, { ui: DECLARATION_UI }), "");
  assert.match(kinds(channel(texts)), /ui\.locales/u);
  for (const field of ["name_text", "description_text"]) {
    for (const wrong of [{ key: "other.nudge.name" }, { key: "declaration-rules.nudge.name", args: [] }, { literal: "a\nb" }]) {
      const said = problems({ channels: [channel({ [field]: wrong })] }, { ui: DECLARATION_UI });
      assert.ok(said.includes("nudge") && said.includes(field), said);
    }
  }
});

test("a plugin without code has nothing to send with, so it declares no kinds", () => {
  assert.match(problems({ channels: [channel()] }, { entrypoints: [] }), /notifications/u);
});
