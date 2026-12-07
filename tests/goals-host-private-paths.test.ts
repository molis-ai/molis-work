import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

// PG-094 S12 (specs/archive/repository-anti-corruption/slices/goals-s10-s11-runtime-switch.md §6): the Host keeps no private road to Goals. A static
// scan of its source, so the paths stay deleted: a person's act reaches Goals as one more caller of the registered actions, with the
// provenance its entry gives (`entryUserAction`) and the permissions the installation's grants solve (`localWebActionContext`).

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HOST = join(ROOT, "apps", "local-host", "src");

function sources(directory: string): string[] {
  return readdirSync(directory).flatMap(name => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|mts)$/u.test(name) ? [path] : [];
  });
}
const text = (path: string) => readFileSync(path, "utf8");
const where = (paths: string[]) => paths.map(path => relative(ROOT, path)).join(", ");

test("RAC-803 the Host's own copy of the Goals application is gone, and nothing in the Host builds one", () => {
  assert.equal(existsSync(join(HOST, "goal-project-application.ts")), false);
  const found = sources(HOST).filter(path => /\bGoalProjectApplication\b|\bgovernanceSqlite\b|\bopenGoalsStorage\b/u.test(text(path)));
  assert.deepEqual(found, [], `the Host holds Goals' application or storage again: ${where(found)}`);
});

