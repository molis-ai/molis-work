import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { gitActions } from "@molis-ai/molis-work-plugin-git";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { pluginBindingScope } from "@molis-ai/molis-work-service-connectors/testing";
import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import { CODER, coder } from "./coder-plugin.js";
import { fakeGithub } from "./github-pulls.js";
import { oauthNetwork } from "./oauth-network.js";
import { setProjectDefaultFolder } from "./project-directories-http.js";
import { openTestHome } from "./test-home.js";

/**
 * A person's own pull request, with its branch in the project's folder: GitHub and the plugin that changes files are stand-ins, everything between
 * them is the product's. A push goes to a bare repository beside it; the address the pull requests are read from is never pushed to.
 */
export async function pullShop(t: TestContext, more: readonly string[] = []) {
  const { world: coding, definition } = coder(), s = await openTestHome(t, { host: { pluginFixtures: { project: [definition] } } }), git = builtinPluginUuid("git");
  await homeIntegrationRegistry(s.home);
  const project = await s.createProject("Shop", [git, CODER, ...more]), root = join(s.home, "shop"), { world, respond } = fakeGithub();
  await mkdir(root);
  const run = (...args: string[]) => execFileSync("git", ["-c", "user.name=F", "-c", "user.email=f@example.test", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8" }).trim();
  run("init", "-q", "-b", "main");
  await writeFile(join(root, "order.ts"), "one\n");
  run("add", "."); run("commit", "-q", "-m", "init"); run("switch", "-q", "-c", "feature/pickup"); run("remote", "add", "origin", "git@github.com:corner-coffee/shop-site.git");
  const bare = join(s.home, "remote.git");
  execFileSync("git", ["init", "-q", "--bare", bare]);
  for (const [key, value] of [["user.name", "F"], ["user.email", "f@example.test"], ["commit.gpgsign", "false"], ["remote.origin.pushurl", bare]] as const) run("config", key, value);
  run("push", "-q", "-u", "origin", "feature/pickup");
  oauthNetwork(t, respond);
  const { workspace_id: folder } = await setProjectDefaultFolder(s.web, project.project_id, root);
  const caller = { ...await s.host.localPersonContext(project.reference), locale: "zh" }, actions = bindActionClient(s.host.actionClient(project.reference), () => caller);
  const install = (await actions.discoverOne(gitActions.pullsAsk))!.provider.plugin_install_id!;
  withConnectorConnections(s.home, store => { const { connection_id } = store.createToken({ serviceId: "github", displayName: "linwan", token: "fixture-token-not-real" }); store.bind({ scopeId: pluginBindingScope({ install_id: install }), pluginId: git, slotId: "github", serviceId: "github", connectionId: connection_id }); });
  const mine = world.pulls[0]!;
  mine.headRefOid = run("rev-parse", "HEAD");
  coding.workspace_id = folder;
  const list = () => actions.invoke(gitActions.pullsFixes, { number: 18 }), fix = async (kind: "check" | "thread" | "comment" | "note", target: string) => (await actions.invoke(gitActions.pullsFix, { number: 18, kind, target })).fix;
  return { s, project, coding, world, mine, root, bare, run, folder, actions, list, fix };
}
