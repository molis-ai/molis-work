import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { bundlePluginEntry, importRefusal } from "@molis-ai/molis-work-plugin-cli/bundle";
import { buildDraft, PLUGIN_STUDIO_HOME_TABLES, StudioDrafts } from "@molis-ai/molis-work-plugin-studio";

// The Host registers these at load (apps/local-host/src/home-stores.ts); this file opens bare Homes, so it registers them itself.
registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);

// S-studio-build-contained (C-03): a draft builds from a copy the Host takes without following links, into a directory only the Host
// owns; nothing outside the draft's real directory is read — not by a link, an import, esbuild's own tsconfig.json or package.json
// lookups, nor a file swapped for a link while the build runs — and FIFOs, sockets and device files are refused before they are opened.
// The drafts' own folders keep the same floor: a link at drafts/, builds/ or kept/ is refused, and a draft id becomes a path only as the Host's UUID.

function draft(files: Record<string, string>) {
  const base = mkdtempSync(join(tmpdir(), "molis-work-studio-build-"));
  const root = join(base, "draft"), out = join(base, "out");
  for (const [path, content] of Object.entries(files)) { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), content); }
  return { base, root, out, done: () => rmSync(base, { recursive: true, force: true }) };
}
const MINIMAL = {
  "manifest.json": JSON.stringify({ plugin_uuid: "00000000-0000-4000-8000-000000000001", name: "Sample" }),
  "src/index.ts": "export const ready: boolean = true;\n",
  "locales/en.json": "{}",
};

test("C-03: a link inside the draft that stays inside it is allowed", async () => {
  const d = draft({ ...MINIMAL, "src/shared.ts": "export const s = 1;\n", "src/index.ts": "import { s } from './linked.js';\nexport const v = s;\n" });
  symlinkSync(join(d.root, "src/shared.ts"), join(d.root, "src/linked.ts"));
  try {
    const result = await buildDraft({ root: d.root, out: d.out });
    assert.deepEqual(result.errors, []);
  } finally { d.done(); }
});

test("C-03: an import that climbs out of the draft with ../ is refused", async () => {
  const d = draft({ ...MINIMAL, "src/index.ts": "import secret from '../../outside.js';\nexport const s = secret;\n" });
  writeFileSync(join(d.base, "outside.js"), "export default 'secret';\n");
  try {
    const result = await buildDraft({ root: d.root, out: d.out });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.code === "import_outside_draft"));
    assert.equal(existsSync(join(d.out, "index.mjs")), false);
  } finally { d.done(); }
});

test("C-03: an absolute import outside the draft is refused", async () => {
  const d = draft(MINIMAL);
  writeFileSync(join(d.base, "outside.js"), "export default 'secret';\n");
  writeFileSync(join(d.root, "src/index.ts"), `import secret from ${JSON.stringify(join(d.base, "outside.js"))};\nexport const s = secret;\n`);
  try {
    const result = await buildDraft({ root: d.root, out: d.out });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.code === "import_outside_draft"));
  } finally { d.done(); }
});

test("C-03: a symbolic link in the draft that points outside it is refused", async () => {
  const d = draft(MINIMAL);
  writeFileSync(join(d.base, "outside.ts"), "export const s = 'secret';\n");
  symlinkSync(join(d.base, "outside.ts"), join(d.root, "src/linked.ts"));
  try {
    await assert.rejects(buildDraft({ root: d.root, out: d.out }), (error: { code?: string }) => error.code === "plugin_builder.build_path_escape");
  } finally { d.done(); }
});

test("C-03: a hard link in the draft is refused", async () => {
  const d = draft(MINIMAL);
  writeFileSync(join(d.base, "outside.ts"), "export const s = 'secret';\n");
  linkSync(join(d.base, "outside.ts"), join(d.root, "src/linked.ts"));
  try {
    await assert.rejects(buildDraft({ root: d.root, out: d.out }), (error: { code?: string }) => error.code === "plugin_builder.build_path_escape");
  } finally { d.done(); }
});

