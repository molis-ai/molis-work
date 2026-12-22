import assert from "node:assert/strict";
import test from "node:test";
import { createSelection } from "../apps/workbench/src/browser/onboarding/selection.js";
import { createSessions } from "../apps/workbench/src/browser/onboarding/selection.js";
import { Page, Selection } from "../apps/workbench/src/browser/onboarding/state.js";

test("the onboarding permit button sends only the person's choice and rereads the project scope", async () => {
  const requests: Array<{ path: string; body?: unknown }> = [];
  const selection = new Selection();
  selection.journey = { id: "round", phase: "selecting", project_id: "here", existing: true,
    sources: [{ kind: "sessions", selected: false }], model: null, error: null, summary: null };
  const page = new Page();
  const sessions = createSessions(selection, page, createSelection(selection, false), {
    async api<T>(path: string, body?: unknown) {
      requests.push({ path, body });
      return { project_ai_reads: [{ current: true, revision: 9, allowed: false }] } as T;
    },
    render() {},
    async save() { assert.fail("sessions cannot be selected while the permit is still off"); },
  });
  await sessions.refreshSessions();
  assert.equal(await sessions.sessionsAct({ dataset: { action: "sessions-permit" } }), true);
  assert.equal(page.error, "");
  assert.equal(selection.source("sessions")?.selected, false);
  const scope = "/projects/here/api/sessions/scope?counts=1";
  assert.deepEqual(requests, [
    { path: scope, body: undefined }, { path: "/projects/here/api/sessions/project-ai-read", body: { allowed: true } }, { path: scope, body: undefined },
  ]);
});
