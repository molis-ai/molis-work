import { agentErrors } from "../errors.js";
import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExactRef, Runtime } from "@prologue/sdk";
import { CONVERSATION_ATTACHMENT_IMAGE_TYPES } from "@molis-ai/molis-work-contracts/services/materials";
import { type PrologueRuntimePort } from "./prologue.js";

/** The name a picture has while it is taken in (`<uuid>.img`): only such files are cleared from the intake directory. */
const INTAKE_FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.img$/;

/**
 * Pictures a Run shows the model: taken in through the Host's private intake directory (authorized once, on first use, emptied at
 * once) and let go when the Run is over. The picture itself stays the caller's conversation attachment, read again for every Run.
 */
export function createPrologueImageIntake(runtime: Runtime, storageRoot: string | undefined, itemMaxBytes: number): NonNullable<PrologueRuntimePort["images"]> {
  // One picture is one batch of one, so the runtime refuses it either for its own size or for all it already holds (every Run's pictures together).
  const refusal = (reason: string, input: { bytes: Uint8Array; name: string }) => input.bytes.byteLength > itemMaxBytes
    ? agentErrors.image_over_runtime_size(`模型运行时不收这张图片：${reason}`, { reason, image: input.name })
    : agentErrors.images_over_runtime_total(`这个个人空间同时在处理的内容合计已满：${reason}`, { reason, image: input.name });
  let intakeRoot: Promise<{ path: string; ref: ExactRef<"authorized-root"> }> | undefined;
  return {
    intake: async input => {
      // The runtime takes files in only from an authorized directory: a private one of the Host's, emptied at once. It sits beside
      // the runtime's store, never inside it: the runtime refuses to authorize any path within its own store.
      // A directory already there is taken only as a real directory of this user's (never through a link), made private again,
      // and emptied of the pictures a crash left behind. A failure is not remembered: the next picture tries again.
      const dir = await (intakeRoot ??= (async () => {
        const where = storageRoot ? path.join(path.dirname(path.resolve(storageRoot)), "agent-image-intake") : await mkdtemp(path.join(tmpdir(), "molis-image-intake-"));
        await mkdir(where, { recursive: true, mode: 0o700 });
        const found = await lstat(where);
        if (!found.isDirectory() || found.isSymbolicLink() || (process.getuid && found.uid !== process.getuid())) throw agentErrors.capability_unavailable("图片暂存目录不可用");
        await chmod(where, 0o700);
        for (const left of await readdir(where)) if (INTAKE_FILE.test(left)) await rm(path.join(where, left), { force: true });
        const canonical = await realpath(where);
        return { path: canonical, ref: (await runtime.workspace.authorize({ path: canonical })).ref };
      })().catch((error: unknown) => {
        intakeRoot = undefined;
        throw error;
      }));
      const file = `${randomUUID()}.img`;
      await writeFile(path.join(dir.path, file), input.bytes, { mode: 0o600 });
      try {
        const batch = runtime.beginIntake(dir.ref);
        try {
          const item = await batch.add(file, input.name.slice(0, 120) || "image");
          if (!item.mediaType || !(CONVERSATION_ATTACHMENT_IMAGE_TYPES as readonly string[]).includes(item.mediaType)) throw agentErrors.capability_unavailable("只能带 PNG、JPEG、GIF 或 WebP 图片");
          await batch.publish();
          return { resource: { id: item.ref.id, revision: item.ref.revision }, media_type: item.mediaType };
        } catch (error) { await batch.cancel(); throw overRuntimeLimit(error) ? refusal(error.message, input) : error; }
      } finally { await rm(path.join(dir.path, file), { force: true }); }
    },
    release: async resource => { await runtime.resources.revoke({ kind: "resource", id: resource.id, revision: resource.revision } as ExactRef<"resource">); },
  };
}

/** The runtime's refusal of what it would hold. Its only code says no more than that, so the reason is told from this Host's own facts. */
function overRuntimeLimit(error: unknown): error is { code: "RESOURCE_LIMIT_EXCEEDED"; message: string } {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "RESOURCE_LIMIT_EXCEEDED" && typeof (error as { message?: unknown }).message === "string";
}