test("C-03: esbuild reads no tsconfig.json — not the draft's, not what it extends, not a parent's — and no parent package.json", async () => {
  const d = draft({ ...MINIMAL });
  // Each of these would fail the build with its content echoed back if esbuild read it. This guards building in the Host's copy with the
  // fixed tsconfig: bundling the draft in place turns it red (the parent package.json), and so does dropping `tsconfigRaw` (the extends).
  writeFileSync(join(d.base, "outside.json"), "{SECRET");
  writeFileSync(join(d.base, "tsconfig.json"), "{SECRET");
  writeFileSync(join(d.base, "package.json"), "{SECRET");
  writeFileSync(join(d.root, "tsconfig.json"), JSON.stringify({ extends: join(d.base, "outside.json") }));
  try {
    const result = await buildDraft({ root: d.root, out: d.out });
    assert.deepEqual(result.errors, []);
    assert.equal(result.ok, true);
    assert.ok(result.warnings.some(warning => warning.file === "tsconfig.json"));
    assert.equal(JSON.stringify(result).includes("SECRET"), false);
  } finally { d.done(); }
});

test("C-03: the build reads a copy taken without following links, so a file swapped for an outside link mid-build is never read", async () => {
  const d = draft({ ...MINIMAL, "src/index.ts": "import { s } from './swapped.js';\nexport const v = s;\n", "src/swapped.ts": "export const s = 'inside';\n" });
  writeFileSync(join(d.base, "outside.ts"), "export const s = 'SECRET';\n");
  writeFileSync(join(d.base, "outside.json"), JSON.stringify({ SECRET: true }));
  // Each file flips between its own content and a link out of the draft; both are prepared outside, then renamed over it in one step.
  const flipping = [["src/swapped.ts", "export const s = 'inside';\n", "outside.ts"], ["locales/en.json", "{}", "outside.json"]] as const;
  let running = true;
  const swap = async () => {
    for (let flip = 0; running; flip++) {
      for (const [path, content, outside] of flipping) {
        const staged = join(d.base, "staged");
        rmSync(staged, { force: true });
        if (flip % 2) symlinkSync(join(d.base, outside), staged); else writeFileSync(staged, content);
        renameSync(staged, join(d.root, path));
      }
      await new Promise(done => setImmediate(done));
    }
  };
  const swapping = swap();
  try {
    for (let round = 0; round < 60; round++) {
      const out = join(d.base, `out-${round}`);
      await buildDraft({ root: d.root, out }).catch((error: { code?: string }) => assert.equal(error.code, "plugin_builder.build_path_escape"));
      for (const file of ["index.mjs", "locales/en.json"]) {
        if (existsSync(join(out, file))) assert.equal(readFileSync(join(out, file), "utf8").includes("SECRET"), false, file);
      }
    }
  } finally { running = false; await swapping; d.done(); }
});

test("C-03: a directory on the path swapped for an outside link mid-build never leads the copy outside", async () => {
  // Linux pins each directory and opens a subdirectory through its parent's descriptor; darwin refuses a link anywhere on a file's path.
  // `src/a` flips between the draft's own directory and a link to a look-alike tree outside, while the copy walks down a/b/c/d. Had a
  // subdirectory been opened by its path from the draft, a swap of `a` after `a` was listed would carry the copy into the outside tree.
  const nested = "a/b/c/d";
  const files: Record<string, string> = { ...MINIMAL, "src/index.ts": `import { s } from './${nested}/value.js';\nexport const v = s;\n` };
  for (let depth = 1; depth <= 4; depth++) {
    const dir = nested.split("/").slice(0, depth).join("/");
    for (let i = 0; i < 8; i++) files[`src/${dir}/f${i}.ts`] = "export {};\n";
  }
  files[`src/${nested}/value.ts`] = "export const s = 'inside';\n";
  const d = draft(files);
  for (const [path, content] of Object.entries(files)) {
    if (!path.startsWith("src/a/")) continue;
    mkdirSync(join(d.base, "outside", path.slice("src/".length), ".."), { recursive: true });
    writeFileSync(join(d.base, "outside", path.slice("src/".length)), content.replace("inside", "SECRET"));
  }
  const live = join(d.root, "src/a"), held = join(d.base, "held-a");
  let running = true;
  const swap = async () => {
    for (let flip = 1; running; flip++) {
      if (flip % 2) {
        renameSync(live, held);
        symlinkSync(join(d.base, "outside/a"), live);
      } else {
        rmSync(live);
        renameSync(held, live);
      }
      await new Promise(done => setImmediate(done));
    }
    if (existsSync(held)) { rmSync(live); renameSync(held, live); }
  };
  const swapping = swap();
  try {
    for (let round = 0; round < 60; round++) {
      const out = join(d.base, `out-${round}`);
      await buildDraft({ root: d.root, out }).catch((error: { code?: string }) =>
        assert.match(error.code ?? "", /^plugin_builder\.build_(path_escape|draft_changed)$/));
      if (existsSync(join(out, "index.mjs"))) assert.equal(readFileSync(join(out, "index.mjs"), "utf8").includes("SECRET"), false);
    }
  } finally { running = false; await swapping; d.done(); }
});