test("RAC-803 the Host hand-writes no authority for Goals: no per-action provenance, no pin permission list, no Goals-owned decision authority", () => {
  const symbols = sources(HOST).filter(path => /\bpinPermissions\b|\bmanagementTreeAuthority\b|\bmanagementEventDecisionAuthority\b|\bhostEventDecisionAuthority\b/u.test(text(path)));
  assert.deepEqual(symbols, [], `a hand-written Goals authority is back in the Host: ${where(symbols)}`);

  // `goal-callers.ts` is deleted (PEQ-03/H1): management actions come from generic plugin declarations, web entry from `local-web-actions.ts`.
  assert.equal(existsSync(join(HOST, "goal-callers.ts")), false, "goal-callers.ts stays deleted");
  // A person's act gets its provenance from `entryUserAction` alone; a literal `user_action` in the Host callers is the old private road.
  for (const name of ["management-action-client.ts", "management-action-gateway.ts", "local-web-actions.ts"]) {
    const source = text(join(HOST, name));
    assert.doesNotMatch(source, /user_action\s*:\s*\{/u, `${name} writes a user_action by hand`);
    assert.doesNotMatch(source, /source\s*:\s*"(?:web|management)"\s*,\s*conversation_ref/u, `${name} writes a provenance by hand`);
  }
  // The management entries (44B: the platform's review operations only) name no plugin or Goals action id.
  assert.equal(existsSync(join(HOST, "management-actions.ts")), false, "management-actions.ts stays deleted (44B)");
  for (const name of ["management-action-client.ts", "management-action-gateway.ts"]) assert.doesNotMatch(text(join(HOST, name)), /"goals\./u, `${name} hardcodes no Goals action id`);
  // The page entry binds the person once for every action; it does not know which action it carries (that was the old per-action branches).
  const webActions = text(join(HOST, "local-web-actions.ts"));
  const start = webActions.indexOf("export function bindWebEntryActions");
  assert.notEqual(start, -1, "bindWebEntryActions is gone or renamed: update this scan");
  const web = webActions.slice(start, webActions.indexOf("\n}\n", start));
  assert.doesNotMatch(web, /goalsActions\.|capability_id/u, "bindWebEntryActions branches on an action");
});

test("RAC-803 the person at this machine holds no Goals permission of their own; the installation's grants are what reach Goals", () => {
  const owner = text(join(HOST, "local-owner-permissions.ts"));
  assert.doesNotMatch(owner, /["']goals:[a-z-]+["']/u, "LOCAL_OWNER_PERMISSIONS names a goals permission");
  const found = sources(HOST).filter(path => /\bGOALS_ACTION_PERMISSIONS\b/u.test(text(path)));
  assert.deepEqual(found, [], `the Host lists Goals' permissions itself: ${where(found)}`);
});

test("RAC-805 Goals' tables have one owner: the table-owner gate passes with no table shared between Goals and the Host", () => {
  const registry = JSON.parse(text(join(ROOT, "tooling", "gates", "table-owners.json"))) as { shared: Record<string, { packages: string[] }> };
  const shared = Object.entries(registry.shared).filter(([, entry]) => entry.packages.some(name => name.includes("goals"))).map(([table]) => table);
  assert.deepEqual(shared, [], "a Goals table is listed as shared with another package; the Host calls Goals' actions instead");
  const gate = spawnSync(process.execPath, [join(ROOT, "scripts", "gates", "table-owners.mjs")], { encoding: "utf8" });
  assert.equal(gate.status, 0, gate.stdout + gate.stderr);
});

test("PEQ-03 H4 Workbench source names no hardcoded 1bb0edb2-133e-4ec8-a8aa-f6461b1ba891 plugin ID or Goals plugin API route", () => {
  const workbench = join(ROOT, "apps", "workbench", "src");
  const found = sources(workbench).filter(path => /1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/u.test(text(path)));
  assert.deepEqual(found, [], `Workbench hardcodes 1bb0edb2-133e-4ec8-a8aa-f6461b1ba891 again: ${where(found)}`);
});

test("PEQ-03 Host demo-seed is plugin-neutral and carries no Goals plugin ID, Goals actions, or demo Goal data", () => {
  const demoSeed = text(join(HOST, "demo-seed.ts"));
  assert.doesNotMatch(demoSeed, /1bb0edb2-133e-4ec8-a8aa-f6461b1ba891|"goals\.|DEMO_GOALS/u, "apps/local-host/src/demo-seed.ts hardcodes Goals again");
});

test("PEQ-03 BLIND-25 Continuity server and app-server carry no hardcoded Goals coupling and retired continuity-{admin,gateway} stay deleted", () => {
  assert.equal(existsSync(join(HOST, "continuity-admin.ts")), false, "continuity-admin.ts stays deleted (BLIND-25)");
  assert.equal(existsSync(join(HOST, "continuity-gateway.ts")), false, "continuity-gateway.ts stays deleted (BLIND-25)");
  const serverSources = [
    ...sources(join(ROOT, "modules", "local-collab", "src", "continuity")),
    ...sources(join(ROOT, "apps", "server", "src")),
  ];
  const found = serverSources.filter(path => /1bb0edb2-133e-4ec8-a8aa-f6461b1ba891|["']goals\.|project_goals|\bgoal_ids\b|\bgoal_id\b|\bgoal_event_cursor\b|\bexpected_goal_cursor\b/u.test(text(path)));
  assert.deepEqual(found, [], `Continuity hardcodes Goals again: ${where(found)}`);
});

test("MR21-07 PEQ-08 frame assets and Goals frame canvas carry no hardcoded Feed/Inbox branches or /api/stage/feed/objects/ URL", () => {
  const frameFiles = [
    join(ROOT, "apps", "workbench", "src", "browser", "plugin-frame", "frame-assets.ts"),
    join(ROOT, "plugins", "native", "goals", "src", "page", "frame-stage.ts"),
    join(ROOT, "plugins", "native", "goals", "src", "browser", "frame-blocks.ts"),
    join(ROOT, "plugins", "native", "goals", "src", "browser", "frame-container.ts"),
  ];
  const found = frameFiles.filter(path => /["'](?:feed|inbox)["']|\/api\/stage\/feed\/objects\/|data-(?:feed|inbox)-/u.test(text(path)));
  assert.deepEqual(found, [], `Frame asset projection or Goals frame canvas hardcodes Feed/Inbox again: ${where(found)}`);
});
