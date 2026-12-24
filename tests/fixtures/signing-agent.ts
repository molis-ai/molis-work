import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { promisify } from "node:util";

const exec = promisify(execFile);
const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_") && key !== "SSH_AUTH_SOCK"));
/** This computer's own Git identity, signing settings and agent stay out of it. */
export const CLEAN_GIT_ENV = { ...inherited, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

/** An ssh-agent made for one test, holding one key made for it ("work laptop"); `other` is a second key it does not hold. */
export async function signingAgent(t: TestContext) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "sign-"))), sock = path.join(root, "agent");
  const agent = spawn("ssh-agent", ["-D", "-a", sock], { env: CLEAN_GIT_ENV, stdio: "ignore" });
  t.after(async () => { agent.kill("SIGTERM"); await rm(root, { recursive: true, force: true }); });
  const env = { ...CLEAN_GIT_ENV, SSH_AUTH_SOCK: sock };
  const key = async (name: string) => { await exec("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", name, "-f", path.join(root, name)]); return (await readFile(path.join(root, name + ".pub"), "utf8")).trim().split(" ").slice(0, 2).join(" "); };
  const [held, other] = [await key("work laptop"), await key("not-added")];
  for (let tries = 0; ; tries++) try { await exec("ssh-add", ["-q", path.join(root, "work laptop")], { env }); break; } catch (error) { if (tries > 50) throw error; await new Promise(resolve => setTimeout(resolve, 50)); }
  return { root, sock, env, held, other, fingerprint: (await exec("ssh-keygen", ["-lf", path.join(root, "work laptop.pub")])).stdout.split(" ")[1]! };
}

/** Gives this process that agent and an identity of the person's own, for a Host it runs; put back when the test ends. */
export function asPersonOf(t: TestContext, agent: { readonly root: string; readonly sock: string }): string {
  const before = { ...process.env }, config = path.join(agent.root, "gitconfig");
  t.after(() => { for (const key of ["GIT_CONFIG_GLOBAL", "SSH_AUTH_SOCK"]) if (before[key] === undefined) delete process.env[key]; else process.env[key] = before[key]; });
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: config, SSH_AUTH_SOCK: agent.sock });
  return config;
}