test("C-03: a FIFO or a socket in the draft is refused before it is opened", async () => {
  const fifo = draft(MINIMAL);
  execFileSync("mkfifo", [join(fifo.root, "src/pipe")]);
  const socket = draft(MINIMAL);
  const server = createServer();
  await new Promise<void>(done => server.listen(join(socket.root, "s.sock"), done));
  try {
    await assert.rejects(buildDraft({ root: fifo.root, out: fifo.out }), (error: { code?: string; details?: { path?: string } }) =>
      error.code === "plugin_builder.build_path_escape" && error.details?.path === "src/pipe");
    await assert.rejects(buildDraft({ root: socket.root, out: socket.out }), (error: { code?: string; details?: { path?: string } }) =>
      error.code === "plugin_builder.build_path_escape" && error.details?.path === "s.sock");
  } finally { await new Promise(done => server.close(done)); fifo.done(); socket.done(); }
});

test("C-03: the build output may not sit inside the draft", async () => {
  const d = draft(MINIMAL);
  try {
    await assert.rejects(buildDraft({ root: d.root, out: join(d.root, "dist") }), (error: { code?: string }) => error.code === "plugin_builder.build_path_escape");
    assert.equal(existsSync(join(d.root, "dist")), false);
  } finally { d.done(); }
});

test("C-03: a link at drafts/, builds/ or kept/ inside the Studio's owner folder is refused, and nothing outside is written or deleted", async () => {
  for (const which of ["drafts", "builds", "kept"]) {
    const home = mkdtempSync(join(tmpdir(), "molis-work-studio-home-"));
    const partition = join(realpathSync(home), "projects", "personal"), outside = join(realpathSync(home), "outside");
    try {
      const drafts = new StudioDrafts(home, () => partition);
      const { build_uuid } = await drafts.create("Counter");
      mkdirSync(join(outside, build_uuid), { recursive: true });
      writeFileSync(join(outside, build_uuid, "keep"), "x");
      const owner = join(partition, "plugin-files", "plugin-studio");
      rmSync(join(owner, which), { recursive: true, force: true });
      symlinkSync(outside, join(owner, which));
      await assert.rejects(drafts.build(build_uuid), (error: { code?: string }) => error.code === "plugin_builder.build_path_escape");
      await assert.rejects(drafts.remove(build_uuid), (error: { code?: string }) => error.code === "plugin_builder.build_path_escape");
      await assert.rejects(drafts.create("Other"), (error: { code?: string }) => error.code === "plugin_builder.build_path_escape");
      assert.equal(readFileSync(join(outside, build_uuid, "keep"), "utf8"), "x");
    } finally { rmSync(home, { recursive: true, force: true }); }
  }
});

