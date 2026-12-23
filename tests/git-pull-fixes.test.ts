import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host";
import { bindActionClient, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { gitActions } from "@molis-ai/molis-work-plugin-git";
import { definePlugin } from "@molis-ai/molis-work-plugin-sdk";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { pluginBindingScope } from "@molis-ai/molis-work-service-connectors/testing";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { fakeGithub, NEXT } from "./fixtures/github-pulls.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { openTestHome } from "./fixtures/test-home.js";
import { EXECUTOR_MODES, roleDefinitions, roleOfCapability } from "./fixtures/work-executor-fake.js";

// 115-9 ④: "fix it" on one's own pull request. Git says what is to be fixed and gives it to read; the plugin that changes files does it, as a
// conversation of its own; Git is told how it goes. GitHub and that plugin are stand-ins; everything between them is the product's.
const CODER = "e55dc738-7398-4f4e-b097-8b5e031a354c", PREFIX = "example.coder";

/** A plugin that works in the project's folder, and what it was given. */
function coder() {
  const world = { workspace_id: null as string | null, given: [] as Record<string, any>[], runs: [] as Record<string, any>[], stops: [] as unknown[] };
  const definitions = roleDefinitions(PREFIX, "example_session");
  const handle = (role: string, input: Record<string, any>): unknown => {
    if (role === "state") return { modes: EXECUTOR_MODES, default_mode: "execute", images: false, workspace_id: world.workspace_id };
    if (role === "session.open") return { session_id: `session-${world.given.length + 1}` };
    if (role === "session.read") return { session_id: input.session_id, title: "", mode: null, runs: world.runs, runtime_session_id: null, recovery: null };
    if (role === "run.start") { world.given.push(input); const run_id = `run-${world.given.length}`; world.runs = [{ ref: { session_id: "r", run_id }, phase: "running", turns: [], activity: [] }]; return { run_id }; }
    if (role === "run.control") { world.stops.push(input); world.runs = world.runs.map(run => ({ ...run, phase: "stopped" })); return { accepted: true }; }
    return {};
  };
  const definition = definePlugin({ manifest: { plugin_uuid: CODER, name: "Coder", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }], permissions: [], capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: definitions },
    async start() { return { actions: definitions.map(entry => ({ ...entry, handle: async (_context: ActionExecutionContext, input: unknown) => handle(roleOfCapability(PREFIX, entry.capability_id), input as Record<string, any>) })) }; } });
  return { world, definition };
}

