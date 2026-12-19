import { artifactReferenceOf } from "./materials.js";
import { CODING_PLAN_SCHEMA_VERSION, CODING_PLAN_TYPE } from "./artifacts.js";
import { savedCharacter, savedCharacterSkills } from "./characters.js";
import { workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { workspaceFileIndex, workspaceFileReader, workspacePick } from "./mentions.js";
import { withRound } from "./rounds.js";
import { parseCodingPlan } from "./plan-content.js";
import { confirmedPlan, planFromRun, planMaterial, planLine, portableCodingPlan } from "./plans.js";
import { type CodingActivation, runCoalescedRead, selected } from "./route-activation.js";
import { bodyOf, savedActions } from "./route-selections.js";
import { codingActions, codingActionControl } from "./route-entry.js";
import { filled, text } from "./run-inputs.js";
import { libraryRuntime, limitsCharacters, runtimeDirectory } from "./runtime-choice.js";
import { projectFolders } from "./project-folders.js";
import type { PluginRouteBinding } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities as agent, type AgentRunView, type AgentMcpServerInput } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isDeepStrictEqual } from "node:util";
import { codingErrors, codingRefusalText, codingText } from "./words.js";

/** Coding routes for what the next round takes: materials, action tools, MCP, plans, Characters, and the files, folders and definitions named with @. */

type RouteMaker = (a: CodingActivation) => PluginRouteBinding | PluginRouteBinding[];