test("C-03: a draft id that is not the Host's UUID never becomes a path", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-studio-home-"));
  const partition = join(realpathSync(home), "projects", "personal");
  mkdirSync(join(partition, "plugin-files", "plugin-studio", "keep"), { recursive: true });
  try {
    const drafts = new StudioDrafts(home, () => partition);
    for (const id of ["..", "../keep", "../../..", "/etc"]) {
      await assert.rejects(drafts.build(id), (error: { code?: string }) => error.code === "plugin_builder.draft_missing");
      assert.deepEqual(await drafts.remove(id), { removed: false });
    }
    assert.equal(existsSync(join(partition, "plugin-files", "plugin-studio", "keep")), true);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("C-03: the build output may not contain the draft either", async () => {
  const d = draft(MINIMAL);
  try {
    await assert.rejects(buildDraft({ root: d.root, out: d.base }), (error: { code?: string }) => error.code === "plugin_builder.build_path_escape");
    assert.equal(existsSync(join(d.root, "manifest.json")), true);
  } finally { d.done(); }
});

test("C-03: a link in the draft to a directory outside it is refused", async () => {
  const d = draft({ ...MINIMAL, "src/index.ts": "import { s } from './lib/secret.js';\nexport const v = s;\n" });
  mkdirSync(join(d.base, "outside-dir"));
  writeFileSync(join(d.base, "outside-dir/secret.ts"), "export const s = 'SECRET';\n");
  symlinkSync(join(d.base, "outside-dir"), join(d.root, "src/lib"));
  try {
    await assert.rejects(buildDraft({ root: d.root, out: d.out }), (error: { code?: string; details?: { path?: string } }) =>
      error.code === "plugin_builder.build_path_escape" && error.details?.path === "src/lib");
    assert.equal(existsSync(join(d.out, "index.mjs")), false);
  } finally { d.done(); }
});

test("C-03 X-3: a linked prompts/ or locales/ folder that leads outside the draft is refused, and nothing under it reaches the package", async () => {
  for (const folder of ["prompts", "locales"]) {
    const d = draft({ "manifest.json": MINIMAL["manifest.json"], "src/index.ts": MINIMAL["src/index.ts"] });
    mkdirSync(join(d.base, "outside-dir"));
    writeFileSync(join(d.base, "outside-dir/secret.md"), "SECRET\n");
    writeFileSync(join(d.base, "outside-dir/secret.json"), "{\"SECRET\": true}\n");
    symlinkSync(join(d.base, "outside-dir"), join(d.root, folder));
    try {
      await assert.rejects(buildDraft({ root: d.root, out: d.out }), (error: { code?: string; details?: { path?: string } }) =>
        error.code === "plugin_builder.build_path_escape" && error.details?.path === folder, folder);
      for (const name of ["secret.md", "secret.json"]) assert.equal(existsSync(join(d.out, folder, name)), false, `${folder}/${name}`);
    } finally { d.done(); }
  }
});

test("C-03: a link that climbs out through another link and .. never reaches the outside file", async () => {
  // `here` points at the draft itself; `src/esc.ts` -> `../here/../outside.ts` reads as inside, but the system walks it through `here` and
  // up out of the draft. The copy rewrites every link as the path it reads as, so in the copy it names a file the copy does not have.
  const d = draft({ ...MINIMAL, "src/index.ts": "import { s } from './esc.js';\nexport const v = s;\n" });
  writeFileSync(join(d.base, "outside.ts"), "export const s = 'SECRET';\n");
  symlinkSync(".", join(d.root, "here"));
  symlinkSync("../here/../outside.ts", join(d.root, "src/esc.ts"));
  try {
    const result = await buildDraft({ root: d.root, out: d.out });
    assert.equal(result.ok, false);
    assert.equal(existsSync(join(d.out, "index.mjs")), false);
    assert.equal(JSON.stringify(result).includes("SECRET"), false);
  } finally { d.done(); }
});

test("C-03: a path esbuild would open somewhere else than it says reads nothing outside the draft", async () => {
  // Yarn's virtual paths: `__virtual__/<any>/<n>/…` is the folder n levels up. The build works in a copy of its own, in the system's temporary folder.
  const levels = join(realpathSync(tmpdir()), "molis-work-studio-build-x", "draft", "src").split("/").length - 1;
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "outside-"))), secret = join(outside, "secret.env");
  writeFileSync(secret, "OUTSIDE_SECRET");
  try {
    for (const word of ["__virtual__", "$$virtual"]) for (const decoy of [false, true]) {
      const path = `${word}/any/${levels}${secret}`;
      const d = draft({ ...MINIMAL, "src/index.ts": `import held from "./${path}" with { type: "text" };\nexport default held;\n`, ...(decoy ? { [`src/${path}`]: "THE_DRAFTS_OWN" } : {}) });
      try {
        const result = await buildDraft({ root: d.root, out: d.out }), code = result.ok ? readFileSync(join(d.out, "index.mjs"), "utf8") : "";
        assert.ok(!code.includes("OUTSIDE_SECRET") && !JSON.stringify(result).includes("OUTSIDE_SECRET"), `${word} ${decoy}`);
        if (decoy) assert.ok(code.includes("THE_DRAFTS_OWN"), "what the draft has there is its own");
        else assert.deepEqual(result.errors.map(error => error.code), ["import_outside_draft"]);
      } finally { d.done(); }
    }
  } finally { rmSync(outside, { recursive: true, force: true }); }
});

