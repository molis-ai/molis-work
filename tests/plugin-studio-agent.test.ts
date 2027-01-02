import { declarationsOf } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { defineGoalCheckAction, defineRoundMaterialsAction } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { SKILLS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/skills";
import { promptHash } from "@molis-ai/molis-work-service-prompts";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { homePrompts } from "@molis-ai/molis-work-app-local-host/testing";
import {
  PLUGIN_STUDIO_AGENT, PLUGIN_STUDIO_AGENT_OWNER, PLUGIN_STUDIO_HOME_TABLES, PLUGIN_STUDIO_PERMISSIONS, PLUGIN_STUDIO_PROMPTS, PLUGIN_STUDIO_PROVIDER_ID, PLUGIN_STUDIO_ROLE_ID, PLUGIN_STUDIO_STANDARDS_PROMPT_ID,
  pluginStudioActionProvider, STUDIO_LEAD, STUDIO_MEMBERS, StudioDrafts, type StudioSettingsView,
} from "@molis-ai/molis-work-plugin-studio";
import { declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { systemSkillPacks } from "../apps/local-host/dist/agent-definitions/host-methods.js";
import { registerEmptySkillCatalog, studioProbeRounds, studioProbeRuntime } from "./fixtures/studio-probe-runtime.js";

// Spec §5.5 pillar one (SLIM-17): the Studio is a Coding Agent on the Home's one Agent Host. Its rounds pass the Agent Host's own start
// checks, work in the draft's real folder only and carry the person's Advanced Settings as the standards prompt. The fences on the round's
// tools are refusals and live in tests/security-invariants-plugin-studio-sandbox.test.ts (S-studio-sandbox-contained).
registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);

test("SLIM-17 the Studio's Agent block is a valid Agent declaration", () => {
  const { done, materials_action } = PLUGIN_STUDIO_AGENT.conversation!;
  assert.equal(manifestProblems(declarationManifest({ agent: PLUGIN_STUDIO_AGENT, prompts: declarationsOf(PLUGIN_STUDIO_PROMPTS), permissions: [{ permission: "skills:read", reason: "handbook" }],
    actions: [defineGoalCheckAction(done!.done_action!, []), defineRoundMaterialsAction(materials_action!, [])] })), "");
  const builder = PLUGIN_STUDIO_AGENT.roles.find(role => role.role_id === PLUGIN_STUDIO_ROLE_ID)!;
  assert.equal(builder.execution, "operate");
  // Checks run in the sandbox through the Studio's actions, never as shell commands.
  assert.ok(PLUGIN_STUDIO_AGENT.roles.every(role => !role.host_tools?.includes("run-command")));
  assert.deepEqual(STUDIO_MEMBERS.map(member => member.role_id), ["designer", "frontend", "backend", "migration", "qa"]);
  // A part never holds a tool of a role that the round handing it out does not.
  assert.ok(STUDIO_MEMBERS.every(member => member.host_tools.every(tool => builder.host_tools!.includes(tool))));
  // P1-22: the internal compaction prompt does not ask the model to localize its reply language.
  const compaction = PLUGIN_STUDIO_PROMPTS.find(prompt => prompt.prompt_id === "plugin-studio-compaction")!;
  assert.equal(compaction.reply_language, "none");
});

function studio(home: string) {
  const partition = () => join(realpathSync(home), "projects", "personal");
  const runtime = studioProbeRuntime(home);
  const service = new ActionService();
  const rounds = studioProbeRounds(home, runtime.host, () => service);
  service.registerProvider(pluginStudioActionProvider(home, partition, { agent: () => rounds }));
  registerEmptySkillCatalog(service);
  const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: simulatedPrincipal("user"), permissions: [...PLUGIN_STUDIO_PERMISSIONS], locale: "en" };
  const call = (capability: string, input: Record<string, unknown>, caller: ActionCallContext = person) =>
    service.invoke(caller, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: capability }, input);
  return { ...runtime, partition, service, person, call, drafts: new StudioDrafts(home, partition) };
}

