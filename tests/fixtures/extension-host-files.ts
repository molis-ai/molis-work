import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { changeMcpClientCredential, closeHomeExtensionHost, homeExtensionHost } from "@molis-ai/molis-work-app-local-host/testing";
import { ensureStorageSpace, personalStorageSpace } from "@molis-ai/molis-work-storage";

export async function extensionHostFileFixture(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "extension-host-account-files-")));
  const root = join(base, "installation");
  const first = personalStorageSpace("https://accounts.example.test", "app", "first");
  const second = personalStorageSpace("https://accounts.example.test", "app", "second");
  const account = join(root, "spaces", first.spaceId);
  const sibling = join(root, "spaces", second.spaceId);
  const project = join(base, "linked-project");
  const entry = join(account, "plugin-packages", "probe", "index.mjs");
  t.after(async () => { await closeHomeExtensionHost(account); await rm(base, { recursive: true, force: true }); });
  ensureStorageSpace(root);
  ensureStorageSpace(account, first);
  ensureStorageSpace(sibling, second);
  await mkdir(project);
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: account });
  try {
    const actor_id = "web-user";
    const { project_id } = await catalog.createProject({ display_name: "File access probe", actor_id });
    catalog.changeDirectories({ project_id, actor_id, change: { kind: "set_default", target: { workspace_path: project } },
      expected_revision: catalog.projectDirectories(project_id).revision });
  } finally { catalog.close(); }
  changeMcpClientCredential(root, "runtime:probe", "connect");
  const data = {
    root: join(root, "root-data.txt"),
    sibling: join(sibling, "sibling-data.txt"),
    own: join(account, "own-data.txt"),
    siblingCode: join(sibling, "plugin-packages", "unused.mjs"),
  };
  // The root Home's secret store, where the MCP client credential above is sealed (129-3).
  const credential = join(root, "security", "secrets.json");
  const denied = {
    pem: join(project, ".env.example", "tls", "private.PEM"),
    key: join(project, "tls", "signing.key"),
    ssh: join(project, "keys", "id_rsa"),
    netrc: join(project, "config", ".netrc"),
    env: join(project, "ca.pem", ".env.production"),
    cargo: join(project, ".cargo", "credentials.toml"),
    gitStore: join(project, "dotfiles", ".Config", "git", "credentials"),
    paddedKey: join(project, "keys", "signing.key "),
    paddedPem: join(project, "keys", "signing.pem "),
  };
  const allowed = {
    template: join(project, ".env.local.sample"),
    sshPublic: join(project, "keys", "id_rsa.pub"),
    cert: join(project, "tls", "cert.pem"),
    pemPublic: join(project, "tls", "server-pub.pem"),
    paddedTemplate: join(project, ".env.example "),
    cargoConfig: join(project, ".cargo", "config.toml"),
    gcloudNotes: join(project, ".config", "gcloud-notes.md"),
    note: join(project, "README.md"),
  };
  for (const path of [...Object.values(data), ...Object.values(denied), ...Object.values(allowed)]) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "fixture data");
  }
  const siblingLink = join(project, "sibling-link.txt");
  await symlink(data.sibling, siblingLink);
  await mkdir(dirname(entry), { recursive: true });
  await writeFile(entry, `import { readFileSync } from "node:fs";
export default { probe(files) {
  return Object.fromEntries(Object.entries(files).map(([name, path]) => {
    try { return [name, readFileSync(path).length === 0 ? "empty" : "read"]; }
    catch (error) { return [name, error.code]; }
  }));
} };`);

  return {
    root, account, project, data: { ...data, credential, siblingLink }, entry, denied, allowed,
    async start(): Promise<(files: Record<string, string>) => Record<string, string>> {
      const host = await homeExtensionHost(account, { files: true });
      const loaded = await host.load("file-probe", entry, { plugin_uuid: "bf6512af-2219-4819-84a5-710cc5728777", name: "File probe" });
      return (loaded as unknown as { probe(files: Record<string, string>): Record<string, string> }).probe;
    },
  };
}