test("C-03: an import with a variable in it reaches the draft's own files only, whatever they are linked to or read as", async () => {
  // esbuild takes such an import as every file it could mean, and opens them without asking.
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "outside-")));
  for (const name of ["key.json", ".env", "id_rsa"]) writeFileSync(join(outside, name), JSON.stringify("OUTSIDE_SECRET"));
  try {
    for (const [name, source] of Object.entries({
      "import()": (to: string) => `export const read = (name: string) => import(\`${to}/\${name}.json\`);\n`,
      "require()": (to: string) => `export const read = (name: string) => require("${to}/" + name + ".json");\n`,
      "as text": (to: string) => `export const read = (name: string) => import(\`${to}/\${name}\`, { with: { type: "text" } });\n`,
    })) for (const linked of [false, true]) {
      const d = draft({ ...MINIMAL, "src/index.ts": source(linked ? "./linked" : `../${"../".repeat(20)}${outside.slice(1)}`) });
      try {
        if (linked) symlinkSync(outside, join(d.root, "src/linked"));
        // As the command line packs a project where it is; the Studio's copy of a draft refuses a link that leads out before it comes to this.
        const { code, problems, warnings } = await bundlePluginEntry(d.root, "src/index.ts", "node"), said = JSON.stringify([problems, warnings]);
        assert.ok(!Buffer.from(code ?? []).toString().includes("OUTSIDE_SECRET") && !said.includes("OUTSIDE_SECRET"), `${name} linked=${linked}`);
        assert.ok(problems.some(problem => problem.code === "import_outside_draft"), said);
        assert.ok(!said.includes(outside), "nor is it said where that is");
      } finally { d.done(); }
    }
    const own = draft({ ...MINIMAL, "src/index.ts": "export const read = (name: string) => import(`./parts/${name}.json`);\n", "src/parts/one.json": JSON.stringify("THE_DRAFTS_OWN") });
    try {
      const result = await buildDraft({ root: own.root, out: own.out });
      assert.ok(result.ok && readFileSync(join(own.out, "index.mjs"), "utf8").includes("THE_DRAFTS_OWN"), JSON.stringify(result));
    } finally { own.done(); }
  } finally { rmSync(outside, { recursive: true, force: true }); }
});

test("C-03: a platform package's file may import only the platform packages", () => {
  const draftRoot = "/home/person/draft", sdk = "/opt/studio/node_modules/sdk", contracts = "/opt/studio/node_modules/contracts";
  const rule = (importer: string, target: string) => importRefusal({ draft: draftRoot, platforms: [sdk, contracts], importer, target });
  assert.equal(rule(join(sdk, "dist/index.js"), join(contracts, "dist/actions.js")), undefined);
  assert.equal(rule(join(sdk, "dist/index.js"), join(sdk, "dist/ui.js")), undefined);
  assert.equal(rule(join(sdk, "dist/index.js"), "/opt/studio/node_modules/other/index.js"), "import_outside_platform");
  assert.equal(rule(join(sdk, "dist/index.js"), join(draftRoot, "src/index.ts")), "import_outside_platform");
  // A draft's file reaches a platform package by its name only; a path into it is outside the draft.
  assert.equal(rule(join(draftRoot, "src/index.ts"), join(sdk, "dist/index.js")), "import_outside_draft");
  assert.equal(rule(join(draftRoot, "src/index.ts"), join(draftRoot, "src/shared.ts")), undefined);
});

