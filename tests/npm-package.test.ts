import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { fileIndex, headingAnchors, markdownLinks, readMarkdown } from "../scripts/gates/markdown.mjs";

const exec = promisify(execFile);

// A fresh project written from the public plugin handbook. Only the two packages from this archive are on its import path.
async function tryAuthorProject(source: string, temporary: string, archive: string) {
  const cwd = path.join(temporary, "pierpost");
  await cp(path.join(source, "tests/fixtures/pierpost"), cwd, { recursive: true });
  await exec("tar", ["-xzf", archive, "--strip-components=1",
    "package/node_modules/@molis-ai/molis-work-contracts", "package/node_modules/@molis-ai/molis-work-plugin-sdk"], { cwd });
  const options = { cwd, env: { ...process.env, MOLIS_WORK_HOME: path.join(temporary, "author-home") } };
  await exec(process.execPath, ["prepare.mjs"], options);
  const cli = path.join(source, "dist/cli/main.js");
  const command = async (...args: string[]) => JSON.parse((await exec(process.execPath, [cli, "plugin", ...args], options)).stdout);
  const dev = await command("dev", ".", "--locale", "ja");
  assert.equal(dev.health.ok, true);
  assert.equal(dev.locale, "ja");
  assert.equal(dev.installation.state, "uninstalled");
  const file = path.join(temporary, "pierpost.json");
  const result = await command("pack", ".", file);
  assert.equal(result.packed, true);
  const { payload } = JSON.parse(await readFile(file, "utf8"));
  assert.equal(result.plugin_id, dev.installation.plugin_id);
  assert.deepEqual(dev.pages, [{ contribution_id: result.plugin_id + ".bulletin", surface: "workbench" }]);
  assert.equal(payload.manifest.connection_services[0].service_id, "pierpost");
  assert.equal(payload.manifest.actions[0].capability_id, "pierpost.account.read");
  const paths = new Set(payload.files.map((item: { path: string }) => item.path));
  for (const name of ["index.mjs", "client.mjs", "locales/zh.json", "locales/en.json", "locales/ja.json"]) assert.ok(paths.has(name), name);
}

