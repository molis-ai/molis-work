/**
 * The Assistant waits for what GitHub tells of and goes on by itself (S-97, 120-4): the whole way, through the real plugin, its account, the shared pull, the change register
 * and the runtime. Only GitHub's answers and the model's replies are written here.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { assistantServiceFor, existingPartitionPluginHost, PREINSTALLED_LIST, runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections, withConnectorProtocols } from "@molis-ai/molis-work-service-connectors";
import { type Call, conversation, type Reply, until } from "./fixtures/assistant-conversation.js";
import { githubThings } from "./fixtures/github-things.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { toldNow } from "./fixtures/told-now.js";

const GITHUB = PREINSTALLED_LIST.find(entry => entry.manifest.integrations?.some(one => one.integration_id === "github"))!.plugin_uuid;
const watch = (input: object): Call => ({ name: "change-reversible", input: { capability_id: "assistant.waits.watch", provider_id: "system.assistant.rules", input } });
const waits = (reason: string) => (said: string): Call => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.change-arrived", params: { change_id: [...said.matchAll(/change_id\\*":\s*\\*"([\w-]+)/gu)].at(-1)?.[1] ?? "none" } }], onFailure: "continue", reason } });
const keyOf = (said: string, words: string) => /(t\d+)/u.exec(said.slice(0, said.indexOf(words)).split("kind").at(-2) ?? "")?.[1];

async function world(t: Parameters<typeof conversation>[0], script: Reply[], judge: (said: string) => Record<string, string> = () => assert.fail("where it stands needs no model")) {
  const { world: github, answer } = githubThings();
  const c = await conversation(t, script, undefined, { judge });
  await c.f.host.actionClient(c.project.reference).invoke(await c.f.host.localPersonContext(c.project.reference), partitionPluginActions.set, { changes: [{ plugin_id: GITHUB, enabled: true }] });
  oauthNetwork(t, answer);
  const sign = (displayName = "Work") => withConnectorConnections(c.f.home, store => store.createToken({ serviceId: "github", displayName, token: `fixture-token-${displayName}` })).connection_id;
  const { service, store } = assistantServiceFor({ localHost: c.f.host, homeDirectory: c.f.home } as never);
  return { ...c, github, sign, service, store, hear: () => service.changeWaits.hearServices(), /** As if it had been quiet for two minutes. */ quiet: () => runningPartitionPlatformServices(c.f.home)!.timer.fire(new Date(Date.now() + 120_000)) };
}

test("S-97 120-4 the conversation goes on once the checks of a pull request all passed, and not for those of a commit that is no longer the latest; project and plugins sleep meanwhile", { timeout: 240_000 }, async t => {
  let resumed = "";
  const c = await world(t, [watch({ waits_for: "CI 全部通过", kind: "github_checks", id: "corner/shop#12", states: ["passed"] }), waits("CI 通过"), "CI 过了我就写发布说明。", said => { resumed = said; return "发布说明写好了。"; }]), account = c.sign();
  c.github.checks = { oid: "a1", counts: [{ state: "SUCCESS", count: 3 }, { state: "IN_PROGRESS", count: 1 }] };
  await c.say("CI 过了就帮我写发布说明。");
  await c.stands(1, "waiting");
  // The person keeps the plugin from its accounts, or from GitHub, in this project: nothing is asked, though it may in their own space. The wait stands.
  const { service: permissions } = c.f.host.permissions!, sent = c.github.asked.length;
  const says = async (partitionId: string, name: string, answer: "deny" | null) => { await permissions.setAnswer({ principal: { kind: "human", entry: "workbench" }, project_id: partitionId } as never, { scope: { kind: "partition", partitionId }, subjectKey: `plugin:${GITHUB}`, capability: `service:${name}`, answer }); };
  for (const name of ["connections:use", "network:github.com"]) {
    await says(c.project.project_id, name, "deny");
    await c.hear();
    assert.equal(c.github.asked.length, sent, name);
    await says(c.project.project_id, name, null);
  }
  // Kept from them in their own space alone, it is asked in the project.
  await says(PERSONAL_SPACE_PROJECT_ID, "connections:use", "deny");
  await c.hear();
  assert.equal(c.github.asked.length, sent + 1);
  await says(PERSONAL_SPACE_PROJECT_ID, "connections:use", null);
  assert.equal((await c.waits()).length, 1);
  // All passed, and a new commit is pushed before anybody took that up: it counts anew.
  c.github.checks = { oid: "a1", counts: [{ state: "SUCCESS", count: 4 }] };
  await c.hear();
  c.github.checks = { oid: "b2", counts: [{ state: "QUEUED", count: 4 }] };
  await c.hear();
  await c.quiet();
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal((await c.read()).rounds.length, 1);
  // An account is no project's: with the project closed it is asked about in the person's own space.
  const plugins = existingPartitionPluginHost(c.f.home)!;
  await c.f.host.closeProject(c.project.reference); await plugins.stopPlugin(GITHUB, c.project.project_id);
  c.github.checks = { oid: "b2", counts: [{ state: "SUCCESS", count: 4 }] };
  await c.hear();
  assert.equal(plugins.platform(GITHUB, c.project.project_id), undefined, "hearing of it starts nothing in the project");
  await c.quiet();
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal((await c.read()).rounds.length, 1, "more checks may be yet to begin: it counts once it still is so the next time");
  await c.hear();
  await c.quiet();
  await c.stands(2, "completed");
  assert.match(resumed, new RegExp(`${account}:corner/shop#12[\\s\\S]*passed`, "u"));
  const { length } = c.github.asked;
  await c.hear();
  assert.equal(c.github.asked.length, length, "nobody waits any more");
});

