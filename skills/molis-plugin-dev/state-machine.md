# Plugin Object States and Transitions

Always identify the single owner of persistent state first. Store state in a column or field inside your plugin's own partition library; pages and other consumers read the value returned by the owner. Public platform states live in the [Platform State Vocabulary](../../docs/platform/STATE-VOCABULARY.md), while internal platform workflows stay inside their owning packages.

**Opt-in declaration:** `state_machines` is **not** required for every plugin. Simple record tables, notes, preferences, or CRUD plugins should omit `state_machines` completely. Declare a state machine only when an object has genuine multi-step lifecycle transitions, multi-party collaboration, or guarded transitions that must refuse invalid jumps (Goals uses the same mechanism).

## Declare States in the Manifest

When a state machine is warranted, list each machine under Manifest `state_machines` with `machine_id`, `states`, `initial`, and `terminal` (no forced machine version bumps). Name `machine_id` as `<plugin_uuid>.<lowercase-local-name>` (`platform.` is reserved for the platform). State IDs start with a lowercase letter and may contain digits, underscores, and hyphens. Map each state to one of the [State Ring Families](../../docs/platform/STATE-VOCABULARY.md#状态环家族). `initial` and every `terminal` entry must reference declared states of that machine.

During development and packaging, `molis-work plugin pack` (and `check`) inspects the manifest, code, and declarations to flag out-of-scope IDs, duplicate machines, unknown families, or invalid initial/terminal states early. Keep only static metadata in the Manifest; localize state labels with your plugin's own locale keys, and enforce business content/authorization through normal actions.

## Define Transitions in the Owning Code

Hand-authored plugins import `/state-machine` from the SDK and export `describe()` into their Manifest so tooling, previews, and runtime share one source of truth:

```ts
import { defineStateMachine } from "@molis-ai/molis-work-plugin-sdk/state-machine";

const collection = defineStateMachine({
  machine_id: "320281a5-951e-4d88-8059-982a0578e75e.collection", // <your plugin_uuid>.<local-name>
  version: 1,
  initial: "draft",
  terminal: ["closed"],
  states: { draft: "unsaved", open: "running", closed: "done" },
  transitions: { publish: { from: ["draft"], to: "open" }, close: { from: ["open"], to: "closed" } },
});

const state_machines = [collection.describe()];
```

Transitions may only reference declared states. Terminal states have no outgoing edges; non-terminal states each have at least one outgoing edge. Use `next` or `assert` to reject illegal transitions (`state_machines.transition_invalid`) and `family` to read the ring family.

Guard multi-actor state transitions atomically against the prior state in your library: `apply` computes the target state, runs `caller.beforeEffect()` to enforce `C-09` ongoing authority and cancellation, and commits the state transition atomically against the expected prior state (distinguish guarded state-machine transitions and multi-device sync `C-12` from ordinary single-user content saves, which merge cleanly rather than rejecting on CAS; see [continuity.md](continuity.md)). Routes, scheduled tasks, and UI write actions all go through the same handler. Optional `trigger` metadata names a triggering action reference without granting call permission (catalog and `UnifiedPermissionService` govern authorization).

## Evolving Saved State

All plugins (built-in, Studio-authored, and installed alike — plugin versions, signed-package tiers, and library `upgrades` engines are retired) evolve their state machines and partition libraries in place on the current v1 structure; during pre-release development, wipe and rebuild local dev Homes with zero migrations (`docs/system/CONTRACT-CHANGES.md`). When a library change is genuinely incompatible, ship it as a new plugin with a new `plugin_uuid` and a fresh partition library (leaving the old plugin and its library intact as a backup). Publishing and cross-project placement always read the source object's live state and revision, and keep logs in the owner's own partition library.

## Startup Registration and Queries

Plugins declaring state machines return `state_machines: [machine.describe()]` from `start()`. Build-time tooling (`molis-work plugin pack` / `check`) checks manifest-vs-code alignment; **at runtime, only unauthorized or illegal actual state transitions are hard-blocked**—minor manifest display discrepancies emit diagnostic warnings and never crash or block plugin startup. Transition `trigger` references are metadata only and never block startup.

Declared state machines can be inspected read-only via `state_machines.list` and `state_machines.get` (provider `system.state-machines`), even when a plugin is disabled or stopped; queries return declared structure only, never business data. In Plugin Studio, declare `states` only when a record actually transitions across lifecycle phases; stateless records omit `states` cleanly without rejection.