test("C-03: a draft cannot stand in for a platform package, nor reach past its exports", async () => {
  const d = draft({ ...MINIMAL,
    "src/index.ts": "import { createActionDefinition } from '@molis-ai/molis-work-plugin-sdk';\nexport const v = typeof createActionDefinition;\n",
    "node_modules/@molis-ai/molis-work-plugin-sdk/package.json": JSON.stringify({ name: "@molis-ai/molis-work-plugin-sdk", main: "index.js" }),
    "node_modules/@molis-ai/molis-work-plugin-sdk/index.js": "export const createActionDefinition = 'FAKE';\n" });
  const climbing = draft({ ...MINIMAL, "src/index.ts": "import x from '@molis-ai/molis-work-plugin-sdk/../../../../outside.js';\nexport const v = x;\n" });
  try {
    const result = await buildDraft({ root: d.root, out: d.out });
    assert.equal(result.ok, true);
    assert.equal(readFileSync(join(d.out, "index.mjs"), "utf8").includes("FAKE"), false);
    const refused = await buildDraft({ root: climbing.root, out: climbing.out });
    assert.equal(refused.ok, false);
    assert.ok(refused.errors.some(error => error.code === "platform_import_unresolved"));
  } finally { d.done(); climbing.done(); }
});

test("C-03: no message or refusal carries an absolute path, even when the draft changes mid-build", async () => {
  const d = draft({ ...MINIMAL, "src/index.ts": "export const v = 1;\n" });
  // An absolute import naming the draft's own (missing) file: refused, and named inside the draft.
  writeFileSync(join(d.root, "src/index.ts"), `import x from ${JSON.stringify(join(d.root, "src/missing.js"))};\nexport const v = x;\n`);
  const absolute = [d.base, realpathSync(d.base), tmpdir(), realpathSync(tmpdir())];
  const leaks = (text: string) => absolute.filter(path => text.includes(path));
  try {
    const result = await buildDraft({ root: d.root, out: d.out });
    assert.equal(result.ok, false);
    assert.deepEqual(leaks(JSON.stringify(result)), []);
    assert.deepEqual(leaks(readFileSync(join(d.out, "build-result.json"), "utf8")), []);
    // Files appear and vanish while the copy is taken.
    writeFileSync(join(d.root, "src/index.ts"), "export const v = 1;\n");
    let running = true;
    const churn = (async () => {
      for (let round = 0; running; round++) {
        const dir = join(d.root, "src/churn");
        rmSync(dir, { recursive: true, force: true });
        if (round % 2) { mkdirSync(dir); for (let i = 0; i < 20; i++) writeFileSync(join(dir, `f${i}.ts`), "export {};\n"); }
        await new Promise(done => setImmediate(done));
      }
    })();
    try {
      for (let round = 0; round < 40; round++) {
        const out = join(d.base, `churn-out-${round}`);
        const text = await buildDraft({ root: d.root, out }).then(value => JSON.stringify(value),
          (error: { code?: string; message?: string; details?: unknown }) => {
            assert.match(error.code ?? "", /^plugin_builder\.build_(draft_changed|path_escape)$/);
            return JSON.stringify({ message: error.message, details: error.details });
          });
        assert.deepEqual(leaks(text), [], text);
      }
    } finally { running = false; await churn; }
  } finally { d.done(); }
});