test("114-1 every chapter a member works by is a Skill the platform ships, and no packaged plugin-development Skill is left unbound or carries dead relative links", () => {
  const shipped = new Set(systemSkillPacks().flatMap(({ manifest }) => (manifest.methods ?? []).map(method => method.skill_id)));
  for (const { skills } of [STUDIO_LEAD, ...STUDIO_MEMBERS]) assert.ok(skills.length && skills.every(name => shipped.has(name)), skills.join());

  const root = fileURLToPath(new URL("..", import.meta.url));
  const declared: Array<{ name: string; source: string }> = JSON.parse(readFileSync(join(root, "plugins/content/plugin-development/skill-sources.json"), "utf8"));
  const bound = new Set([STUDIO_LEAD, ...STUDIO_MEMBERS].flatMap(member => member.skills));
  const unbound = declared.map(entry => entry.name).filter(name => !bound.has(name));
  assert.deepEqual(unbound, [], `packaged plugin-development skills left unbound: ${unbound.join(", ")}`);
  const designer = STUDIO_MEMBERS.find(member => member.role_id === "designer")!;
  const frontend = STUDIO_MEMBERS.find(member => member.role_id === "frontend")!;
  const backend = STUDIO_MEMBERS.find(member => member.role_id === "backend")!;
  assert.ok(designer.skills.includes("interface-design") && designer.skills.includes("design-system"));
  assert.ok(frontend.skills.includes("interface-design") && frontend.skills.includes("design-system") && frontend.skills.includes("plugin-examples"));
  assert.ok(backend.skills.includes("plugin-examples") && STUDIO_LEAD.skills.includes("plugin-examples"));

  const skillDir = join(root, "skills/molis-plugin-dev");
  for (const file of readdirSync(skillDir).filter(name => name.endsWith(".md"))) {
    const body = readFileSync(join(skillDir, file), "utf8");
    const deadLinks = [...body.matchAll(/\]\((\.\.\/[^)]*)\)/g)].map(match => match[1]);
    assert.deepEqual(deadLinks, [], `${file} must not contain dead parent-relative links`);
  }
});

test("114-4 every action of the Studio's that a role's instructions name is one that role may use", () => {
  const named = (...ids: string[]) => ids.flatMap(id => PLUGIN_STUDIO_PROMPTS.find(({ prompt_id }) => prompt_id === id)!.body.match(/plugin_builder\.[a-z_]+(?:\.[a-z_]+)*/gu) ?? []);
  const shared = named("plugin-studio-standards", "plugin-studio-base");
  // QA changes nothing, and so makes no build: that line of what all are told is for the others.
  for (const { prompt_id, actions } of [{ prompt_id: "plugin-builder", actions: STUDIO_LEAD.actions }, ...STUDIO_MEMBERS]) assert.deepEqual([...shared.filter(action => prompt_id !== "plugin-studio-qa" || action !== "plugin_builder.build"), ...named(prompt_id)].filter(action => !actions.includes(action)), [], prompt_id);
  assert.ok(named("plugin-builder").includes("plugin_builder.removals.ask"));
});

