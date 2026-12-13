import { TEXT_MATERIAL_READER } from "../run-prompts.js";
import { textPageForModel } from "./prologue-text-reader.js";
import type { AssistantBudgets } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import type { AgentOnDemandTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { addMaterialBytes } from "./prologue-frozen.js";
import { isAbsolute } from "node:path";
import type { DynamicTool, ResourceBinding, Runtime } from "@prologue/sdk";
import { PrologueInferenceError, type PrologueInputImage } from "../inference.js";

/**
 * Original bytes stay in Node Host intake; no file tools or workspace roots enter the model session. How many pictures and how large is
 * the caller's (D-30). What remains is a memory floor Work sets on the runtime (`RUN_MATERIAL_BYTES` in `prologue-frozen.ts`: bytes per
 * image and per batch, no count), which the runtime enforces as `RESOURCE_LIMIT_EXCEEDED` / `RESOURCE_CAPACITY_FULL`.
 */
export async function withInferenceImages<T>(runtime: Runtime, images: readonly PrologueInputImage[] | undefined,
  check: () => Promise<void>, operation: (attachments?: readonly ResourceBinding[]) => Promise<T>): Promise<T> {
  if (!images?.length) return operation();
  const groups = new Map<string, (PrologueInputImage & { index: number })[]>();
  for (const [index, image] of images.entries()) {
    if (!isAbsolute(image.root_path)) throw new PrologueInferenceError("agent.inference.image_path", "图片来源目录无效");
    const group = groups.get(image.root_path) ?? []; group.push({ ...image, index }); groups.set(image.root_path, group);
  }
  const batches: ReturnType<Runtime["beginIntake"]>[] = [];
  const attachments: ResourceBinding[] = [];
  try {
    for (const [rootPath, group] of groups) {
      await check();
      const root = await runtime.workspace.authorize({ path: rootPath, posture: "read-only" });
      await check();
      const batch = runtime.beginIntake(root.ref); batches.push(batch);
      for (const image of group) {
        await check();
        const item = await batch.add(image.relative_path, image.label);
        if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(item.mediaType)) {
          throw new PrologueInferenceError("agent.inference.image_format", "模型原图输入支持 PNG、JPEG、GIF 和 WebP；这份材料的实际格式不受支持");
        }
        attachments[image.index] = { ref: item.ref, as: "original" };
      }
      await check();
      await batch.publish();
    }
    await check();
    return await operation(attachments);
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && (error.code === "RESOURCE_LIMIT_EXCEEDED" || error.code === "RESOURCE_CAPACITY_FULL")) {
      throw new PrologueInferenceError("agent.inference.image_limit", "图片超出单图 32 MiB、批次或当前共享资源限额，请减少材料后重试");
    }
    throw error;
  } finally {
    // Cancel also discards staged bytes after a partial/failed batch; revoke destroys published bytes.
    const cleanup = await Promise.allSettled(batches.map(async batch => {
      if (batch.state === "published") await Promise.all(batch.items.map(item => runtime.resources.revoke(item.ref)));
      else await batch.cancel();
    }));
    const errors = cleanup.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    if (errors.length) throw new AggregateError(errors.map(result => result.reason), "图片暂存清理失败");
  }
}

/** The only read authority for this ephemeral run is its caller's frozen set of text materials. */
export function inferenceMaterialReader(materials: readonly AgentOnDemandTextMaterial[], check: () => Promise<void>, timeoutMs: number,
  budgets: AssistantBudgets, windowTokens?: number): DynamicTool {
  const pageForModel = textPageForModel(budgets, windowTokens);
  const byId = new Map<string, AgentOnDemandTextMaterial>();
  let bytes = 0;
  for (const material of materials) {
    bytes = addMaterialBytes(bytes, material.text);
    byId.set(material.material_id, material);
  }
  return {
    registration: {
      name: TEXT_MATERIAL_READER,
      description: "Read a page of data by the reference supplied for this request. The reference retains its original purpose. Choose a page size in characters. Pass next_cursor to continue.",
      effectKind: "read", timeoutMs,
      parameters: { type: "object", additionalProperties: false, required: ["material_id", "page_size"], properties: {
        material_id: { type: "string", enum: [...byId.keys()] }, page_size: { type: "integer", minimum: 1, maximum: budgets.untrustedChars }, cursor: { type: "string" },
      } },
    },
    async run({ args, signal }) {
      signal?.throwIfAborted();
      await check();
      signal?.throwIfAborted();
      const material = byId.get(String(args.material_id));
      if (!material) throw new Error("Unknown material reference");
      const subject = { subject: { kind: "text_material", id: material.material_id }, title: material.title, revision: material.material_id, content: material.text };
      const cursor = typeof args.cursor === "string" ? args.cursor : undefined;
      if (typeof args.page_size !== "number") throw new Error("Invalid page size.");
      return pageForModel(args.page_size, page_size => {
        const page = subjectContextPage(subject, { cursor, page_size }, material.material_id);
        return JSON.stringify({ next_cursor: page.next_cursor, text: page.content });
      });
    },
  };
}
