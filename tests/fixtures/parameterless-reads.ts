import assert from "node:assert/strict";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { ActionError, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { BUILTIN_PLUGIN_IDS, type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { BUILTIN_PLUGIN_REGISTRY, molisWorkHostProjectReference, recordProjectEnabledConsentAtHome, type LocalWebCatalogRunner } from "@molis-ai/molis-work-app-local-host/testing";
import { ProjectsModule } from "@molis-ai/molis-work-module-projects";
import { LocalSqliteStorage } from "@molis-ai/molis-work-storage";

/**
 * Reads echo what is stored. One historical record that an output contract no longer admits makes the whole read fail (a project page that does
 * not open), so every parameterless read in the directory runs over real data: these fixtures, and the golden Homes (specs/archive/upgrade-continuity/
 * golden-replay-design.md §4 step 4). An unexpected error is a broken read, not an acceptable business result.
 *
 * Node runs this file directly from scripts/, so it keeps to syntax that type stripping can erase.
 */
export const needsNothing = (view: ActionView) => view.operation === "query"
  && view.action.input_schema?.type === "object" && !((view.action.input_schema.required as unknown[] | undefined)?.length)
  && !view.action.input_schema.oneOf && !view.action.input_schema.anyOf;

// These fixtures deliberately contain neither model settings nor a managed workspace.
// Match the exact capability AND code; unknown exceptions still fail the gate.
export const unavailableInFixture: Record<string, string> = {
  // Git's repository read: the Host's projects.workspace.git.inspect, registered only with folder wiring, is the Git plugin's since 109-2.
  "git.inspect": "actions.dependency_missing",
  "git.operations": "actions.dependency_missing",
  "git.results": "actions.dependency_missing",
  "git.state": "actions.dependency_missing",
  "git.summary": "actions.dependency_missing",
  // Schedule's page asks the platform for what everybody else runs, as the person (`automatic.read`); this caller holds Schedule's permissions alone.
  "schedule.others.read": "actions.dependency_missing",
  // The platform materials service reads the project's folders through the workspace file read, which these fixtures do not run.
  "materials.position": "actions.dependency_missing",
  // Memory V0: both answer for the memory session the caller's own entry is bound to, which comes from the call context and never from input
  // (trusted identity, AGENTS.md); a person's read from no session must name a scope, and a session clear has nothing to clear.
  "memory.operations.list": "memory.invalid",
  // The other projects' matters are read in the personal space alone (S-mainline-own-line); these are ordinary projects.
  "mainline.elsewhere.read": "actions.forbidden",
  "mainline.elsewhere.joined": "actions.forbidden",
};

// WUA-16 / WUA-26: local and restored fixtures lack central account configuration.
// Each read must be refused. The authenticated reads are covered against Auth in account-management.test.mjs.
const accountReadsRequiringConfiguration = new Set([
  "account.login-methods.read",
  "account.tenant-creation-policy.read",
  "account.tenants.list",
  "account.invitations.list",
  "account.ownership.list",
  "account.platform-tenants.list",
  "account.platform-audit.list",
]);

/** These reads are advertised to the person, but execute only inside their authenticated page. */
const protectedReads: Readonly<Record<string, (projectId: string) => { path: string; method: "GET" }>> = {
  "agent.authorizations.list": projectId => ({ path: `/api/settings/authorizations?project=${encodeURIComponent(projectId)}`, method: "GET" }),
  "project.approvals.rules.read": projectId => ({ path: `/api/settings/authorizations/project-rules?project=${encodeURIComponent(projectId)}`, method: "GET" }),
  "settings.command_tier.read": projectId => ({ path: `/api/settings/authorizations/command-tier?project=${encodeURIComponent(projectId)}`, method: "GET" }),
  "agent_checks.read": projectId => ({ path: `/projects/${encodeURIComponent(projectId)}/api/agent/checks`, method: "GET" }),
  "agent_network.read": projectId => ({ path: `/projects/${encodeURIComponent(projectId)}/api/agent/network`, method: "GET" }),
  "automation.recommendations.scan": projectId => ({ path: `/projects/${encodeURIComponent(projectId)}/api/automation/recommendations`, method: "GET" }),
  "automation.recommendations.offers.get": projectId => ({ path: `/projects/${encodeURIComponent(projectId)}/api/automation/recommendations/offers`, method: "GET" }),
  "browser.settings.read": () => ({ path: "/api/browser/search-engine", method: "GET" }),
  "computer.settings.read": () => ({ path: "/api/computer/settings", method: "GET" }),
  "voice.settings.read": () => ({ path: "/api/voice/settings", method: "GET" }),
  "navigation.pins.read": () => ({ path: "/api/settings/navigation-pins", method: "GET" }),
  "projects.list": () => ({ path: "/api/settings/projects", method: "GET" }),
};

/** Put a project dump into a Home under its own id, through the catalog table's owner; neither data nor identity is rewritten. */
export async function registerProjectCopy(host: MolisWorkLocalHost, home: string, withCatalog: LocalWebCatalogRunner, databasePath: string, projectId: string, displayName: string): Promise<string> {
  const copy = await host.configurePersonalPlanning(home, withCatalog)({ homeDirectory: home }, catalog => {
    let target: string;
    const storage = new LocalSqliteStorage(catalog.databasePath);
    try {
      const projects = new ProjectsModule({ db: storage.db, projects_directory: catalog.projectsDirectory, outputs_directory: join(dirname(catalog.projectsDirectory), "outputs"), plugins: BUILTIN_PLUGIN_REGISTRY });
      const record = projects.lifecycle.prepareRecord({ project_id: projectId, display_name: displayName });
      target = record.database_path;
      mkdirSync(dirname(target), { recursive: true }); copyFileSync(databasePath, target);
      projects.lifecycle.register(record, "project.created", "fixture-restore");
      for (const plugin_id of BUILTIN_PLUGIN_IDS) projects.commands.addProjectPlugin({ project_id: projectId, plugin_id, actor_id: "fixture-restore" });
    } finally { storage.close(); }
    assert.equal(catalog.getProject(projectId).database_path, target);
    return target;
  });
  await recordProjectEnabledConsentAtHome(home, projectId, [...BUILTIN_PLUGIN_IDS]);
  return copy;
}

export interface ParameterlessReadOptions {
  /** Account golden Homes do not sign in. Their reads still assert the direct refusal. */
  readonly readProtectedPage?: (path: string, method: "GET") => Promise<void>;
  /** The capability/version → code table of what this data deliberately has no dependency for. */
  readonly unavailable?: Record<string, string>;
  /** Home-scoped reads answer the same in every project, so a caller going over several projects asks for them once. */
  readonly homeScope?: boolean;
}

export interface BrokenRead { readonly action: string; readonly code: string; readonly message: string }

/** Every parameterless read of one project, as the person. The caller decides what a broken read means; a golden replay prints its code and never its message. */
export async function readEveryParameterlessAction(host: MolisWorkLocalHost, databasePath: string, projectId: string, options: ParameterlessReadOptions) {
  const ref = molisWorkHostProjectReference({ databasePath, projectId }), unavailable = options.unavailable ?? unavailableInFixture;
  const broken: BrokenRead[] = [], read = new Set<string>();
  const base = { actor_id: "web-user", project_id: projectId, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [] };
  for (const view of (await host.inspectActions(base, ref)).filter(needsNothing)) {
    if (view.action.scope === "home" && options.homeScope === false) continue;
    const action = `${view.capability_id}`;
    const caller = { ...base, permissions: view.action.permissions };
    const client = view.action.scope === "home" ? host.homeActionClient() : host.actionClient(ref);
    const scope = view.action.scope === "home" ? { ...caller, project_id: null } : caller;
    // A plugin the project does not enable is listed there as off (BL-088, batch 107): nothing of it is read, and that is no broken read.
    const listed = await client.discoverOne(scope, { ...view, provider_id: view.provider.provider_id });
    if (listed && !listed.availability.available && listed.availability.code === "actions.plugin_disabled") continue;
    try {
      if (accountReadsRequiringConfiguration.has(action)) {
        await assert.rejects(client.invoke({ ...caller, project_id: null }, view, {}), { code: "account.invalid_configuration" });
        continue;
      }
      // These Homes have no connected services. A read must ask for its own account before contacting the provider.
      if (view.action.account) {
        const { service_id } = view.action.account;
        await assert.rejects(client.invoke(scope, view, {}), (error: unknown) =>
          error instanceof ActionError && error.code === "service.account_required" && error.details?.service_id === service_id);
        continue;
      }
      if (Object.hasOwn(protectedReads, action)) {
        const page = protectedReads[action]!(projectId);
        await assert.rejects(client.invoke(scope, view, {}), { code: "actions.forbidden" });
        if (!options.readProtectedPage) continue;
        await options.readProtectedPage(page.path, page.method);
      } else {
        await client.invoke(scope, view, {});
      }
      read.add(view.capability_id);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code && unavailable[action] === code) continue;
      broken.push({ action, code: code ?? "unexpected_error", message: (error as Error).message });
    }
  }
  return { broken, read };
}
