import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { gitActions } from "@molis-ai/molis-work-plugin-git";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { pluginBindingScope } from "@molis-ai/molis-work-service-connectors/testing";
import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import { CODER, coder, coderPlugin } from "./coder-plugin.js";
import { fakeGithub } from "./github-pulls.js";
import { oauthNetwork } from "./oauth-network.js";
import { setProjectDefaultFolder } from "./project-directories-http.js";
import { closeInOrder, type CleanupStep } from "./ordered-cleanup.js";
import { openTestHome } from "./test-home.js";

/**
 * A person's own pull request, with its branch in the project's folder: GitHub is a stand-in, and so is the model of the
 * plugin that changes files; everything else is the product's. `asked`: the person let Git hand work to that plugin before, unless the test is about their being asked. A push goes to a bare repository beside it; the address the pull requests are read from is never pushed to.
 */
export async function pullShop(t: TestContext, more: readonly string[] = [], { asked = true, plugins = [coderPlugin()] } = {}) {
  // node:test skips later after hooks on the first failure. A Host close error must not leave the model listening.
  const steps: CleanupStep[] = [];
  t.after(() => closeInOrder("Git pull request", steps));
  const scope = (name: string) => ({ mock: t.mock, after(release: () => unknown) { steps.push([name, release]); } });
  const s = await openTestHome(scope("Home"), { host: { completeText: undefined, pluginFixtures: { project: plugins } } }), git = builtinPluginUuid("git");
  await homeIntegrationRegistry(s.home);
  const coding = await coder(scope("coder"), s);
  const project = await s.createProject("Shop", [git, ...plugins.map(plugin => plugin.manifest.plugin_uuid), ...more]), root = join(s.home, "shop"), { world, respond } = fakeGithub();
  await mkdir(root);
  const run = (...args: string[]) => execFileSync("git", ["-c", "user.name=F", "-c", "user.email=f@example.test", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8" }).trim();
  run("init", "-q", "-b", "main");
  await writeFile(join(root, "order.ts"), "one\n");
  run("add", "."); run("commit", "-q", "-m", "init"); run("switch", "-q", "-c", "feature/pickup"); run("remote", "add", "origin", "git@github.com:corner-coffee/shop-site.git");
  const bare = join(s.home, "remote.git");
  execFileSync("git", ["init", "-q", "--bare", bare]);
  for (const [key, value] of [["user.name", "F"], ["user.email", "f@example.test"], ["commit.gpgsign", "false"], ["remote.origin.pushurl", bare]] as const) run("config", key, value);
  run("push", "-q", "-u", "origin", "feature/pickup");
  oauthNetwork(scope("GitHub"), respond);
  const { workspace_id: folder } = await setProjectDefaultFolder(s.web, project.project_id, root);
  const caller = { ...await s.host.localPersonContext(project.reference), locale: "zh" }, actions = bindActionClient(s.host.actionClient(project.reference), () => caller);
  const install = (await actions.discoverOne(gitActions.pullsAsk))!.provider.plugin_install_id!;
  withConnectorConnections(s.home, store => { const { connection_id } = store.createToken({ serviceId: "github", displayName: "linwan", token: "fixture-token-not-real" }); store.bind({ scopeId: pluginBindingScope({ install_id: install }), pluginId: git, slotId: "github", serviceId: "github", connectionId: connection_id }); });
  const mine = world.pulls[0]!;
  mine.headRefOid = run("rev-parse", "HEAD");
  if (asked) await s.host.permissions!.service.recordGrant({ principal: caller.principal, project_id: project.project_id }, { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: pluginSubjectKey(git),
    capability: capability.handWork(CODER), origin: "explicit_grant", source: "approval_card", subjectLabel: { literal: "Coder" }, coverage: { kind: "hand-work", to: CODER } });
  const list = () => actions.invoke(gitActions.pullsFixes, { number: 18 }), fix = async (kind: "check" | "thread" | "comment" | "note", target: string, plugin_id?: string) => (await actions.invoke(gitActions.pullsFix, { number: 18, kind, target, ...(plugin_id ? { plugin_id } : {}) })).fix;
  return { s, project, coding, world, mine, root, bare, run, folder, actions, list, fix };
}
