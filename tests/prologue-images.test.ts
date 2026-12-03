import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPrologueImageIntake, takeImagesIn } from "@molis-ai/molis-work-service-agent-host";

const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=", "base64");
const image = (material_id: string) => ({ material_id, title: `${material_id}.png`, media_type: "image/png",
  attachment: { subject: { kind: "conversation_attachment", id: `ca_${"a".repeat(64)}` }, pin: { mode: "current" as const, read_revision: "a".repeat(64) } } });

/** A runtime that records what it was asked to take in, publish, cancel and revoke. */
function fakeRuntime(mediaType = "image/png") {
  const seen = { authorized: [] as string[], published: 0, cancelled: 0, revoked: [] as string[] };
  let next = 0;
  const runtime = {
    workspace: { authorize: async ({ path }: { path: string }) => { seen.authorized.push(path); return { ref: { kind: "authorized-root", id: "root", revision: 1 } }; } },
    beginIntake: () => ({
      add: async () => ({ mediaType, ref: { id: `res-${++next}`, revision: 1 } }),
      publish: async () => { seen.published += 1; },
      cancel: async () => { seen.cancelled += 1; },
    }),
    resources: { revoke: async (ref: { id: string }) => { seen.revoked.push(ref.id); } },
  };
  return { runtime, seen };
}

test("W2-18-PARSE-RESOURCES-01 a Run's pictures are taken in through an emptied private directory and each revoked once the Run lets them go", async () => {
  const home = await mkdtemp(join(tmpdir(), "prologue-images-"));
  try {
    const { runtime, seen } = fakeRuntime();
    const intake = createPrologueImageIntake(runtime as never, join(home, "agent-runtime"));
    const port = { images: intake } as never;
    const taken = await takeImagesIn(port, [image("one"), image("two")], { images: [{ material_id: "one", bytes: pixel }, { material_id: "two", bytes: pixel }] } as never);
    assert.deepEqual(taken.materials.map(item => item.resource.id), ["res-1", "res-2"]);
    assert.equal(seen.published, 2);
    assert.equal(seen.authorized.length, 1, "the intake directory is authorized once");
    assert.deepEqual(await readdir(join(home, "agent-image-intake")), [], "no copy is left in the intake directory, which sits beside the runtime's store");
    taken.release(); taken.release();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(seen.revoked, ["res-1", "res-2"], "each picture is revoked exactly once");
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("a picture whose bytes were not read, or that the runtime does not take as a picture, stops the Run and lets go of what was taken", async () => {
  const home = await mkdtemp(join(tmpdir(), "prologue-images-"));
  try {
    const { runtime, seen } = fakeRuntime();
    const port = { images: createPrologueImageIntake(runtime as never, join(home, "agent-runtime")) } as never;
    await assert.rejects(takeImagesIn(port, [image("one"), image("two")], { images: [{ material_id: "one", bytes: pixel }] } as never), /图片「two\.png」没有读到/);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(seen.revoked, ["res-1"], "the one already taken in is let go");

    const other = fakeRuntime("application/pdf");
    const refusing = { images: createPrologueImageIntake(other.runtime as never, join(home, "agent-runtime")) } as never;
    await assert.rejects(takeImagesIn(refusing, [image("one")], { images: [{ material_id: "one", bytes: pixel }] } as never), /只能带 PNG、JPEG、GIF 或 WebP 图片/);
    assert.equal(other.seen.cancelled, 1);
    assert.equal(other.seen.published, 0);
    await assert.rejects(takeImagesIn({} as never, [image("one")], { images: [{ material_id: "one", bytes: pixel }] } as never), /没有发给模型/);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("an intake directory already there is used only as this user's real directory: a link is refused and tried again next time, a loose one made private, a crash's leftovers cleared", async () => {
  const home = await mkdtemp(join(tmpdir(), "prologue-images-"));
  try {
    const elsewhere = join(home, "elsewhere"), where = join(home, "agent-image-intake");
    await mkdir(elsewhere); await symlink(elsewhere, where);
    const { runtime, seen } = fakeRuntime();
    const port = { images: createPrologueImageIntake(runtime as never, join(home, "agent-runtime")) } as never;
    const one = () => takeImagesIn(port, [image("one")], { images: [{ material_id: "one", bytes: pixel }] } as never);
    await assert.rejects(one(), /图片暂存目录不可用/);
    assert.deepEqual([seen.authorized, seen.published, await readdir(elsewhere)], [[], 0, []], "nothing is authorized or written through the link");

    // The link replaced by a loose directory holding a crash's picture and a file of someone else's: the next picture tries again.
    await rm(where); await mkdir(where); await chmod(where, 0o755);
    const leftover = "0b7f3c2e-1d4a-4b6e-9a8f-2c3d4e5f6a7b.img";
    await writeFile(join(where, leftover), pixel); await writeFile(join(where, "keep.txt"), "x");
    (await one()).release();
    assert.equal((await stat(where)).mode & 0o777, 0o700, "made private again");
    assert.deepEqual(await readdir(where), ["keep.txt"], "only the intake's own leftovers are cleared");
    assert.equal(seen.authorized.length, 1);
  } finally { await rm(home, { recursive: true, force: true }); }
});