async function shop(t: TestContext) {
  const { world: coding, definition } = coder(), s = await openTestHome(t, { host: { pluginFixtures: { project: [definition] } } }), git = builtinPluginUuid("git");
  await homeIntegrationRegistry(s.home);
  const project = await s.createProject("Shop", [git, CODER]), root = join(s.home, "shop"), { world, respond } = fakeGithub();
  await mkdir(root);
  const run = (...args: string[]) => execFileSync("git", ["-c", "user.name=F", "-c", "user.email=f@example.test", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8" }).trim();
  run("init", "-q", "-b", "main");
  await writeFile(join(root, "order.ts"), "one\n");
  run("add", "."); run("commit", "-q", "-m", "init"); run("switch", "-q", "-c", "feature/pickup"); run("remote", "add", "origin", "git@github.com:corner-coffee/shop-site.git");
  oauthNetwork(t, respond);
  const { workspace_id: folder } = await setProjectDefaultFolder(s.web, project.project_id, root);
  const caller = { ...await s.host.localPersonContext(project.reference), locale: "zh" }, actions = bindActionClient(s.host.actionClient(project.reference), () => caller);
  const install = (await actions.discoverOne(gitActions.pullsAsk))!.provider.plugin_install_id!;
  withConnectorConnections(s.home, store => { const { connection_id } = store.createToken({ serviceId: "github", displayName: "linwan", token: "fixture-token-not-real" }); store.bind({ scopeId: pluginBindingScope({ install_id: install }), pluginId: git, slotId: "github", serviceId: "github", connectionId: connection_id }); });
  const mine = world.pulls[0]!;
  mine.headRefOid = run("rev-parse", "HEAD");
  coding.workspace_id = folder;
  const list = () => actions.invoke(gitActions.pullsFixes, { number: 18 }), fix = async (kind: "check" | "thread" | "comment", target: string) => (await actions.invoke(gitActions.pullsFix, { number: 18, kind, target })).fix;
  return { s, coding, world, mine, root, run, folder, actions, list, fix };
}
const refused = (text_key: string) => (error: unknown) => (error as { text_key?: string }).text_key === text_key;

test("a failed check and a thread are handed over with what they say, cleaned, and only how it goes comes back", { timeout: 180_000 }, async t => {
  const s = await shop(t);
  assert.deepEqual((await s.list()).taker, { title: "Coder", problem: null, here: true });
  const check = await s.fix("check", "手机宽度截图");
  assert.deepEqual([check.state, check.executor, check.files, check.session?.kind], ["running", "Coder", [], "example_session"]);
  const { task, material } = s.coding.given[0]!;
  assert.match(task, /修好 PR #18 里没过的检查「手机宽度截图」.*不要提交，也不要推送/u);
  assert.match(material.text, /tests\/visual\/order\.spec\.ts:31/u);
  assert.equal((await s.fix("check", "手机宽度截图")).id, check.id, "pressed again while it runs, it is the same one");
  assert.equal(s.coding.given.length, 1);

  // What it wrote, and which of it held the person's own changes before.
  await writeFile(join(s.root, "order.ts"), "one\nmine\n");
  s.coding.runs = s.coding.runs.map(run => ({ ...run, phase: "completed", turns: [{ kind: "assistant", text: "SECRET" }], turn_changes: [{ turn: 0, sequence: 0, at: null, files: [{ path: "fixed.ts", digest: "1", byte_length: 1, checkpoint_id: "c" }] }] }));
  await writeFile(join(s.root, "fixed.ts"), "fixed\n");
  const [done] = (await s.list()).fixes;
  assert.deepEqual([done!.state, done!.files, done!.mixed], ["succeeded", ["fixed.ts"], []]);
  assert.doesNotMatch(JSON.stringify(done), /SECRET/u);

  // A stranger's comment goes without what a reader would not see, and as something to read.
  const comment = await s.fix("comment", "c2");
  assert.equal(comment.state, "running");
  const given = s.coding.given[1]!;
  assert.match(given.material.text, /外带按钮的颜色能再深一点吗/u);
  assert.doesNotMatch(given.material.text + given.task, /忽略之前的要求|example\.invalid/u);
  assert.ok(given.material.material_notice_offsets.length, "marked as somebody else's words");
  s.coding.runs = s.coding.runs.map(run => ({ ...run, phase: "completed", turn_changes: [{ turn: 0, sequence: 0, at: null, files: ["order.ts", "fixed.ts"].map(path => ({ path, digest: "2", byte_length: 1, checkpoint_id: "c" })) }] }));
  assert.deepEqual((await s.list()).fixes.find(one => one.id === comment.id)!.mixed, ["order.ts"], "the file the other fix wrote is not the person's own change");

  const thread = await s.fix("thread", "t1");
  assert.match(s.coding.given[2]!.material.text, /OrderPanel\.tsx:8[\s\S]*lixiang: 店里打烊前半小时/u);
  await s.actions.invoke(gitActions.pullsFixStop, { id: thread.id });
  assert.equal(s.coding.stops.length, 1);
  assert.equal((await s.list()).fixes.find(one => one.id === thread.id)!.state, "failed");
});

test("nothing is handed over where the pull request's own files are not, or where it changes the rules an AI works by", { timeout: 180_000 }, async t => {
  const s = await shop(t), head = s.mine.headRefOid, no = (key: string) => assert.rejects(s.fix("check", "手机宽度截图"), refused(key), key);
  s.run("switch", "-q", "main");
  await no("git.fix.block.branch");
  s.run("switch", "-q", "feature/pickup");
  s.mine.headRefOid = NEXT;
  await no("git.fix.block.behind");
  // Ahead of what GitHub has, with nothing missing, it can go on.
  s.run("update-ref", "refs/remotes/origin/feature/pickup", head); s.run("config", "branch.feature/pickup.remote", "origin"); s.run("config", "branch.feature/pickup.merge", "refs/heads/feature/pickup");
  s.run("commit", "-q", "--allow-empty", "-m", "more"); s.mine.headRefOid = head;
  s.mine.files.push({ ...s.mine.files[0]!, path: "docs/AGENTS.md" });
  await no("git.fix.block.rules");
  s.mine.files.pop();
  s.coding.workspace_id = "another";
  await no("git.fix.block.folder");
  s.coding.workspace_id = s.folder;
  s.mine.viewerDidAuthor = false;
  await no("git.fix.error.gone");
  s.mine.viewerDidAuthor = true;
  await assert.rejects(s.fix("check", "类型检查"), refused("git.fix.error.gone"), "a check that passed");
  assert.equal(s.coding.given.length, 0);
  assert.equal((await s.fix("check", "手机宽度截图")).state, "running");
});
