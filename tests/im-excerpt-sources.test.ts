import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, defineSubjectContextAction, subjectContext, type ActionSubject, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { pluginRaised } from "@molis-ai/molis-work-plugin-runtime";
import { projectSurfaceSources } from "../apps/local-host/src/surface-sources.js";

// S-im-discussion-objects: where quoted words came from. Each object answers for itself, by the one reader its kind has.
const view = (kind: string, id = `${kind}.read`, cost: "none" | "metered" = "none", owner: "plugin" | "platform" = "plugin"): ActionView => {
  const defined = defineSubjectContextAction(id, kind, kind, [`${kind}:read`]);
  return { ...defined, action: { ...defined.action, execution: { cost } }, provider: { provider_id: id, kind: owner, title: kind }, availability: { available: true } } as unknown as ActionView;
};
/** A project whose person holds `views`, while `registered` is all there is; `answers` stand for what each object's owner says. */
function sourcesOf(views: readonly ActionView[], answers: Readonly<Record<string, () => unknown>>, registered = views) {
  const asked: string[] = [], refused = new Set<string>(), over = new AbortController();
  const context = {
    caller: { actor_id: "me", project_id: "p", audience: "user", permissions: [], assert_authority_current(reference?: { capability_id: string }) { if (reference && refused.has(reference.capability_id)) throw new ActionError("actions.forbidden", "no", { text_key: "common.error.forbidden" }); } },
    client: { discover: () => views, async invoke(_caller: unknown, _reference: unknown, { subject_id }: { subject_id: string }) { asked.push(subject_id); return answers[subject_id]!(); } },
    catalog: { assertCurrent() {} }, transport: {}, metadata: registered,
  };
  const project = async (_reference: unknown, signal: AbortSignal, _source: unknown, use: (given: typeof context) => unknown) => { signal.addEventListener("abort", () => undefined); return use(context); };
  const read = projectSurfaceSources(project as unknown as Parameters<typeof projectSurfaceSources>[0]);
  return { asked, refused, over, read: (...subjects: ActionSubject[]) => read({} as LocalHostProjectReference, subjects, over.signal, () => undefined) };
}
const goal = { kind: "goal", id: "g1" }, note = { kind: "note", id: "n1" };
const says = (subject: ActionSubject, title: string) => () => subjectContext({ subject, revision: "1", title, content: "" });
const failing = (code: string) => () => { throw new ActionError(code, "no", { text_key: "common.error.internal" }); };

test("S-im-discussion-objects a source that is slow, or fails without a word about it, is said to be unread and keeps no other back", async () => {
  const reading = Promise.withResolvers<void>();
  const f = sourcesOf([view("goal"), view("note")], { g1: says(goal, " Launch "), n1: () => { reading.resolve(); return new Promise(() => undefined); }, n2: failing("actions.timeout"), n3: failing("actions.unavailable") });
  const answer = f.read(goal, note, { kind: "note", id: "n2" }, { kind: "note", id: "n3" }, goal);
  await reading.promise;
  await new Promise(resolve => setImmediate(resolve));
  // The time for it is up: what was read by then is told.
  f.over.abort();
  assert.deepEqual((await answer)!.sources, [{ state: "read", subject: goal, title: "Launch" }, { state: "unread" }, { state: "unread" }, { state: "unread" }, { state: "read", subject: goal, title: "Launch" }]);
  assert.equal(f.asked.filter(id => id === "g1").length, 1, "each is read once");
});

test("S-im-discussion-objects only a kind that nobody reads has nowhere to look; one that may not be read, by whatever way, is gone", async () => {
  const off = view("note"), f = sourcesOf([view("goal"), view("memo"), view("memo", "memo.other"), view("clip", "clip.read", "metered")], { g1: failing("actions.not_found"), g2: failing("actions.forbidden"), g3: says(note, "somebody else's") }, [view("goal"), view("memo"), view("clip"), off]);
  assert.deepEqual((await f.read({ kind: "goal", id: "g1" }, { kind: "goal", id: "g2" }, { kind: "goal", id: "g3" }, note, { kind: "memo", id: "m1" }, { kind: "clip", id: "c1" }, { kind: "diff_line", id: "d1" }))!.sources.map(({ state }) => state),
    ["gone", "gone", "gone", "gone", "gone", "gone", "none"]);
  assert.deepEqual(f.asked, ["g1", "g2", "g3"], "two readers of a kind, or one that costs, are not asked");
});

test("S-im-discussion-objects an owner that hands this one to nobody now has answered; that its plugin stopped says nothing about it", async () => {
  const no = (code: string) => new ActionError(code, "no", { kind: "unavailable", text_key: "common.error.unavailable" });
  const f = sourcesOf([view("session"), view("outside", "outside.read", "none", "platform")], { away: () => { throw pluginRaised(no("coding.subject_archived")); }, stopped: () => { throw no("extension_host.plugin_stopped"); },
    kept: () => { throw no("sessions.source_gone"); }, starting: () => { throw no("actions.unavailable"); } });
  assert.deepEqual((await f.read({ kind: "session", id: "away" }, { kind: "session", id: "stopped" }, { kind: "outside", id: "kept" }, { kind: "outside", id: "starting" }))!.sources.map(({ state }) => state), ["gone", "unread", "gone", "unread"]);
});

test("S-im-discussion-objects a reader switched off after it answered takes its answer back", async () => {
  const f = sourcesOf([view("goal"), view("note")], { g1: () => { f.refused.add("note.read"); return says(goal, "Launch")(); }, n1: says(note, "Venue") });
  const answer = (await f.read(note, goal))!;
  assert.deepEqual(answer.sources, [{ state: "gone" }, { state: "read", subject: goal, title: "Launch" }]);
  answer.current();
  f.refused.add("goal.read");
  assert.throws(() => answer.current(), { code: "actions.forbidden" });
});