test("C-03: dynamic glob outside draft leaks no filenames, file count, or directory-existence oracle", async () => {
  const outsideBase = realpathSync(mkdtempSync(join(tmpdir(), "outside-glob-oracle-")));
  const nonempty = join(outsideBase, "nonempty"), empty = join(outsideBase, "empty"), missing = join(outsideBase, "missing");
  const secretNames = ["id_ed25519_prod.pem", "creds_alpha.env", "vault_beta.json"];
  mkdirSync(nonempty);
  mkdirSync(empty);
  for (const name of secretNames) writeFileSync(join(nonempty, name), "OUTSIDE_SECRET");
  try {
    const up = `../${"../".repeat(20)}`;
    for (const [kind, makeSource] of [
      ["import()", (to: string) => `export const read = (x: string) => import(\`${to}/\${x}\`);\n`],
      ["require()", (to: string) => `export const read = (x: string) => require("${to}/" + x);\n`],
    ] as const) {
      const studioResults: Array<{ ok: boolean; errors: unknown[] }> = [];
      const cliResults: Array<{ code: Uint8Array | null; problems: unknown[] }> = [];
      for (const dir of [nonempty, empty, missing]) {
        const d = draft({ ...MINIMAL, "src/index.ts": makeSource(`${up}${dir.slice(1)}`) });
        try {
          const studio = await buildDraft({ root: d.root, out: d.out });
          const studioSerialized = JSON.stringify(studio) + readFileSync(join(d.out, "build-result.json"), "utf8");
          assert.equal(studio.ok, false, `${kind} studio ${dir}`);
          assert.equal(studio.errors.length, 1, `${kind} must fold into 1 error: ${studioSerialized}`);
          assert.equal(studio.errors[0]!.code, "import_outside_draft");
          for (const forbidden of [...secretNames, outsideBase, "nonempty", "empty", "missing"]) {
            assert.equal(studioSerialized.includes(forbidden), false, `${kind} leaked ${forbidden}: ${studioSerialized}`);
          }
          studioResults.push({ ok: studio.ok, errors: studio.errors });

          const cli = await bundlePluginEntry(d.root, "src/index.ts", "node");
          const cliSerialized = JSON.stringify(cli);
          assert.equal(cli.code, null, `${kind} cli ${dir}`);
          assert.equal(cli.problems.length, 1, `${kind} cli must fold into 1 problem: ${cliSerialized}`);
          assert.equal(cli.problems[0]!.code, "import_outside_draft");
          for (const forbidden of [...secretNames, outsideBase, "nonempty", "empty", "missing"]) {
            assert.equal(cliSerialized.includes(forbidden), false, `${kind} cli leaked ${forbidden}: ${cliSerialized}`);
          }
          cliResults.push({ code: cli.code, problems: [...cli.problems] });
        } finally { d.done(); }
      }
      assert.deepEqual(studioResults[0], studioResults[1], `${kind} studio nonempty vs empty must be indistinguishable`);
      assert.deepEqual(studioResults[0], studioResults[2], `${kind} studio nonempty vs missing must be indistinguishable`);
      assert.deepEqual(cliResults[0], cliResults[1], `${kind} cli nonempty vs empty must be indistinguishable`);
      assert.deepEqual(cliResults[0], cliResults[2], `${kind} cli nonempty vs missing must be indistinguishable`);
    }
  } finally { rmSync(outsideBase, { recursive: true, force: true }); }
});

