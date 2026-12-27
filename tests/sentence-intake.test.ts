import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import assert from "node:assert/strict";
import test from "node:test";
import { PERSONAL_SPACE_PROJECT_ID, type FragmentActionOffer, type FragmentOffersInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { sanitizePluginDirectory } from "@molis-ai/molis-work-app-workbench";
import { clientPluginDirectory } from "@molis-ai/molis-work-app-workbench/testing";
import { createTodoActionHandlers, todoActions } from "@molis-ai/molis-work-plugin-todo";
import { projectDirectoryWords } from "@molis-ai/molis-work-ui-host";
import { prepareLingguangFragmentOffers } from "../plugins/native/lingguang/dist/actions.js";
import { preparePagesIntakeOffers } from "../plugins/native/pages/dist/intake-offers.js";

// 111-3a 「记一句」: where a sentence can go is read from Manifests, and what each owner makes of it is the person's words.

test("a plugin's place for a sentence is its entry that keeps one at once and can be undone; one a model drafts, a proposal, a delivery or a blank one is none", () => {
  const entry = (intake: Record<string, unknown>, undo = true) => ({ capability_id: `ledger.${String(intake.intake_id)}`, operation: "command" as const,
    action: { intake: { item_kind: "note", title: "Note", verb: "Note", describe: "", examples: ["A line"], prepare: { capability_id: "ledger.offers" }, ...intake }, ...(undo ? { undo: { capability_id: "ledger.revert", input: {} } } : {}) } });
  const placeOf = (...actions: unknown[]) => {
    const plugin_id = "1f4e90b7-2849-4c0c-9168-2d858a54f9d8";
    const words = projectDirectoryWords({ plugin_uuid: plugin_id, name: "Ledger", ui: { views: [] }, actions } as never);
    return clientPluginDirectory(sanitizePluginDirectory([{ plugin_id, ...words }])).find(item => item.id === plugin_id)!.sentence_intake;
  };
  assert.equal(placeOf(entry({ intake_id: "blank", accepts: [] }), entry({ intake_id: "line" }), entry({ intake_id: "second" })), "line", "the first that takes text, by its own id");
  assert.equal(placeOf(entry({ intake_id: "line", places: ["side", "main"] })), "line");
  assert.equal(placeOf(entry({ intake_id: "line", multiple: true })), "line", "one that can also take several still takes one line");
  for (const refused of [entry({ intake_id: "line" }, false), entry({ intake_id: "line", effect: "proposes" }), entry({ intake_id: "line", accepts: [{ kind: "notification" }] }),
    entry({ intake_id: "line", prepare: undefined }), entry({ intake_id: "line", places: ["side", "assistant"] })]) {
    assert.equal(placeOf(refused), undefined);
    assert.equal(placeOf(refused, entry({ intake_id: "second" })), "second", "one that cannot is passed over");
  }
  const built = PAGE_REGISTRATIONS.filter(({ manifest }) => projectDirectoryWords(manifest).sentence_intake).map(({ manifest }) => manifest.name).sort();
  assert.ok(built.length >= 3, `the plugins that ship offer places: ${built}`);
});

test("a sentence written in a space is kept as it was written, with nothing quoted as its source", async () => {
  const lines = ["周四前给王总回电话", "", "带上预算表"], text = lines.join("\n");
  const input: FragmentOffersInput = { request_id: "r1", fragment: { object: { kind: "project", id: PERSONAL_SPACE_PROJECT_ID }, granularity: "blocks",
    targets: lines.map(line => ({ kind: "block", role: "paragraph", text: line })) } };
  const todoOffers = createTodoActionHandlers({} as never).find(handler => handler.capability_id === todoActions.fragmentOffers.capability_id)!;
  const { offers: [todo] } = await todoOffers.handle({ actor_id: "user", project_id: PERSONAL_SPACE_PROJECT_ID, audience: "user", permissions: [] } as never, input) as { offers: FragmentActionOffer[] };
  assert.deepEqual(todo!.input, { title: lines[0], notes: text, request_id: "r1" }, "no source: the store records it as noted by hand");
  assert.deepEqual(prepareLingguangFragmentOffers(input)[0]!.input, { title: lines[0], body: text, request_id: "r1" }, "the same from whichever space it is sent again");
  const page = preparePagesIntakeOffers(input)[0]!.input as { title: string; body: { content: { content: { text: string }[] }[] } };
  assert.equal(page.title, lines[0]);
  assert.deepEqual(page.body.content.map(block => block.content.map(part => part.text).join("")), lines);
});
