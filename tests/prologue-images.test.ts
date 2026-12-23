import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPrologueImageIntake, takeImagesIn } from "@molis-ai/molis-work-service-agent-host/testing";

const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=", "base64");
/** The most one resource may hold in these runtimes: far above the one-pixel picture. */
const ITEM_MAX = 32 * 1024 * 1024;
const image = (material_id: string) => ({ material_id, title: `${material_id}.png`, media_type: "image/png",
  attachment: { subject: { kind: "conversation_attachment", id: `ca_${"a".repeat(64)}` }, pin: { mode: "current" as const, read_revision: "a".repeat(64) } } });

/** The runtime's two refusals of a picture: the shared pool is full, or the picture is over one resource's size. */
const POOL_FULL = { code: "RESOURCE_CAPACITY_FULL", message: "Publishing this batch would pass the total resource capacity limit." };
const TOO_LARGE = { code: "RESOURCE_LIMIT_EXCEEDED", message: "A single resource may not exceed 33554432 bytes." };

/** A runtime that records what it was asked to take in, publish, cancel and revoke. */
function fakeRuntime(mediaType = "image/png", refuseFrom = Infinity, refusal = POOL_FULL) {
  const seen = { authorized: [] as string[], published: 0, cancelled: 0, revoked: [] as string[], labels: [] as string[] };
  let next = 0;
  const runtime = {
    workspace: { authorize: async ({ path }: { path: string }) => { seen.authorized.push(path); return { ref: { kind: "authorized-root", id: "root", revision: 1 } }; } },
    beginIntake: () => ({
      add: async (_file: string, label: string) => { seen.labels.push(label); return { mediaType, ref: { id: `res-${++next}`, revision: 1 } }; },
      publish: async () => {
        if (seen.published + 1 >= refuseFrom) throw Object.assign(new Error(refusal.message), { code: refusal.code });
        seen.published += 1;
      },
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
    const intake = createPrologueImageIntake(runtime as never, join(home, "agent-runtime"), ITEM_MAX);
    const port = { images: intake } as never;
    const taken = await takeImagesIn(port, [image("one"), image("two")], { images: [{ material_id: "one", bytes: pixel }, { material_id: "two", bytes: pixel }] } as never);
    assert.deepEqual(taken.materials.map(item => item.resource.id), ["res-1", "res-2"]);
    assert.deepEqual(seen.labels, ["one.png", "two.png"], "each picture is taken in under the name it has");
    assert.equal(seen.published, 2);
    assert.equal(seen.authorized.length, 1, "the intake directory is authorized once");
    assert.deepEqual(await readdir(join(home, "agent-image-intake")), [], "no copy is left in the intake directory, which sits beside the runtime's store");
    taken.release(); taken.release();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(seen.revoked, ["res-1", "res-2"], "each picture is revoked exactly once");

    // The name the person gave the picture goes whole, however long (decision 91).
    const long = { ...image("long"), title: `${"截图🟢 第二版 ".repeat(6_000)}.png` };
    await takeImagesIn(port, [long], { images: [{ material_id: "long", bytes: pixel }] } as never);
    assert.equal(seen.labels.at(-1), long.title);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("a picture whose bytes were not read, or that the runtime does not take as a picture, stops the Run and lets go of what was taken", async () => {
  const home = await mkdtemp(join(tmpdir(), "prologue-images-"));
  try {
    const { runtime, seen } = fakeRuntime();
    const port = { images: createPrologueImageIntake(runtime as never, join(home, "agent-runtime"), ITEM_MAX) } as never;
    await assert.rejects(takeImagesIn(port, [image("one"), image("two")], { images: [{ material_id: "one", bytes: pixel }] } as never), { code: "agent.capability_unavailable", text_key: "workbench.prologue.error.image-unreadable", text_args: { title: "two.png" } });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(seen.revoked, ["res-1"], "the one already taken in is let go");

    const other = fakeRuntime("application/pdf");
    const refusing = { images: createPrologueImageIntake(other.runtime as never, join(home, "agent-runtime"), ITEM_MAX) } as never;
    await assert.rejects(takeImagesIn(refusing, [image("one")], { images: [{ material_id: "one", bytes: pixel }] } as never), { code: "agent.capability_unavailable", text_key: "workbench.assistant-attachments.only-png-jpeg-gif-web-p-images-can" });
    assert.equal(other.seen.cancelled, 1);
    assert.equal(other.seen.published, 0);
    await assert.rejects(takeImagesIn({} as never, [image("one")], { images: [{ material_id: "one", bytes: pixel }] } as never), { code: "agent.capability_unavailable", text_key: "workbench.prologue.error.image-unreadable", text_args: { title: "one.png" } });
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("BLIND-20 when the runtime takes no more pictures, the round is refused with the reason told from the Host's own facts", async () => {
  const home = await mkdtemp(join(tmpdir(), "prologue-images-"));
  // What the person reads comes from the platform's one code-to-words table (coding-images-http shows it through Coding's /runs).
  type Refusal = { code: string; text_key: string; details: { reason: string; image: string } };
  try {
    // Work counts no pictures of its own: seven go in, and the eighth is the one the runtime refuses, each well within one resource's size.
    const { runtime, seen } = fakeRuntime("image/png", 8);
    const port = { images: createPrologueImageIntake(runtime as never, join(home, "agent-runtime"), ITEM_MAX) } as never;
    const wanted = Array.from({ length: 8 }, (_, index) => image(`p${index}`));
    const refusal = await takeImagesIn(port, wanted, { images: wanted.map(one => ({ material_id: one.material_id, bytes: pixel })) } as never).then(() => null, (error: unknown) => error);
    assert.ok(refusal, "the round is refused");
    const { code, details } = refusal as Refusal;
    assert.equal((refusal as Refusal).text_key, "common.error.images-over-runtime-total");
    assert.equal(code, "agent.images_over_runtime_total", "a picture within one resource's size was refused for all the runtime already holds");
    assert.deepEqual(details, { reason: "Publishing this batch would pass the total resource capacity limit.", image: "p7.png" });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(seen.revoked.length, 7, "the seven taken in are let go");

    // A picture larger than one resource may hold is refused for its own size, and the person is told that instead.
    const small = fakeRuntime("image/png", 1, TOO_LARGE);
    const tight = { images: createPrologueImageIntake(small.runtime as never, join(home, "agent-runtime"), pixel.byteLength - 1) } as never;
    const big = await takeImagesIn(tight, [image("big")], { images: [{ material_id: "big", bytes: pixel }] } as never).then(() => null, (error: unknown) => error);
    assert.equal((big as Refusal).code, "agent.image_over_runtime_size");
    assert.equal((big as Refusal).text_key, "common.error.image-over-runtime-size");
    assert.equal((big as Refusal).details.image, "big.png");

    // The pool's earlier words under the earlier code are not the pool being full: a picture within one resource's size
    // refused that way is passed on as the runtime gave it.
    const earlier = fakeRuntime("image/png", 1, { code: "RESOURCE_LIMIT_EXCEEDED", message: POOL_FULL.message });
    const old = await takeImagesIn({ images: createPrologueImageIntake(earlier.runtime as never, join(home, "agent-runtime"), ITEM_MAX) } as never, [image("old")], { images: [{ material_id: "old", bytes: pixel }] } as never).then(() => null, (error: unknown) => error);
    assert.equal((old as { code?: string }).code, "RESOURCE_LIMIT_EXCEEDED");
    assert.equal(earlier.seen.cancelled, 1, "the batch is let go");
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("an intake directory already there is used only as this user's real directory: a link is refused and tried again next time, a loose one made private, a crash's leftovers cleared", async () => {
  const home = await mkdtemp(join(tmpdir(), "prologue-images-"));
  try {
    const elsewhere = join(home, "elsewhere"), where = join(home, "agent-image-intake");
    await mkdir(elsewhere); await symlink(elsewhere, where);
    const { runtime, seen } = fakeRuntime();
    const port = { images: createPrologueImageIntake(runtime as never, join(home, "agent-runtime"), ITEM_MAX) } as never;
    const one = () => takeImagesIn(port, [image("one")], { images: [{ material_id: "one", bytes: pixel }] } as never);
    await assert.rejects(one(), { code: "agent.capability_unavailable", text_key: "common.error.invalid" });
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