test("C-03: package.json resolution fields escaping draft root fail identically whether the outside file exists or not", async () => {
  const outsideBase = realpathSync(mkdtempSync(join(tmpdir(), "outside-pkg-oracle-")));
  const existsFile = join(outsideBase, "existing_secret.js");
  const missingFile = join(outsideBase, "missing_secret.js");
  writeFileSync(existsFile, "export default 'OUTSIDE_SECRET';\n");
  try {
    const up = `../${"../".repeat(20)}`;
    const vectors: Array<{ name: string; files: (target: string) => Record<string, string> }> = [
      {
        name: "node_modules main",
        files: target => ({
          ...MINIMAL,
          "src/index.ts": "import x from 'probe';\nexport default x;\n",
          "node_modules/probe/package.json": JSON.stringify({ name: "probe", main: target }),
        }),
      },
      {
        name: "node_modules module",
        files: target => ({
          ...MINIMAL,
          "src/index.ts": "import x from 'probe';\nexport default x;\n",
          "node_modules/probe/package.json": JSON.stringify({ name: "probe", module: target }),
        }),
      },
      {
        name: "root browser map",
        files: target => ({
          ...MINIMAL,
          "package.json": JSON.stringify({ name: "draft", browser: { "./src/a.js": target } }),
          "src/a.js": "export default 'inside';\n",
          "src/client.ts": "import x from './a.js';\nconsole.log(x);\n",
        }),
      },
      {
        name: "node_modules exports",
        files: target => ({
          ...MINIMAL,
          "src/index.ts": "import x from 'probe';\nexport default x;\n",
          "node_modules/probe/package.json": JSON.stringify({ name: "probe", exports: { ".": target } }),
        }),
      },
      {
        name: "root imports",
        files: target => ({
          ...MINIMAL,
          "package.json": JSON.stringify({ name: "draft", imports: { "#secret": target } }),
          "src/index.ts": "import x from '#secret';\nexport default x;\n",
        }),
      },
    ];
    for (const vector of vectors) {
      for (const [mode, toTarget] of [["absolute", (p: string) => p], ["relative", (p: string) => `${up}${p.slice(1)}`]] as const) {
        const pair: Array<{ ok: boolean; errors: unknown[] }> = [];
        for (const candidate of [existsFile, missingFile]) {
          const d = draft(vector.files(toTarget(candidate)));
          try {
            const result = await buildDraft({ root: d.root, out: d.out });
            const serialized = JSON.stringify(result);
            assert.equal(result.ok, false, `${vector.name} (${mode}) must fail`);
            assert.ok(result.errors.some(error => error.code === "import_outside_draft"), `${vector.name} (${mode}): ${serialized}`);
            assert.equal(serialized.includes("OUTSIDE_SECRET"), false);
            assert.equal(serialized.includes("existing_secret"), false);
            assert.equal(serialized.includes("missing_secret"), false);
            assert.equal(serialized.includes(outsideBase), false);
            pair.push({ ok: result.ok, errors: result.errors });
          } finally { d.done(); }
        }
        assert.deepEqual(pair[0], pair[1], `${vector.name} (${mode}) must not distinguish existing vs missing host files`);
      }
    }

    // Bare package subpath traversal (`probe/../../../../...`) and escaping relative symlinks must also fail identically without probing outside files.
    const traversalPair: Array<{ ok: boolean; errors: unknown[] }> = [];
    for (const candidate of [existsFile, missingFile]) {
      const d = draft({
        ...MINIMAL,
        "src/index.ts": `import x from ${JSON.stringify(`probe/${up}${candidate.slice(1)}`)};\nexport default x;\n`,
        "node_modules/probe/package.json": JSON.stringify({ name: "probe" }),
      });
      try {
        const result = await buildDraft({ root: d.root, out: d.out });
        const serialized = JSON.stringify(result);
        assert.equal(result.ok, false);
        assert.deepEqual(result.errors.map(error => error.code), ["import_outside_draft"], serialized);
        assert.equal(serialized.includes("OUTSIDE_SECRET"), false);
        assert.equal(serialized.includes("existing_secret"), false);
        assert.equal(serialized.includes("missing_secret"), false);
        traversalPair.push({ ok: result.ok, errors: result.errors });
      } finally { d.done(); }
    }
    assert.deepEqual(traversalPair[0], traversalPair[1], "bare package subpath traversal must not distinguish existing vs missing host files");

    const cliLinkPair: Array<{ code: Uint8Array | null; codes: string[] }> = [];
    for (const name of ["existing_secret.js", "missing_secret.js"]) {
      const d = draft({ ...MINIMAL, "src/index.ts": `import x from "./escape_link/${name}";\nexport default x;\n` });
      symlinkSync(outsideBase, join(d.root, "src/escape_link"));
      try {
        const cli = await bundlePluginEntry(d.root, "src/index.ts", "node");
        cliLinkPair.push({ code: cli.code, codes: cli.problems.map(problem => problem.code) });
      } finally { d.done(); }
    }
    assert.deepEqual(cliLinkPair, [{ code: null, codes: ["import_outside_draft"] }, { code: null, codes: ["import_outside_draft"] }]);

    // A legitimate empty internal glob using `..` that stays inside the draft is allowed (not falsely refused as an escape).
    const internalGlob = draft({
      ...MINIMAL,
      "src/index.ts": "export { read } from './sub/reader.js';\n",
      "src/sub/reader.ts": "export const read = (x: string) => import(`../shared/${x}`);\n",
    });
    mkdirSync(join(internalGlob.root, "src/shared"), { recursive: true });
    try {
      const result = await buildDraft({ root: internalGlob.root, out: internalGlob.out });
      assert.equal(result.ok, true, JSON.stringify(result.errors));
      assert.deepEqual(result.errors, []);
    } finally { internalGlob.done(); }
  } finally { rmSync(outsideBase, { recursive: true, force: true }); }
});
