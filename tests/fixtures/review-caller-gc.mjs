import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import {
  homePrompts, LocalProjectDatabase, PluginHostExecutor, composeAgentHost, hostDependencyCheck, molisWorkHostProjectReference,
  observeReviewSettlements,
} from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import "./own-home.ts";
import { runsOutsideSupervisors } from "./outside-supervisors.ts";

/** Same as `ISOLATED_OWNERS` in isolated-host.ts: a direct Runtime fixture whose Host owns no plugin. */
const ISOLATED_OWNERS = Object.freeze({ ids: new Set(), preinstalled: Object.freeze({ has: () => false, matches: () => false }), ruleKeyOwners: () => new Map(), textPrefixOwners: () => new Map() });

// BL-359 / S-50: a real Host-issued caller, reached through a plugin SDK, not an object forged to resemble one. Since batch 109-2 the plugin
// asks for its own declared kind through `services.reviews` from inside one of its commands (the Host's worktree action is gone).
const root = await realpath(await mkdtemp(join(tmpdir(), "review-caller-gc-"))), repo = join(root, "repo");
await mkdir(repo); await writeFile(join(repo, "README.md"), "fixture\n");
const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args]);
git("init", "-q"); git("add", "README.md"); git("commit", "-q", "-m", "fixture");
const workspace = { workspace_id: "main", canonical_path: repo, display_name: "Fixture", realpath_verified: true };
const host = new MolisWorkLocalHost({ completeText: null });
const reference = molisWorkHostProjectReference({ databasePath: join(root, "project.sqlite"), projectId: "project" });
const composition = composeAgentHost({ prompts: homePrompts(root), localHost: host, homeDirectory: root, workspaceFor: () => workspace, workspacesFor: async () => [workspace],
  prologue: { storageRoot: join(root, "runtime"), resolveCredential: () => "fixture-only",
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: "http://127.0.0.1:1/v1/messages", model: "fixture", credential_ref: "fixture" }) } });
const store = new LocalProjectDatabase(join(root, "plugins.sqlite"));
const registry = host.actionRegistry(reference), client = host.actionClient(reference);
let callerRef, actions;
const peek = { capability_id: "review.caller.peek", operation: "query", action: { title: "Caller", description: "Observe the issued caller", kind: "query", effect: "read", scope: "project",
  audiences: ["plugin"], permissions: [], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "null" } } };
registry.registerProvider({ provider: { provider_id: "platform", title: "Host", kind: "system" }, definitions: [peek],
  handlers: [{ ...peek, handle(context) { callerRef = new WeakRef(context.host_plugin); return null; } }] });
const runtime = new PluginRuntime(undefined, new PluginHostExecutor({ actions: { registry, client: { ...client, ...host.syncActionClient(reference) }, project_id: "project" },
  project_id: "project", actor_id: LOCAL_PERSON_ACTOR_ID, ui: new UiHost(), dependencyCheck: hostDependencyCheck(host.client(reference)),
  artifacts: new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: id => store.eventCursor(id) }),
  processItems: new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: id => store.eventCursor(id) }),
  privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }), reviewPorts: () => composition.pluginReviews,
}), { owners: ISOLATED_OWNERS, actions: { registry, project_id: "project" } });
// The runtime starts beside the Host, not in its supervisors: the permission service counts its plugin enabled in the project (C-09) only
// once it is registered there, as the developer entry does, and then asks every other rule as in production.
const releaseBeside = runsOutsideSupervisors(host, "project", runtime);
const kind = "caller-write", permission = `review:${kind}`, askPermission = "review-caller:ask", queue = composition.agentHost.reviews;
const ask = { capability_id: "review-caller.ask", operation: "command", action: { title: "Ask", description: "Ask a person to review one write", kind: "operation", effect: "local_write", scope: "project",
  audiences: ["user"], permissions: [askPermission], subject_kinds: [], input_schema: { type: "object" } } };
let services;
const { install } = runtime.install({ deployment: "local", grants: [permission, askPermission], definition: {
  manifest: { plugin_uuid: "20f66572-7fe5-4c33-a494-978bb1746dca", name: "Review caller",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.js" }],
    permissions: [{ permission: askPermission, reason: "Ask" }, { permission, reason: "Write one file a person reviews first" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [ask],
    reviews: { kinds: [{ kind, document: "operation", title_text: { key: "20f66572-7fe5-4c33-a494-978bb1746dca.review.title" }, writes_workspace: true }] } },
  async start(context) {
    actions = context.services.actions; services = context.services;
    // The approved write starts and its receipt is lost: the platform keeps the outcome unknown instead of retrying it.
    const handle = () => services.reviews.prepare({ kind, operation_id: "gc-operation", workspace_id: "main", proposal_fingerprint: "gc-operation-1",
      document: { shape: "operation", action_text: { owner: context.plugin_id, key: `${context.plugin_id}.review.action` }, fields: [] } },
    { check: () => {}, execute: async () => { await writeFile(join(repo, "partial.txt"), "started"); throw Object.assign(new Error("lost receipt"), { code: "EFFECT_RECONCILE_REQUIRED" }); } });
    return { actions: [{ ...ask, handle }], stop() { actions = undefined; services = undefined; } };
  },
} });
const events = [];
const unsubscribe = observeReviewSettlements(queue, "project", event => events.push(event));
try {
  await runtime.start(install.install_id);
  await actions.invoke(peek, {});
  const request = await host.actionClient(reference).invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [askPermission] }, ask, {});
  const presented = queue.get(request.review_id);
  await queue.respond({ review_id: request.review_id, version: presented.reference.version, decision: "approve", actor_id: "person" });
  assert.ok(queue.receipt(request.review_id).effect_uncertain, "a partial effect retains its original settlement provenance");
  assert.equal(events.at(-1).recipient.install_id, install.install_id);
  await runtime.stop(install.install_id, { preserve_enabled: true });
  actions = undefined; services = undefined;
  let collected = false;
  for (let attempt = 0; attempt < 30; attempt++) {
    await nextTurn(); globalThis.gc();
    if (callerRef.deref() === undefined) { collected = true; break; }
  }
  assert.ok(collected, "an unknown effect keeps notification provenance without retaining the stopped caller");
  await runtime.start(install.install_id);
  queue.settle(request.review_id, { ok: false, error: { code: "actions.execution_failed", text_key: "workbench.agent-review.error.effect-failed" } });
  assert.equal(events.at(-1).recipient, null, "the restarted installation does not inherit its old activation's notification");
  assert.equal(events.at(-1).payload.workspace_id, "main", "workspace invalidation still has its actual operation target");
  await composition.dispose();
  assert.throws(() => queue.request({ reference: { owner: { kind: "agent-review", project_id: "project", plugin_id: "test", install_id: "install" }, id: "after-host-close", version: "proposal-1" }, review_id: "after-host-close", project_id: "project", plugin_id: "test", run: { session_id: "s", run_id: "r" },
    kind: "text-edit", document: { kind: "text-edit", target_path: "note", exists: false, before_text: null, after_text: "new" },
    requested_at: new Date().toISOString(), expires_at: null }), { code: "agent.capability_unavailable" }, "final Host disposal closes its shared review queue");
} finally {
  unsubscribe(); releaseBeside(); await runtime.stop(install.install_id); await composition.dispose(); queue.close(); await host.close(); store.close(); await rm(root, { recursive: true, force: true });
}
