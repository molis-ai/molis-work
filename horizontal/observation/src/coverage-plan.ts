import type { ObservationCoverageState, ObservationEntry } from "@molis-ai/molis-work-contracts/services/observation";

/** One kind of fact this build records, or says it does not yet, and why (contract-design §8). Reasons are text keys, never sentences. */
export interface CoveragePlanEntry {
  readonly owner: string;
  readonly fact: string;
  readonly entries: readonly ObservationEntry[];
  readonly state: Extract<ObservationCoverageState, "complete" | "not_connected" | "unavailable" | "not_applicable" | "by_rule">;
  readonly reason?: string;
  readonly record_kind?: "flow" | "content";
}

/**
 * What this version connects (contract-design §8, OCL-08): batch 29's coverage page shows it next to what the register measured, and a test
 * checks it against the Host's real wiring. A kind of fact not here is not recorded by this build.
 */
/** A round's own events, recorded by agent-host from the runtime's stream (`prologue-run-observation.ts`); which of the runtime's events these come from, and why the rest are not kept, is `RUN_EVENT_RECORDING`. */
const AGENT_FACTS = ["run", "instructions", "skill", "materials", "prompt", "reply", "tool", "compaction", "memory", "guard", "waiting", "retry", "model", "changes", "subagent",
  "steer", "repair", "effect", "objective", "control"];
/** The scheduled-clock `ObservationEntry` channel (shared across scheduler and gateway action rows). */
const SCHEDULE_ENTRY: ObservationEntry = "schedule";