test("SLIM-17 a Studio round starts on the Agent Host in the draft's folder, with the person's standards and the Studio's own actions", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-studio-agent-"));
  try {
    const { call, starts, sessions, drafts, goals } = studio(home);
    const { draft } = await call("plugin_builder.drafts.create", { title: "Reading list" }) as { draft: { build_uuid: string } };
    await call("plugin_builder.settings.save", { settings: { custom_instructions: ["Call it a shelf, not a list."], agent: { max_turns: 12 } } });

    const [first, second] = await Promise.all([
      call("plugin_builder.session.send", { build_uuid: draft.build_uuid, text: "Make me a reading list" }),
      call("plugin_builder.session.send", { build_uuid: draft.build_uuid, text: "Add a done checkbox" }),
    ]) as { session_id: string; run_id: string }[];
    assert.equal(sessions.length, 1, "the draft keeps one conversation");
    assert.equal(second.session_id, first.session_id);
    assert.equal(sessions[0]!.plugin_id, PLUGIN_STUDIO_AGENT_OWNER);

    const folder = realpathSync(drafts.folders(draft.build_uuid).draft);
    const round = starts[0]!;
    assert.deepEqual(round.directory, { canonical_path: folder, realpath_verified: true });
    assert.equal(round.role_id, PLUGIN_STUDIO_ROLE_ID);
    assert.equal(round.budget?.max_turns, 12);
    const standards = round.role!.prompts.find(prompt => prompt.prompt_id === PLUGIN_STUDIO_STANDARDS_PROMPT_ID)!;
    assert.match(standards.body, /Call it a shelf, not a list\./);
    assert.ok(round.text_materials?.some(material => material.text.includes(draft.build_uuid)));
    const { client } = round.role!.action_gateway!, views = await client.discover(), offered = views.filter(view => view.provider.provider_id === PLUGIN_STUDIO_PROVIDER_ID);
    assert.ok(views.every(view => offered.includes(view) || view.provider.provider_id === SKILLS_PROVIDER_ID), "beside its own actions it only reads its role's Skills");
    assert.deepEqual(offered.map(view => view.capability_id).sort(), [...STUDIO_LEAD.actions].sort());
    assert.ok(offered.every(view => client.direct!(view)), "none is asked about");
    const built = await client.invoke({ provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.build" }, { build_uuid: draft.build_uuid }) as { ok: boolean };
    assert.equal(typeof built.ok, "boolean");
    assert.deepEqual(goals, ["Make me a reading list"], "what it builds before the requirement list is saved is held to being done as well");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("Advanced Settings are a round snapshot of a registered internal base, never a second default or an editable role", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-studio-agent-"));
  try {
    const { host, call, person, starts } = studio(home);
    const { draft } = await call("plugin_builder.drafts.create", { title: "Pocket" }) as { draft: { build_uuid: string } };
    const prompts = homePrompts(home);
    const registered = () => prompts.inForce(PLUGIN_STUDIO_AGENT_OWNER, PLUGIN_STUDIO_STANDARDS_PROMPT_ID);
    const shipped = registered();
    const note = "自分で記入\r\n{{language}} 🧩";
    const changed = "采用我给的整段内容。";
    await call("plugin_builder.settings.save", { settings: { roles: { [PLUGIN_STUDIO_ROLE_ID]: {
      custom_instructions: [note], standards: { "dark-mode": { text: changed } }, agent: { max_turns: 17 },
    } } } });
    const send = async (locale: "zh" | "ja" | "en") => {
      await call("plugin_builder.session.send", { build_uuid: draft.build_uuid, text: "Start" }, { ...person, locale });
      const round = starts.at(-1)!;
      return round.role!.prompts.find(prompt => prompt.prompt_id === PLUGIN_STUDIO_STANDARDS_PROMPT_ID)!;
    };
    const preview = await call("plugin_builder.settings.get", { role_id: PLUGIN_STUDIO_ROLE_ID }) as StudioSettingsView;
    const first = await send("zh");
    assert.equal(first.body, preview.prompt);
    assert.equal(first.hash, promptHash(first.body));
    assert.ok(first.body.includes(note) && first.body.includes(changed));
    assert.equal(starts[0]!.budget?.max_turns, 17);
    assert.deepEqual(await send("ja"), first);
    assert.deepEqual(registered(), shipped);
    await call("plugin_builder.settings.reset", {});
    const reset = await send("en");
    assert.equal(reset.body, shipped.body);
    assert.equal(reset.hash, shipped.use.hash);
    assert.equal(starts.at(-1)!.budget, undefined, "as many turns as the work takes");
    assert.notEqual(reset.hash, first.hash);
    assert.equal(first.body, preview.prompt, "reset did not rewrite an earlier round");

    const fake = { ...prompts.definition(PLUGIN_STUDIO_AGENT_OWNER, PLUGIN_STUDIO_STANDARDS_PROMPT_ID), body: "Unregistered" };
    const role = prompts.definition(PLUGIN_STUDIO_AGENT_OWNER, PLUGIN_STUDIO_ROLE_ID);
    for (const [declaration, code] of [[fake, "prompts.not_found"], [role, "prompts.invalid"]] as const) {
      await assert.rejects(host.start("prologue", { ...starts[0]!, original_input: undefined }, {
        manifest: PLUGIN_STUDIO_AGENT, authorizedDirectories: [starts[0]!.directory!.canonical_path],
        prompts: [declaration], base_settings: { declaration, body: "Try to replace a role" },
      }), { code });
    }
    assert.equal(starts.length, 3);
    assert.deepEqual(prompts.uses(shipped.use.key), [], "the probe runtime never dispatched an actual model request");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("SLIM-17 a send cancelled before the round is handed over starts no round and records no conversation", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-studio-agent-"));
  try {
    const { call, starts, sessions, drafts, person } = studio(home);
    const { draft } = await call("plugin_builder.drafts.create", { title: "Notes" }) as { draft: { build_uuid: string } };
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(call("plugin_builder.session.send", { build_uuid: draft.build_uuid, text: "Start" }, { ...person, signal: controller.signal }), { name: "AbortError" });
    assert.equal(starts.length, 0);
    assert.equal(sessions.length, 0);
    assert.equal(drafts.session(draft.build_uuid), null);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("SLIM-17 controlling a round: only the person answers its question; a workflow or an external tool may pause or cancel it", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-studio-agent-"));
  try {
    const { call, controls, person } = studio(home);
    const { draft } = await call("plugin_builder.drafts.create", { title: "Notes" }) as { draft: { build_uuid: string } };
    const { run_id } = await call("plugin_builder.session.send", { build_uuid: draft.build_uuid, text: "Start" }) as { run_id: string };
    const answer = { build_uuid: draft.build_uuid, run_id, control: { kind: "answer", pending_id: "q-1", text: "Yes" } };
    for (const audience of ["workflow", "mcp"] as const) {
      await assert.rejects(call("plugin_builder.session.control", answer, { ...person, audience, principal: simulatedPrincipal(audience, "runtime:some-tool") }),
        (error: { code?: string }) => error.code === "plugin_builder.answer_person_only", audience);
    }
    assert.equal(controls.length, 0, "a refused answer reaches no runtime");
    // A control the round cannot take is refused by its schema before anything acts.
    await assert.rejects(call("plugin_builder.session.control", { ...answer, control: { kind: "steer", text: "do it" } }),
      (error: { code?: string }) => error.code === "actions.input_invalid");
    await call("plugin_builder.session.control", answer);
    await call("plugin_builder.session.control", { ...answer, control: { kind: "pause" } },
      { ...person, audience: "workflow", principal: simulatedPrincipal("workflow", "runtime:some-tool") });
    assert.deepEqual(controls.map(item => item.control.kind), ["answer", "pause"]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("SLIM-17 deleting a draft ends its conversation: the round stops and the conversation is archived", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-studio-agent-"));
  try {
    const { call, archived, drafts } = studio(home);
    const { draft } = await call("plugin_builder.drafts.create", { title: "Notes" }) as { draft: { build_uuid: string } };
    const { session_id } = await call("plugin_builder.session.send", { build_uuid: draft.build_uuid, text: "Start" }) as { session_id: string };
    assert.deepEqual(await call("plugin_builder.drafts.delete", { build_uuid: draft.build_uuid }), { removed: true });
    assert.deepEqual(archived, [{ runtime_id: "prologue", session_id }]);
    assert.equal(drafts.session(draft.build_uuid), null);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("SLIM-17 without the Home's Agent service the Studio says so instead of failing elsewhere", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-studio-agent-"));
  try {
    const service = new ActionService();
    service.registerProvider(pluginStudioActionProvider(home, () => join(realpathSync(home), "projects", "personal")));
    const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: simulatedPrincipal("user"), permissions: [...PLUGIN_STUDIO_PERMISSIONS] };
    const { draft } = await service.invoke(person, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.drafts.create" }, { title: "x" }) as { draft: { build_uuid: string } };
    await assert.rejects(service.invoke(person, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.session.send" },
      { build_uuid: draft.build_uuid, text: "hi" }), (error: { code?: string }) => error.code === "plugin_builder.agent_unavailable");
    const read = await service.invoke(person, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.session.get" }, { build_uuid: draft.build_uuid });
    assert.deepEqual(read, { session: null, waits: null, resting: false, stopped: false });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("114-1 session.continue closes cleanly interrupted runs via adapter.recovery without auto-closing unknown outcomes or parked questions; session.control stop/cancel closes safe interrupted runs", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-studio-recovery-"));
  try {
    const { host, call, starts } = studio(home);
    const { draft } = await call("plugin_builder.drafts.create", { title: "Recoverable" }) as { draft: { build_uuid: string } };
    const { session_id, run_id } = await call("plugin_builder.session.send", { build_uuid: draft.build_uuid, text: "Start work" }) as { session_id: string; run_id: string };
    const adapter = host.adapter("prologue") as unknown as {
      readSession: (s: { runtime_id: string; session_id: string }) => Promise<Record<string, unknown>>;
      read?: (run: { session_id: string; run_id: string }) => Promise<Record<string, unknown>>;
      control: (run: { session_id: string; run_id: string }, control: unknown) => Promise<void>;
      recovery?: {
        inspect: (s: { runtime_id: string; session_id: string }) => Promise<{ session_id: string; blockers: string[]; runs: Array<Record<string, unknown>> }>;
        checkSteps: () => Promise<unknown[]>;
        close: (s: { runtime_id: string; session_id: string }, id: string, version: number) => Promise<{ session_id: string; blockers: string[]; runs: Array<Record<string, unknown>> }>;
      };
    };
    const origReadSession = adapter.readSession.bind(adapter);
    const origControl = adapter.control.bind(adapter);
    let mode: "clean" | "unknown" | "parked" = "unknown";
    let closedRuns: Array<{ id: string; version: number }> = [];
    let isRecovered = false;
    const latestRun = () => ({
      ref: { session_id, run_id },
      phase: isRecovered ? "failed" : "reconcile-required",
      frozen: {},
      activity: [],
      turns: [],
      awaiting_input: [],
      original_input: { input_id: "i1", text: "Start work", written_by: "person", occurred_at: new Date().toISOString() },
    });

    adapter.read = async () => latestRun();
    adapter.readSession = async s => {
      const base = await origReadSession(s);
      return {
        ...base,
        runs: [{ session_id, run_id }],
        ...(isRecovered ? {} : { recovery: { required: true, reason: "interrupted" } }),
        latest_run: latestRun(),
      };
    };
    adapter.control = async (run, control) => {
      if (!isRecovered) throw new Error("not live");
      return origControl(run, control);
    };
    adapter.recovery = {
      checkSteps: async () => [],
      inspect: async () => ({
        session_id,
        blockers: [],
        runs: isRecovered ? [] : [{
          run_id,
          version: 3,
          live: false,
          waiting: mode === "parked" ? 1 : 0,
          can_close: mode !== "unknown",
          ...(mode === "parked" ? { can_answer: true } : {}),
          blockers: [],
          operations: mode === "unknown" ? [{ effect_id: "e1", kind: "write", summary: "op", outcome: "unknown" }] : [],
        }],
      }),
      close: async (_s, id, version) => {
        closedRuns.push({ id, version });
        isRecovered = true;
        return { session_id, blockers: [], runs: [] };
      },
    };

    // 1. Unknown operation outcome: neither session.continue nor session.control may auto-close.
    assert.deepEqual(await call("plugin_builder.session.continue", { build_uuid: draft.build_uuid }), { session_id, run_id: null });
    assert.deepEqual(closedRuns, []);
    await assert.rejects(call("plugin_builder.session.control", { build_uuid: draft.build_uuid, run_id, control: { kind: "cancel" } }), /not live/);
    assert.deepEqual(closedRuns, []);

    // 2. Parked question: session.continue leaves it for the person; explicit control cancel closes it.
    mode = "parked";
    assert.deepEqual(await call("plugin_builder.session.continue", { build_uuid: draft.build_uuid }), { session_id, run_id: null });
    assert.deepEqual(closedRuns, []);
    await call("plugin_builder.session.control", { build_uuid: draft.build_uuid, run_id, control: { kind: "cancel" } });
    assert.deepEqual(closedRuns, [{ id: run_id, version: 3 }]);

    // 3. Cleanly interrupted sandbox run: session.continue closes it and starts a resumed run.
    mode = "clean";
    isRecovered = false;
    closedRuns = [];
    const beforeStarts = starts.length;
    const resumed = await call("plugin_builder.session.continue", { build_uuid: draft.build_uuid }) as { session_id: string; run_id: string | null };
    assert.deepEqual(closedRuns, [{ id: run_id, version: 3 }]);
    assert.ok(resumed.run_id);
    assert.equal(starts.length, beforeStarts + 1);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