test("npm staging packs workspace assets without host binaries or modifying the source manifest", async () => {
  const { createMolisWorkNpmPackageDirectory } = await import("@molis-ai/molis-work-service-installer");
  const { PREINSTALLED_LIST } = await import("@molis-ai/molis-work-app-local-host");
  const { SHIPPED_REGISTRATIONS } = await import("./fixtures/shipped-registrations.js");
  const temporary = await mkdtemp(path.join(tmpdir(), "molis-work-npm-package-test-"));
  const source = process.cwd();
  const manifestBefore = await readFile(path.join(source, "package.json"));
  try {
    const output = path.join(temporary, "package");
    const revision = (await exec("git", ["rev-parse", "HEAD"], { cwd: source })).stdout.trim();
    await createMolisWorkNpmPackageDirectory({ sourceDirectory: source, destinationDirectory: output, sourceRevision: revision });
    assert.deepEqual(await readFile(path.join(source, "package.json")), manifestBefore);
    const published = await readFile(path.join(output, "package.json"));
    // The Feishu/Lark connector's package travels as a registry dependency at the exact version `horizontal/connectors` pins. The workspace's
    // `overrides` and `allowBuilds` (pnpm-workspace.yaml) do not: the archive has no `overrides` field, and npm would ignore one
    // in an installed dependency, which docs/installation.md and dependencies-and-sdk-plan.md section 3.5 say in words.
    const manifest = JSON.parse(published.toString("utf8")) as { license: string; dependencies: Record<string, string>; bundledDependencies?: string[] };
    assert.equal(manifest.license, "SEE LICENSE IN LICENSE"); // CSL-03
    const pinned = (JSON.parse(await readFile(path.join(source, "horizontal/connectors/package.json"), "utf8")) as { dependencies: Record<string, string> }).dependencies["@larksuiteoapi/lark-mcp"];
    assert.match(pinned ?? "", /^\d+\.\d+\.\d+$/);
    assert.equal(manifest.dependencies["@larksuiteoapi/lark-mcp"], pinned);
    assert.equal("overrides" in manifest, false);
    // User decision 2026-10-10: the connector's dependency tree is accepted as npm installs it, not bundled into the archive.
    assert.equal((manifest.bundledDependencies ?? []).includes("@larksuiteoapi/lark-mcp"), false);
    // The archive's bundledDependencies is not empty today: it is the workspace packages. The plan's re-ask condition is about the connector
    // joining them, not about the field existing, so the plan can only say that while this stays true.
    assert.ok((manifest.bundledDependencies ?? []).includes("@prologue/sdk"));
    await assert.rejects(createMolisWorkNpmPackageDirectory({ sourceDirectory: source, destinationDirectory: output }), { code: "installer.source.invalid", text_key: "workbench.installer.error.output-exists", text_args: { path: output } });
    assert.deepEqual(await readFile(path.join(output, "package.json")), published);
    const { stdout } = await exec("npm", ["pack", "--ignore-scripts", "--json", "--cache", path.join(temporary, "cache")], { cwd: output, maxBuffer: 8 * 1024 * 1024 });
    const [packed] = JSON.parse(stdout);
    console.info("Packed Molis Work release (bytes)", { archive: packed.size, unpacked: packed.unpackedSize });
    const license = await readFile(path.join(source, "LICENSE"), "utf8");
    const packedLicense = async (prefix: string) => (await exec("tar", ["-xOf", path.join(output, packed.filename), `package/${prefix}LICENSE`])).stdout;
    assert.equal(await packedLicense(""), license); // CSL-03: read the actual npm archive, not only staging.
    const files = new Set<string>(packed.files.map((file: { path: string }) => file.path));
    // QEA-68: the actual archive ships the RSS channel reader inside its standard package.
    const release = "node_modules/@molis-ai/molis-work-app-local-host/dist/preinstalled-plugins";
    assert.ok(files.has(`${release}/preinstalled.json`));
    assert.ok(SHIPPED_REGISTRATIONS.some(plugin => plugin.package_name === "@molis-ai/molis-work-plugin-goals"));
    for (const name of new Set(SHIPPED_REGISTRATIONS.map(plugin => plugin.package_name))) {
      assert.equal(packed.bundled.includes(name), false, name);
      assert.equal([...files].some(file => file.startsWith(`node_modules/${name}/`)), false, name);
    }
    assert.equal([...files].some(file => file.startsWith("node_modules/@molis-ai/molis-work-integration-youtube/")), false);
    assert.equal(packed.bundled.includes("@molis-ai/molis-work-integration-web-query"), false);
    assert.equal([...files].some(file => file.startsWith("node_modules/@molis-ai/molis-work-integration-web-query/")), false);
    const extracted = path.join(temporary, "extracted");
    await mkdir(extracted);
    await exec("tar", ["-xf", path.join(output, packed.filename), "-C", extracted]);
    // npm 11.12.1 redacts UUIDs even in the JSON list of paths. Read the index and every plugin by its real path in the archive.
    const built = path.join(source, "apps/local-host/dist/preinstalled-plugins");
    const shippedRoot = path.join(extracted, "package", release);
    const shippedIndex = await readFile(path.join(shippedRoot, "preinstalled.json"));
    assert.ok(shippedIndex.equals(await readFile(path.join(built, "preinstalled.json"))), "the archive must ship the exact release index");
    for (const entry of PREINSTALLED_LIST) {
      const folder = `${entry.plugin_uuid}/${entry.package_digest}`;
      for (const file of ["manifest.json", "index.mjs"]) {
        const from = await readFile(path.join(built, folder, file));
        const shipped = await readFile(path.join(shippedRoot, folder, file));
        assert.ok(shipped.equals(from), `${folder}/${file} must ship byte for byte`);
      }
    }
    const { stdout: channelResult } = await exec(process.execPath, ["--input-type=module", "--eval", `
      import { readFileSync } from 'node:fs';
      const directory = './${release}';
      const { plugins } = JSON.parse(readFileSync(directory + '/preinstalled.json', 'utf8'));
      const matches = plugins.filter(entry => entry.manifest.integrations?.some(source => source.integration_id === 'youtube-channel'));
      if (matches.length !== 1) throw new Error("Expected a single channel reader");
      const [entry] = matches;
      const channel = await import(directory + '/' + entry.plugin_uuid + '/' + entry.package_digest + '/index.mjs');
      const activation = await channel.default.start();
      const { channel_id: id } = await activation.sources['youtube-channel']({}).normalize({
        channel_id: 'https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv'
      });
      const source = entry.manifest.integrations.find(source => source.integration_id === 'youtube-channel');
      console.log(JSON.stringify({
        id, url: source.setup.target.url_template.replace('{channel_id}', id),
        retired: 'createYoutubeIntegrationPlugin' in channel || 'youtubeIntegrationManifest' in channel ||
          plugins.some(plugin => plugin.manifest.connection_services?.some(service => service.service_id === 'youtube'))
      }));
    `], { cwd: path.join(extracted, "package") });
    assert.deepEqual(JSON.parse(channelResult), {
      id: "UCabcdefghijklmnopqrstuv", url: "https://www.youtube.com/feeds/videos.xml?channel_id=UCabcdefghijklmnopqrstuv", retired: false,
    });
    assert.ok(files.has("node_modules/@molis-ai/molis-work-plugin-cli/bin/molis-work-plugin.mjs"));
    assert.ok(files.has("dist/cli/main.js"));
    await tryAuthorProject(source, temporary, path.join(output, packed.filename));
    assert.equal([...files].some(file => file.startsWith("skills/goal-advance/")), false, "PEQ-14: the goal-advance Skill is not shipped");
    assert.ok(files.has("skills/molis-plugin-dev/SKILL.md"));
    assert.ok(files.has("skills/molis-plugin-dev/elements.md"));
    assert.ok(files.has("skills/molis-plugin-dev/ui.md"));
    assert.ok(files.has("skills/molis-plugin-dev/examples.md"));
    assert.ok(files.has("skills/molis-plugin-dev/host.md"));
    assert.ok(files.has("skills/molis-plugin-dev/authoring.md"));
    assert.ok(files.has("skills/molis-plugin-dev/integrations.md"));
    // QRF-08: follow the shipped author's guide offline. For optional source references,
    // check the original tracked target and anchor at the exact commit linked by the packager.
    const archiveRoot = path.join(extracted, "package");
    const blob = `https://github.com/molis-ai/molis-work/blob/${revision}/`;
    const tree = `https://github.com/molis-ai/molis-work/tree/${revision}/`;
    const paths = fileIndex([...files]);
    for (const name of files) {
      if (!name.startsWith("skills/molis-plugin-dev/") || !name.endsWith(".md")) continue;
      const text = await readFile(path.join(archiveRoot, name), "utf8");
      for (const { target } of markdownLinks(readMarkdown(text).prose)) {
        const [destination = "", fragment] = target.split("#");
        if (destination.startsWith(blob) || destination.startsWith(tree)) {
          const sourcePath = decodeURIComponent(destination.replace(blob, "").replace(tree, ""));
          const object = `${revision}:${sourcePath}`;
          const type = (await exec("git", ["cat-file", "-t", object], { cwd: source })).stdout.trim();
          assert.equal(type, destination.startsWith(tree) ? "tree" : "blob", `${name} → ${target}`);
          if (fragment && sourcePath.endsWith(".md")) {
            const { stdout: committed } = await exec("git", ["show", object], { cwd: source, maxBuffer: 8 * 1024 * 1024 });
            assert.ok(headingAnchors(committed).has(decodeURIComponent(fragment)), `${name} → ${target}`);
          }
          continue;
        }
        if (/^[a-z]+:/iu.test(destination)) {
          if (destination.startsWith("https://github.com/molis-ai/molis-work/")) {
            assert.doesNotMatch(destination, /\/(?:blob|tree)\//u, `${name} must link to the source revision of this archive: ${target}`);
          }
          continue;
        }
        const relative = destination ? path.posix.normalize(path.posix.join(path.posix.dirname(name), destination)) : name;
        assert.ok(paths.has(relative), `${name} → ${target}`);
        const filename = path.join(archiveRoot, relative);
        await stat(filename);
        if (fragment && filename.endsWith(".md")) {
          assert.ok(headingAnchors(await readFile(filename, "utf8")).has(decodeURIComponent(fragment)), `${name} → ${target}`);
        }
      }
    }
    assert.ok(files.has("vendor/search-evidence-layer/sbom.cdx.json"));
    assert.ok(files.has("vendor/prologue-sdk/README.md"));
    assert.ok(files.has("node_modules/@prologue/sdk/package.json"));
    assert.ok(packed.bundled.includes("@prologue/sdk"));
    assert.equal(packed.bundled.includes("@larksuiteoapi/lark-mcp"), false);
    assert.equal([...files].some(file => file.startsWith("node_modules/@larksuiteoapi/")), false);
    assert.equal([...files].some(file => file.startsWith("vendor/prologue-sdk/") && file.endsWith(".tgz")), false);
    const desktopPrefix = "node_modules/@molis-ai/molis-work-app-desktop/";
    assert.ok(files.has(`${desktopPrefix}dist/index.js`));
    for (const file of files) {
      assert.doesNotMatch(file, /\.node$|spawn-helper$|node_modules\/(?:better-sqlite3|node-pty)\//);
      if (file === desktopPrefix.slice(0, -1) || file.startsWith(desktopPrefix)) {
        assert.ok(
          file === `${desktopPrefix}package.json`
            || file === `${desktopPrefix}README.md`
            || file === `${desktopPrefix}LICENSE`
            || file.startsWith(`${desktopPrefix}dist/`),
          file,
        );
      }
    }
    for (const name of packed.bundled) {
      const metadata = JSON.parse(await readFile(path.join(output, "node_modules", name, "package.json"), "utf8"));
      if (name.startsWith("@molis-ai/molis-work-")) {
        assert.equal(metadata.license, "SEE LICENSE IN LICENSE", name);
        assert.equal(await packedLicense(`node_modules/${name}/`), license, name);
      }
      for (const spec of Object.values({ ...metadata.dependencies, ...metadata.optionalDependencies })) {
        assert.doesNotMatch(String(spec), /^(workspace|file):/);
      }
    }
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

// The archive test above verifies what ships. The 2026-10-10 decision also requires consumer disclosure and an
// actionable release check. Reviewers judge the explanation and revisit the decision if its premises change.
test("npm connector disclosures identify the pinned dependency and risks in both guides and the release checklist", async () => {
  const text = (file: string) => readFile(path.join(process.cwd(), file), "utf8");
  const dependency = "@larksuiteoapi/lark-mcp";
  const pinned = (JSON.parse(await text("horizontal/connectors/package.json")) as { dependencies: Record<string, string> }).dependencies[dependency];
  assert.ok(pinned && /^\d+\.\d+\.\d+$/.test(pinned));
  const published = async (file: string) => readMarkdown((await text(file)).replace(/<!--[\s\S]*?-->/gu, "")).lines.join("\n");
  const risks = [dependency, "GHSA-c475-qrg2-pj4r", "basic-ftp", "keytar", "lark-mcp-nodejs", "overrides", "bundledDependencies"];
  const state = ["encryption-key", "Application Support/lark-mcp-nodejs", "Logs/lark-mcp-nodejs", "MOLIS_WORK_HOME"];
  const guides = ["docs/installation.md", "docs/installation.en.md"];
  for (const file of guides) {
    const notes = await published(file);
    for (const fact of [...risks, ...state, pinned, "pac+ftp://"]) assert.ok(notes.includes(fact), `${file} must disclose ${fact}`);
    const links = markdownLinks(readMarkdown(notes).prose).map(({ target }) => path.posix.join(path.posix.dirname(file), target.split("#")[0]!));
    for (const target of ["docs/system/HOME-DATA.md", "docs/releases/CHECKLIST.md"]) assert.ok(links.includes(target), `${file} links to ${target}`);
  }
  const home = await published("docs/system/HOME-DATA.md");
  for (const fact of [...state, dependency, "keytar", "--purge-user-data"]) assert.ok(home.includes(fact), `Home and uninstall inventory must cover ${fact}`);
  const checklist = await published("docs/releases/CHECKLIST.md");
  // One review item may span multiple lines. Headings, surrounding tasks, and prose in any language can move.
  const tasks = checklist.split(/(?=^[ \t]*[-*+]\s+\[[ xX]\]\s|^#{1,6}\s)/mu).filter(item => /^\s*[-*+]\s+\[ \]\s/u.test(item));
  const required = [...risks, ...guides, `npm view ${dependency} version`];
  assert.ok(tasks.some(item => required.every(fact => item.includes(fact))), "an open npm release check must cover both risks, the two guides and the registry version check");
});