const ROUTES: RouteMaker[] = [
  (a) => {
    const { context, route } = a;
    return route("coding.actions", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution), runtimes = await codingActions(context, beforeWrite).invoke(agent.listRuntimes, []);
      const tools = runtimes.some(runtime => runtime.runtime_id === record.runtime_id && runtime.supports_action_tools)
        ? await codingActions(context, beforeWrite).invoke(agent.listActions, [record.runtime_id]) : [];
      const saved = savedCharacter(context, record.session_id), characterRef = saved && saved !== "unreadable" ? saved.ref : null;
      // The tools the session's Character allows: none when it sets no limit; Characters' own refusal (the version is off, gone) is shown beside each action.
      let characterTools: Awaited<ReturnType<typeof execution.characters.actionTools>>;
      let character_error: string | undefined;
      const say = codingText;
      try {
        if (saved === "unreadable") throw codingErrors.invalid("Saved character is unreadable", { key: "coding.server.character-gone" });
        if (characterRef) characterTools = await execution.characters.actionTools(characterRef, codingActionControl(beforeWrite));
      }
      catch (error) { beforeWrite.assert_current(); character_error = codingRefusalText(error, "coding.server.character-gone"); }
      return { actions: tools.map(view => ({ ...view, availability: character_error
        ? { available: false, code: "agent.character_unavailable", reason: character_error }
        : characterTools && !characterTools.some(ref => ref.capability_id === view.capability_id && ref.provider_id === view.provider.provider_id)
          ? { available: false, code: "agent.character_scope", reason: say("coding.server.character-scope") } : view.availability })), selected: savedActions(context, record.session_id) };
    });
  },
  (a) => {
    const { context, route } = a;
    return route("coding.save-mcp", async (request, api, _execution, beforeWrite) => {
      const body = bodyOf(request);
      // The project's Runtime holds its MCP servers; one whose matrix offers none refuses before anything is read or kept (PG-054).
      const runtime = libraryRuntime(await runtimeDirectory(codingActions(context, beforeWrite), api!), "mcp");
      const input = { id: body.id, expected_version: body.expected_version, label: body.label, enabled: body.enabled, timeout_ms: body.timeout_ms,
        transport: body.transport, executable: body.executable, argv: body.argv, endpoint: body.endpoint, auth: body.auth } as AgentMcpServerInput;
      if (input.transport === "stdio") {
        const workspaces = await projectFolders(api!);
        const workspace = workspaces.find(item=>item.workspace_id === body.workspace_id);
        if (!workspace?.realpath_verified) throw codingErrors.invalid("MCP needs an authorized project directory", { key: "coding.server.mcp-workspace" });
        input.directory = { canonical_path: workspace.canonical_path, realpath_verified: true };
      }
      return { server: await codingActions(context, beforeWrite).invoke(agent.saveMcp, [runtime.runtime_id, input]) };
    });
  },
  (a) => {
    const { context, route } = a;
    return route("coding.control-mcp", async (request, api, _execution, beforeWrite) => {
      const action = bodyOf(request).action;
      if (!["connect","disconnect","cancel","remove"].includes(String(action))) throw codingErrors.invalid("Invalid MCP operation", { key: "common.error.invalid" });
      const runtime = libraryRuntime(await runtimeDirectory(codingActions(context, beforeWrite), api!), "mcp");
      await codingActions(context, beforeWrite).invoke(agent.controlMcp, [runtime.runtime_id, text(request.params.serverId,"coding.field.mcp-server"), action as "connect" | "disconnect" | "cancel" | "remove"]);
      return { accepted: true };
    });
  },
  (a) => {
    const { context, projectId, route } = a;
    return route("coding.read-plan", async (request, _api, execution) => {
      const record = selected(a, request, execution);
      if (request.query?.version_uuid !== undefined || request.query?.revision !== undefined) {
        const revision = request.query.revision === undefined ? undefined : Number(request.query.revision);
        if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1)) throw codingErrors.invalid("Invalid plan revision", { key: "common.error.invalid" });
        const version = request.query.version_uuid;
        return { plan: confirmedPlan(context, record.session_id, revision, artifactReferenceOf({ version_uuid: version })), fixed: true };
      }
      return { plan: execution.sessions.plan(projectId, record.session_id),plan_revision:execution.sessions.planRevision(projectId,record.session_id) };
    });
  },
  (a) => {
    const { projectId, busy, route } = a;
    return route("coding.save-plan", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution), body = bodyOf(request);
      const notStarting = () => { if (busy.has(record.session_id)) throw codingErrors.invalid("Cannot edit a plan while a round is starting", { key: "coding.server.busy-plan-adjust" }); };
      notStarting();
      const current = execution.sessions.plan(projectId, record.session_id);
      let proposal;
      if (body.run_id !== undefined) {
        if (!record.runtime_session_id) throw codingErrors.invalid("No planning round to read", { key: "coding.server.no-planning-turn" });
        const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
        const snapshot = await codingActions(a.context, beforeWrite).invoke(agent.readSession, [session]);
        const ref = snapshot.runs.find(run => run.run_id === body.run_id);
        if (!ref) throw codingErrors.invalid("Planning round does not belong to this session", { key: "coding.server.planning-turn-elsewhere" });
        // The planning rounds just before this one, back to the round that started planning, give the plan its task.
        const earlier: AgentRunView[] = [];
        for (let at = snapshot.runs.indexOf(ref) - 1; at >= 0; at--) {
          const view = await codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, snapshot.runs[at]!]);
          if (view.frozen.role_id !== "planner") break;
          earlier.unshift(withRound(a.context, view));
        }
        proposal = planFromRun(record.session_id, withRound(a.context, await codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, ref])), earlier);
      } else {
        if (!current) throw codingErrors.invalid("No plan draft from a planning round", { key: "coding.server.plan-from-turn" });
        proposal = { source: current.source, content: parseCodingPlan(body.content) };
      }
      await beforeWrite(); beforeWrite.assert_current();
      notStarting();
      // Checked again inside the write: a round started while the write waited on `beforeWrite` is still refused.
      const plan = await execution.sessions.savePlan(beforeWrite, projectId, record.session_id, undefined, {
        ...proposal, revision: 0, confirmed: null,
      }, notStarting);
      return { plan };
    });
  },
  (a) => {
    const { context, projectId, busy, route } = a;
    return route("coding.confirm-plan", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution), draft = execution.sessions.plan(projectId, record.session_id);
      const notStarting = () => { if (busy.has(record.session_id)) throw codingErrors.invalid("Cannot confirm a plan while a round is starting", { key: "coding.server.busy-plan-confirm" }); };
      notStarting();
      if (!draft || draft.revision !== bodyOf(request).expected_revision) throw codingErrors.invalid("Plan revision changed", { key: "coding.server.plan-changed-view" });
      if (draft.content.blockers) throw codingErrors.invalid("Plan has unresolved blockers", { key: "coding.server.plan-blocked" });
      if (draft.confirmed) return { plan: draft };
      const line = planLine(record.session_id, draft.revision), items = context.services!.processItems!;
      const payload = portableCodingPlan(draft);
      const { version_uuid } = items.head(line) ?? items.record({ artifact_id: line, version: 1, artifact_type_id: CODING_PLAN_TYPE, schema_version: CODING_PLAN_SCHEMA_VERSION,
        content: { kind: "inline", payload: JSON.parse(JSON.stringify(payload)) },
        metadata: { title: draft.content.title, session_id: record.session_id, run_id: draft.source.run_id } }).artifact;
      const fixed = { ...draft, confirmed: { version_uuid } };
      const saved = confirmedPlan(context, record.session_id, draft.revision, fixed.confirmed);
      if (!isDeepStrictEqual(saved, { ...payload, confirmed: fixed.confirmed })) throw codingErrors.invalid("Fixed plan differs from the current draft", { key: "common.error.invalid" });
      planMaterial(saved);
      // Checked inside the write: a round started while the write waited on `beforeWrite` is still refused.
      return { plan: await execution.sessions.confirmPlan(beforeWrite, projectId, record.session_id, fixed, notStarting) };
    });
  },
  (a) => {
    const { context, route } = a;
    return route("coding.characters", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution);
      // Whether the session's Runtime has verified a Character's tool limits is the Runtime's own declaration; the page offers Characters only then.
      const limited = limitsCharacters(await codingActions(context, beforeWrite).invoke(agent.listRuntimes, []), record.runtime_id);
      const { choices, catalog } = await execution.characters.catalog(codingActionControl(beforeWrite)), saved = savedCharacter(context, record.session_id);
      // The same choices and words for where a role comes from as the Assistant's picker: the defaults and the role a new session gets.
      return { characters: choices, selected: saved && saved !== "unreadable" ? saved.ref : null, selected_unreadable: saved === "unreadable",
        defaults: catalog.defaults, effective: catalog.effective, character_skill_ids: savedCharacterSkills(context, record.session_id), limits_verified: limited };
    });
  },
  // The files and folders a person can name with @: read live through the Host's read-only workspace file action, coalesced in-flight with no TTL cache.
  (a) => {
    const { context, fileIndexes, route } = a;
    return route("coding.files", async (request, api, execution, beforeWrite) => {
      selected(a, request, execution);
      const workspaceId = text(request.query?.workspace_id, "coding.field.workspace", 200);
      const workspaces = await projectFolders(api!);
      if (!workspaces.some(entry => entry.workspace_id === workspaceId && entry.realpath_verified)) throw codingErrors.invalid("No authorized project directory selected", { key: "coding.server.authorize-workspace" });
      return runCoalescedRead(
        fileIndexes,
        workspaceId,
        fence => workspaceFileIndex(workspaceFileReader(context, codingActionControl(fence)), workspaceId),
        beforeWrite,
      );
    });
  },
  // The definitions in one file a person can find by typing "@path#name", read through the same read-only action. Choosing one takes it
  // from this answer (its revision and lines); nothing typed is kept.
  (a) => {
    const { route } = a;
    return route("coding.symbols", async (request, api, execution) => {
      selected(a, request, execution);
      const workspaceId = filled(request.query?.workspace_id, "coding.field.workspace");
      const path = filled(request.query?.path, "coding.field.file", true);
      return api.invoke(workspaceReadActions.symbols, { workspace_id: workspaceId, path: path.split("/") });
    });
  },
  // A file or folder chosen with @, as its exact reference (`workspacePick`), read through the same read-only action in an authorized folder.
  (a) => {
    const { context, route } = a;
    return route("coding.pick", async (request, api, execution, beforeWrite) => {
      selected(a, request, execution);
      const workspaceId = text(request.query?.workspace_id, "coding.field.workspace", 200);
      const path = filled(request.query?.path, "coding.field.file", true), kind = request.query?.kind;
      if (kind !== "file" && kind !== "folder") throw codingErrors.invalid("Unknown kind of workspace entry", { key: "common.error.invalid" });
      const workspaces = await projectFolders(api!);
      if (!workspaces.some(entry => entry.workspace_id === workspaceId && entry.realpath_verified)) throw codingErrors.invalid("No authorized project directory selected", { key: "coding.server.authorize-workspace" });
      return workspacePick(workspaceFileReader(context, codingActionControl(beforeWrite)), workspaceId, path.split("/"), kind);
    });
  },
];

/** The next-round setup routes of one activation. */
export const setupRoutes = (a: CodingActivation): PluginRouteBinding[] => ROUTES.flatMap(make => make(a));