export const OBSERVATION_COVERAGE_PLAN: readonly CoveragePlanEntry[] = [
  // This covers a plugin's protected source review and fixed-version comparison (each plugin registers its own rows), delivery between
  // plugins (`placement.convert` and the receiving plugin's own action),
  // and dynamic Skill/Kit scene candidate reads and bindings (`kit.catalog.list`, `skills.kit.report`, `skills.catalog.list`,
  // `skills.import.preview`, `skills.import.confirm`, `skills.authored.save`, `plugins.install.preview`), and package repair through the two protected settings actions
  // (`plugins.installed.repair`).
  // Scenario tool calls and their approved commands share the agent tool and gateway exits. Studio calls the selected installation's four image actions here.
  // Characters lists packaged templates and records their explicit adoption through this same gateway.
  // Both package install screens record the same plugins.install.confirm action exit, including an explicit discard of kept data.
  // Generated connection cards use the same connector binding and component-submit action exits; Studio icon selection belongs to the designer round.
  // Connector record binding, MCP configuration usage reports and connection list reads use this same action exit.
  // Same-named actions of several providers (batch 113 W1-f) change no exit: an MCP tool renamed to carry its provider, an Assistant call
  // by provider_id with no find before it, and the find's pages (`{ found, next_cursor }`) are recorded here and by the agent's tool fact;
  // an `actions.provider_ambiguous` refusal is recorded as any refused call.
  // Jelly reads note dates for the month through jelly.note.days; the query and each undo use the same action exit.
  // Project guidance proposals and the person's answer to them (`projects.guidance.propose`, `.withdraw`, `.decide`) use the same action exit.
  // The person's home layout — updated by the person or the assistant (`surfaces.home-layout.save`), undone (`.undo`) and back to the default (`.reset`) — uses the same action exit.
  // The action exit also covers the work line's `mainline.line.contains` and `background.tasks.decide` and Coding's `agent.reviews.pending-ids` and `agent.write-checks.read`.
  // The Studio's drafts (`plugin_builder.drafts.create`, `.list`, `.get`, `.delete`, batch 113 K2-a), `plugin_builder.build` and
  // `plugin_builder.package` (3b: the latest build as an install package; installing it is the install sheet's own action) use this catalog exit.
  // So do its Advanced Settings (`plugin_builder.settings.get`, `.save`, `.reset`), its builder's conversation (`plugin_builder.session.send`,
  // `.continue`, `.get`, `.control`; the rounds themselves are the Agent Host's runs, recorded as every round is), its plan (`plugin_builder.plan.save`, `.get`,
  // `.choose`), earlier builds and source (`plugin_builder.builds.list`, `.restore`, `plugin_builder.files.read`, `.attach`, `.given`, `plugin_builder.types.find`), what it uses
  // (`plugin_builder.capabilities.find`, `plugin_builder.uses.read`), its requirement list and QA
  // (`plugin_builder.requirements.save`, `.get`, `plugin_builder.qa.record`, `.person`, `.browser.look`, `.browser.act`, `.browser.download`, `.watch`), the person's tables (`plugin_builder.tables.place`, `.move`) and its sandbox
  // (`plugin_builder.sandbox.test`, `.invoke`, `.reset`; the sandboxed plugin's own calls are feedback inside that action, not the person's records).
  // Author advisories are part of the build result.
  // A plugin's evidence holds (`services.evidence`, batch 109-1, in place of a plugin's own content-ledger actions) are part of its own
  // action or kept background job that makes them: releasing and reclaiming run only inside its own action (S-98), and the ledger keeps
  // references, never content.
  // Returning a round's large tool outputs to the runtime's resource pool after its window (batch 113 A line) makes no fact: it
  // only frees bytes the round already reported; a project's conversations are purged inside the project deletion service's own record.
  // Manifest refresh actions use this same action exit, including event-triggered calls and rejected or cancelled outcomes.
  // SSE replay, a reset and page or service invalidations carry transport metadata and create no business record.
  { owner: "service:gateway", fact: "action.call", entries: ["workbench", "cli", "mcp", "agent", "workflow", "plugin", SCHEDULE_ENTRY, "host"], state: "complete" },
  { owner: "service:gateway", fact: "action.call.page_read_result", entries: ["workbench", "cli"], state: "by_rule", reason: "page_read_result_digest_only" },
  // What a plugin reads of the person's current work (S-plugin-context): which plugin, which item and when, never the words (62-4B-2c).
  { owner: "service:gateway", fact: "action.call.context_read_result", entries: ["plugin"], state: "by_rule", reason: "context_read_digest_only" },
  // A command line with no Home runs in its own process and keeps nothing (design §9 D5); the desktop shell starts no work over IPC yet.
  { owner: "service:gateway", fact: "action.call.cli_without_home", entries: ["cli"], state: "not_applicable", reason: "no_home_no_records" },
  { owner: "service:gateway", fact: "action.call.desktop_ipc", entries: ["desktop"], state: "not_applicable", reason: "no_desktop_work_entry" },
  // An action that declares its input an unsent draft, called by the person: kept as saved, by whom and when, never its words (OCL-11).
  // Any other caller's write through it keeps its content like any write.
  { owner: "service:gateway", fact: "action.call.draft_content", entries: ["workbench", "cli"], state: "by_rule", reason: "unsent_draft_not_kept" },
  // An action that declares `person_only`, called by the person: what it says may be told to nobody else, and others may read the records.
  { owner: "service:gateway", fact: "action.call.person_only_content", entries: ["workbench", "cli"], state: "by_rule", reason: "person_only_not_kept" },
  { owner: "service:gateway", fact: "action.call.read_timing", entries: ["workbench", "cli", "mcp", "agent", "workflow", "plugin"], state: "by_rule", reason: "reads_coalesced_per_minute" },
  // Skill subjects include the plugin UUID so equal Skill IDs in different packages stay distinct.
  // `agent.instructions`, `agent.skill`, and `agent.materials` cover `AgentTextMaterial.instruction_prompt_id` resolution
  // for registered plugin material instructions and parent-session short-handle (`s1..sN`) skill catalog reads.
  ...AGENT_FACTS.map(name => ({ owner: "service:agent", fact: `agent.${name}`, entries: ["agent"], state: "complete" } as const)),
  // Round and compaction events plus receipts from skill authoring, trial replay and the shared plugin model action port. A single call
  // records one usage row per request actually sent (104-1a: call_id, attempt, first/retry/fallback, model, outcome), unknown left unknown.
  { owner: "service:agent", fact: "agent.usage", entries: ["agent", "workbench", "cli", "mcp", "workflow", "plugin", "host"], state: "complete" },
  // An action tool's input and result are the action exit's record of that call; the round's record only links it.
  { owner: "service:agent", fact: "agent.tool.action_content", entries: ["agent"], state: "by_rule", reason: "kept_by_action_exit" },
  // Images shown to a round are runtime resources that do not outlive it; only that there was one, and which, is kept.
  { owner: "service:agent", fact: "agent.materials.image", entries: ["agent"], state: "unavailable", reason: "image_resources_not_kept" },
  // Each request the round's loop sent, as the runtime handed it to the Host (Prologue `onModelRequest`, #119); attachment bytes stay
  // placeholders there, and an image a round was shown is the row above. Compaction summaries are
  // outside the main loop's per-turn `onModelRequest` stream.
  { owner: "service:agent", fact: "agent.model_request", entries: ["agent"], state: "complete" },
  { owner: "service:agent", fact: "agent.model_request.compaction", entries: ["agent"], state: "by_rule", reason: "runtime_reports_loop_turns_only" },
  // A subagent's round: its start and end are in the dispatching round's stream and each request it sent is recorded as its own run's work
  // (above), but the runtime streams the child's own events (replies, tools, usage) to nobody outside it, so they are not recorded; the
  // actions it calls are still the exit's records.
  { owner: "service:agent", fact: "agent.subagent.events", entries: ["agent"], state: "unavailable", reason: "child_stream_not_followed" },
  // A plugin's person-reviewed operation (`services.reviews`, batch 109-2): it is asked inside the plugin's own command action and decided
  // through the person's protected review action, each the exit's record; what it ran is the plugin's own `vcs.run` records.
  { owner: "service:agent", fact: "agent.review.plugin_operation", entries: ["plugin", "workbench"], state: "by_rule", reason: "kept_by_action_exit" },
  // Each fallen-due entry of a partition's due registry handed to its (plugin, partition) instance (batch 108): succeeded when it raised a
  // durable reminder, no_action for a rolling-window refresh (including after re-enable), failed and retried for an activation or notification failure.
  { owner: "service:scheduler", fact: "scheduler.due_wakeup", entries: [SCHEDULE_ENTRY], state: "complete" },
  // Each start and stop of a per-partition plugin instance, with why (opened, due, push, sync; idle, switched off, partition gone, Host
  // closing) and the error's code when it failed (`PartitionPluginAssembly` lifecycle, batch 108).
  { owner: "service:home", fact: "home.partition_plugin_lifecycle", entries: ["host"], state: "complete" },
  // A plugin start the Runtime let through with something to note (D-07): a Manifest's state machines its code never returned; only the
  // code and how many, never the machines.
  { owner: "service:home", fact: "home.plugin_start_notice", entries: ["host"], state: "complete" },
  // Team discussion content and delivery receipts belong to the room. The Host keeps its offline cache per account.
  { owner: "service:home", fact: "home.cloud_discussion", entries: ["workbench", "host"], state: "by_rule", reason: "owner_keeps_history" },
  // The merged Attention read (batch 113 item 20) leaves out an owner's row that does not match what it declared, and an owner whose
  // installed build cannot be read; it says so in the Host's diagnostic log, without the row's content, and records no fact of its own.
  { owner: "service:home", fact: "home.attention_entry_dropped", entries: ["host"], state: "by_rule", reason: "host_diagnostic_only" },
  { owner: "service:home", fact: "home.attention_owner_unreadable", entries: ["host"], state: "by_rule", reason: "host_diagnostic_only" },
  // A deferred overview rebuild records how many sources refreshed or failed, without rows, fields or grants.
  { owner: "service:home", fact: "home.overview_rebuild", entries: ["background"], state: "complete" },
  // The background pass that settles a carry a cut left half done (`placement-actions.ts`): the move that started it is the action exit's
  // record, the carries are the ledger's own history; each pass records how many it found and left (batch 108).
  { owner: "service:home", fact: "home.placement_carry_settle", entries: ["background"], state: "complete" },
  // What the Assistant published from the personal space into projects (`placement.publish`, batch 111-1): the version and how many projects.
  // The person's own publishing is the action exit's record.
  { owner: "service:home", fact: "home.placement_published", entries: ["background"], state: "complete" },
  // Each panel write on an Assistant work, joined to that work; the call's content is the exit's, the rounds it started are the agent's.
  { owner: "service:assistant", fact: "assistant.work", entries: ["workbench"], state: "complete" },
  // `host.assistant.work.changed@1` (batch 113, #2654): when an Assistant work changes, the Host tells the installation that owns each object
  // it relates to (`notifySubjectOwner`) and the plugin whose time opened it (`notifyPlugin`), only while they run. The change is the work's own record above and the view it refreshes through
  // `refresh.triggers` is an invalidation, so the notice makes no fact; a failed announcement is written to the Host's diagnostic log only.
  { owner: "service:assistant", fact: "assistant.work_change_notice", entries: ["host"], state: "by_rule", reason: "host_diagnostic_only" },
  // Portable person-settings sync channel (`apps/local-host/src/person-settings`, wired in `personal-config-sync.ts`): each change received and each
  // upload confirmed, never the setting's key or value (batch 108).
  { owner: "service:home", fact: "home.person_settings_sync", entries: ["background"], state: "complete" },
  { owner: "service:automation", fact: "automation.adoption", entries: ["workbench"], state: "complete" },
  // Every lasting grant given or taken back, told by the permission service once it is written: its row is deleted or written over. By the person, or by the
  // Host for a workflow that ended by itself. What an install's consent opened is the install's own record.
  { owner: "service:grants", fact: "grants.lasting", entries: ["workbench", "host"], state: "complete" },
  // Consents keep their own history (granted_at, revoked_at, never deleted); the call that changed one is the action exit's record.
  { owner: "service:grants", fact: "grants.consent", entries: ["workbench", "host"], state: "by_rule", reason: "owner_keeps_history" },
  // A pull from a bound account, classed by what it read (§5): first read without a cursor, catch-up on a rebuilt one. The provider's work
  // inside the Host is in the class's scope; a sandboxed provider's callbacks run outside the Host's async context and are not.
  { owner: "service:connections", fact: "connections.pull", entries: ["background"], state: "complete" },
  // What came to a session of another AI tool in a project the person follows: which session, how many messages and from where to where in its
  // record. The tool's words are never in it.
  { owner: "service:sessions", fact: "sessions.news", entries: ["background"], state: "complete" },
  // The person's "check this computer" for an official client (D5-04): the only call that runs the client to read its version or module.
  // A second check of the same Home and client while one runs joins it (`checkCli`): the client runs once and this fact is recorded once,
  // under the caller that started it; each joining call is still its own `action.call` at the action exit.
  { owner: "service:connections", fact: "connections.cli_check", entries: ["workbench"], state: "complete" },
  // Each run a plugin asks of the restricted version-control executor (`services.vcs`, batch 109-2): program, subcommand, mode, exit code
  // and refusal code only, never its arguments or output (S-git-plugin-command-scope).
  { owner: "service:vcs", fact: "vcs.run", entries: ["plugin", "background"], state: "complete" },
  { owner: "service:connections", fact: "connections.pull.sandbox_scope", entries: ["background"], state: "unavailable", reason: "sandbox_callbacks_outside_scope" },
  // The shell's own stages (apps/workbench work-records.ts), through its route: what the focused pane shows, the lists it presents (search
  // results, the context toolbar, the Assistant's starters, a Home item's offers) in the order shown, and how finding a chosen result went.
  // Choosing, taking or putting away an action is the Host call it makes, the exit's record; clicking is never adopting or reading.
  // Contextual creation and undo use the owner's action exit. Dismissing the completion card only releases its in-memory token.
  ...["open", "dwell", "candidates", "locate"].map(name => ({ owner: "shell", fact: `ui.${name}`, entries: ["workbench"], state: "complete" } as const)),
  // Time on an object and scrolling are summed per object per minute (design §9 D3): one look's own seconds are not kept.
  { owner: "shell", fact: "ui.dwell.single_look", entries: ["workbench"], state: "by_rule", reason: "dwell_summed_per_minute" },
  // A plugin's page is an isolated document: the shell does not see it scroll, and the plugin reports its own stages if it has any.
  { owner: "shell", fact: "ui.dwell.plugin_page_scroll", entries: ["workbench"], state: "unavailable", reason: "isolated_page_scroll_not_seen" },
  { owner: "observation", fact: "observation.report", entries: ["workbench", "plugin"], state: "not_applicable", reason: "report_channel_itself" },
];