test("S-97 120-4 a mention on GitHub is found among what else comes, also without a Feed source, and what was unread before is no news", { timeout: 240_000 }, async t => {
  const now = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString().replace(/\.\d+Z$/u, "Z"), judged: string[] = [];
  const c = await world(t, [watch({ waits_for: "李想答复打烊时间", kind: "github_notification" }), waits("李想的答复"), "等李想答复。", "打烊前半小时关窗。"], said => { judged.push(said); return { w1: said.includes("提前半小时") ? keyOf(said, "提前半小时") ?? "none" : "none" }; });
  c.sign();
  c.github.notifications = [{ id: "101", updated_at: now(-600), reason: "subscribed", title: "旧的", comment: "提前半小时关，是去年的事" }];
  await c.say("李想答复打烊时间了就告诉我。");
  await c.stands(1, "waiting");
  // GitHub lists what is unread again as soon as one of them is new.
  c.github.notifications.unshift({ id: "102", updated_at: now(0), reason: "mention", title: "加上外带窗口", comment: "@linwan 窗口提前半小时关。" });
  await new Promise(resolve => setTimeout(resolve, 1_100));
  await c.hear();
  await c.quiet();
  await c.stands(2, "completed");
  assert.equal(judged.length, 1);
  assert.match(judged[0]!, /Why it was sent: mention[\s\S]*by lixiang/u);
  assert.equal(judged[0]!.includes("去年"), false);
});

test("S-97 120-4 what is not public is asked for with the permission it takes, several accounts are the person's to choose from, and a lost one is told once", { timeout: 240_000 }, async t => {
  const said: string[] = [], hears = (input: object = {}) => watch({ waits_for: "PR 合并", kind: "github_pull", id: "corner/shop#12", states: ["merged"], ...input });
  const c = await world(t, [hears({ id: "https://github.com/corner/shop/pull/12" }), text => { said.push(text); return "名字不对。"; }, hears(), text => { said.push(text); return "要先补权限。"; }, hears(), text => { said.push(text); return "用哪个账号？"; }, () => hears({ account: own }), waits("PR 合并"), "等它合并。", "合并了。"]), own = c.sign();
  withConnectorProtocols(c.f.home, store => store.save({ connectionId: own, protocol: "token", serviceId: "github", grantedScopes: ["notifications", "read:user"] }));
  // What is no name there is not what the account lacks a permission for.
  await c.say("这个链接合并了告诉我。");
  await c.stands(1, "completed");
  assert.match(said[0]!, /assistant\.not_found/u);
  c.github.hidden = true;
  await c.say("PR 合并了就告诉我。");
  await c.stands(2, "completed");
  assert.match(said[1]!, /service\.scope_required/u);
  c.github.hidden = false;
  c.sign("Other");
  await c.say("再试一次。");
  await c.stands(3, "completed");
  assert.match(said[2]!, /service\.account_choice/u);
  await c.say("用 Work。");
  await c.stands(4, "waiting");
  c.github.status = 401;
  await c.hear(); await c.hear();
  const notices = () => toldNow(c.store.notices).flatMap(({ text }) => "key" in text ? [text.key] : []);
  assert.deepEqual(notices().filter(key => key.endsWith("cut-off")), ["workbench.assistant-notice.waited-cut-off"]);
  c.github.status = 200;
  Object.assign(c.github.pull, { state: "MERGED", updatedAt: "2027-01-04T01:00:00Z" });
  await c.hear();
  assert.deepEqual(notices().filter(key => key.endsWith("cut-off")), []);
  await c.hear();
  await c.quiet();
  await until("the next round", async () => (await c.read()).rounds.length === 5, () => c.github.asked);
  await c.stands(5, "completed");
});
