import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { buildDraft, PLUGIN_STUDIO_HOME_TABLES, StudioDrafts } from "@molis-ai/molis-work-plugin-studio";

// The Host registers these at load (apps/local-host/src/home-stores.ts); this file opens bare Homes, so it registers them itself.
registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);

// S-studio-build-contained (C-03): a draft builds from a copy the Host takes without following links, into a directory only the Host
// owns; nothing outside the draft's real directory is read — not by a link, an import, esbuild's own tsconfig.json or package.json
// lookups, nor a file swapped for a link while the build runs — and FIFOs, sockets and device files are refused before they are opened.
// The drafts' own folders keep the same floor: a link at drafts/ or builds/ is refused, and a draft id becomes a path only as the Host's UUID.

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
    assert.ok(result.errors.some(error => error.text.includes("草稿目录之外")));
    assert.equal(existsSync(join(d.out, "index.js")), false);
  } finally { d.done(); }
});

test("C-03: an absolute import outside the draft is refused", async () => {
  const d = draft(MINIMAL);
  writeFileSync(join(d.base, "outside.js"), "export default 'secret';\n");
  writeFileSync(join(d.root, "src/index.ts"), `import secret from ${JSON.stringify(join(d.base, "outside.js"))};\nexport const s = secret;\n`);
  try {
    const result = await buildDraft({ root: d.root, out: d.out });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.text.includes("草稿目录之外")));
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
  // Each of these would fail the build with its content echoed back if esbuild read it.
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
      for (const file of ["index.js", "locales/en.json"]) {
        if (existsSync(join(out, file))) assert.equal(readFileSync(join(out, file), "utf8").includes("SECRET"), false, file);
      }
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

test("C-03: a link at drafts/ or builds/ inside the Studio's owner folder is refused, and nothing outside is written or deleted", async () => {
  for (const which of ["drafts", "builds"]) {
    const home = mkdtempSync(join(tmpdir(), "molis-work-studio-home-"));
    const partition = join(realpathSync(home), "personal-space"), outside = join(realpathSync(home), "outside");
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
  const partition = join(realpathSync(home), "personal-space");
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
