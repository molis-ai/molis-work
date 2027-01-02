import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { pagesActions, PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { publishingProject } from "./fixtures/published-object.js";
import { publishingActions } from "@molis-ai/molis-work-contracts/services/placement";
import { acceptanceActions } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { goalsManifest, goalsActions, goalsArtifactInputActions, goalsDeliverableActions } from "@molis-ai/molis-work-plugin-goals";
import { GOALS_ACTION_PERMISSIONS } from "./fixtures/goals-permissions.js";
import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { fixedVersionRows, openSqliteConnection } from "@molis-ai/molis-work-storage";
import { goalApplicationOf } from "./fixtures/goal-application.js";
import { openTestHome } from "./fixtures/test-home.js";
import { partitionLibraryFile } from "./fixtures/plugin-home-stores.js";

for (const role of [goalsDeliverableActions, goalsArtifactInputActions]) for (const phase of ["before_dispatch", "after_pin"] as const)
  for (const interruption of ["revoke_parent", "cancel", "disable_parent", "archive_goal"] as const) {
    if (interruption === "archive_goal" && phase === "before_dispatch") continue;
    test(`W2-18-GOAL-PIN-01 W2-18-GOAL-PIN-02 ${role.pin.capability_id} ${phase} ${interruption}: real Host/Pages preserve parent control and committed owner facts`, { timeout: 20_000 }, async t => {
      let disabled = false, parentAllowed = true, holding = false, release = () => {}, reached = () => {};
      const gate = new Promise<void>(resolve => { release = resolve; }), barrier = new Promise<void>(resolve => { reached = resolve; });
      const h = await openTestHome(t, { host: { actionAvailability: (_caller, action) =>
        disabled && action.capability_id === role.pin.capability_id ? { available: false, code: "actions.plugin_disabled", reason: "Parent disabled" } : { available: true } } });
      const { host, home } = h, project = await h.createProject("Goal and Pages pin", ["goals", "pages"].map(builtinPluginUuid));
      const ref = project.reference, projectId = project.project_id;
      const user: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: projectId,
        permissions: [...GOALS_ACTION_PERMISSIONS, ...PAGES_ACTION_PERMISSIONS] };
      const client = host.actionClient(ref), abort = new AbortController();
      const actions = bindActionClient(client, () => user);
      try {
        const { artifacts } = await host.withProject(ref, runtime => runtime);
        await actions.invoke(goalsActions.create, { goal_id: "G1", title: "Delivery", outcome: "Pinned result", requirements: [{ requirement_id: "delivered", statement: "Ready" }], idempotency_key: "goal" });
        if (interruption === "archive_goal") {
          await actions.invoke(goalsActions.configure, { goal_id: "G1", idempotency_key: "delivery-type",
            types: [{ type_id: "delivery", version: 1, name: "Delivery", purpose: "Actual result", fields: [{ field_id: "body", name: "Body", purpose: "Evidence", format: "text", required: true }] }],
            requirement_bindings: [{ type_id: "delivery", requirement_id: "delivered" }] });
          await actions.invoke(goalsActions.report, { goal_id: "G1", idempotency_key: "delivery-report", events: [{ type_id: "delivery", type_version: 1,
            title: "Ready", fields: { body: "Pinned result" } }] });
          // A report alone is the reporter's own word (PWA-144): the person accepts the requirement on the platform before completing.
          await host.withProject(ref, runtime => goalApplicationOf(runtime).decide(projectId, "G1", ["delivered"]));
          const state = await actions.invoke(goalsActions.state, { goal_id: "G1" });
          const closed = await actions.invoke(goalsActions.close, { goal_id: "G1", kind: "complete", result: "Ready", reason: "Done",
            expected_config_version: state.config.version, expected_agreement_version: state.agreement.version, idempotency_key: "complete" });
          assert.equal(closed.work_status, "completed");
        }
        const created = await actions.invoke(pagesActions.create, { title: "Pinned", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Keep this snapshot" }] }] } });
        const subject = { kind: "pages_document", id: created.document.id };
        const pinnedRows = () => artifacts.query.listArtifacts(projectId, { producer_plugin_id: PAGES_PLUGIN_ID }).filter(row => row.origin.kind === "pinned" && row.origin.subject.kind === subject.kind && row.origin.subject.id === subject.id);
        // The parent must check again once Pages commits its own atomic pin.
        const pagesReturned = () => {
          const pages = openSqliteConnection(partitionLibraryFile(home, projectId, PAGES_PLUGIN_ID), { readonly: true });
          try {
            const row = fixedVersionRows(pages).get(pinnedRows()[0]!.version_uuid);
            return row?.object_kind === subject.kind && row.object_id === subject.id && row.ordinal === 1
              && row.source_revision === String(created.document.version);
          }
          finally { pages.close(); }
        };
        const assertGrant = (target?: ActionReference) => {
          if (target?.capability_id === role.pin.capability_id && !parentAllowed) throw new ActionError("actions.forbidden", "Only the parent's exact grant was revoked", { text_key: "" });
        };
        // This trusted caller's live grant keeps Pages allowed. The barrier is in the real dispatch validation, never in a fake owner.
        const caller: ActionCallContext = { ...user, actor_id: "mcp:pin-fixture", principal: { kind: "mcp_client", client_id: "mcp:pin-fixture" }, runtime_session_id: "pin-session", audience: "mcp", signal: abort.signal,
          assert_authority_current: assertGrant,
          validate_authority: async target => {
            const committed = pinnedRows().length === 1;
            if (!holding && (phase === "before_dispatch" ? target.capability_id === pagesActions.artifactPin.capability_id
              : target.capability_id === role.pin.capability_id && committed && pagesReturned())) {
              holding = true; reached(); await gate;
            }
            assertGrant(target);
          } };
        const pending = client.invoke(caller, role.pin, { goal_id: "G1", subject });
        const settled = pending.then(() => "completed", () => "refused");
        assert.equal(await Promise.race([barrier.then(() => "barrier"), settled]), "barrier", "the parent must check again after the owner's async return");
        const fixedAtBarrier = pinnedRows();
        assert.equal(fixedAtBarrier.length, phase === "after_pin" ? 1 : 0);
        if (interruption === "revoke_parent") parentAllowed = false;
        if (interruption === "cancel") abort.abort(new ActionError("actions.cancelled", "Cancelled", { text_key: "" }));
        if (interruption === "disable_parent") disabled = true;
        if (interruption === "archive_goal") await actions.invoke(goalsActions.archive, { goal_id: "G1", archived: true, reason: "Archive completed Goal", idempotency_key: "archive" });
        release();
        const code = { revoke_parent: "actions.forbidden", cancel: "actions.cancelled", disable_parent: "actions.plugin_disabled", archive_goal: "goals.not_found" }[interruption];
        await assert.rejects(pending, { code });
        if (interruption === "archive_goal") {
          const edges = await host.withProject(ref, runtime => createContextLedger(runtime.store.db, { authorize: () => true }).query.list({ actor_id: user.actor_id, scope: { kind: "personal", id: projectId } }));
          assert.deepEqual(edges.filter(edge => edge.source.module === "plugins" && edge.source.plugin_id === builtinPluginUuid("goals") && edge.source.id === "G1"), []);
          await assert.rejects(client.invoke(user, role.list, { goal_id: "G1" }), { code: "goals.not_found" });
        } else {
          const listed = await client.invoke(user, role.list, { goal_id: "G1" }) as { items: unknown[]; next_cursor: string | null };
          assert.deepEqual(listed, { items: [], next_cursor: null });
        }
        const versions = pinnedRows();
        assert.deepEqual(versions.map(row => row.version), phase === "after_pin" ? [1] : []);
        if (phase === "after_pin" && interruption !== "archive_goal") {
          parentAllowed = true; disabled = false;
          const input = { goal_id: "G1", reference: { version_uuid: versions[0]!.version_uuid } };
          await client.invoke(user, role.add, input);
          assert.equal((await client.invoke(user, role.add, input) as { replayed: boolean }).replayed, true);
          assert.deepEqual(pinnedRows().map(row => row.version), [1], "recovering the committed owner version does not pin it again");
        }
      } finally { release(); }
    });
  }

test("publishing a goal resolves its parent in the project and saves a draft with its own requirements", async t => {
  const { personal, project, publish, me } = await publishingProject(t, goalsManifest);
  const parent = (await personal.invoke(goalsActions.create, { title: "Launch", idempotency_key: "parent" })).goal.goal_id;
  const { goal } = await personal.invoke(goalsActions.create, { title: "Survey", outcome: "Report", parent_goal_id: parent,
    requirements: [{ requirement_id: "personal-check", statement: "Two reviewers", human_decision_required: true }], idempotency_key: "child" });
  const original = await personal.invoke(goalsActions.state, { goal_id: goal.goal_id });
  await personal.invoke(acceptanceActions.deliver, { subject: original.acceptance_subject, version: "private-review" });
  const { here, save, file } = await publish("goal", goal.goal_id);
  assert.ok(file.data.includes("Two reviewers"));
  const opened = await me.invoke(publishingActions.open, here);
  assert.deepEqual(opened.related, [null]);
  assert.ok(!JSON.stringify(opened).includes(parent));
  const peer = await publish("goal", parent);
  assert.equal((await me.invoke(publishingActions.open, here)).related?.[0]?.reference_id, peer.here.reference_id);
  const goal_id = await save();
  const state = await project.invoke(goalsActions.state, { goal_id });
  const { views: [view] } = await project.invoke(acceptanceActions.read, { subjects: [state.acceptance_subject] });
  assert.deepEqual(view!.requirements.map(item => [item.statement, item.requires_person, item.decision]), [["Two reviewers", true, null]]);
  assert.notEqual(view!.requirements[0]!.id, "personal-check");
  assert.ok(!JSON.stringify(view).includes("private-review"));
  assert.ok((await project.invoke(goalsActions.note, { goal_id, body: "Own review", idempotency_key: "note" })).event_id);
});
