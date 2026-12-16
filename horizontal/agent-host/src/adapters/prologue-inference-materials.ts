import { ActionError, type ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SelectPrompt } from "../model-dispatch.js";
import { TOOL_PROMPTS, toolReply } from "../tool-prompts.js";
import { TEXT_MATERIAL_READER } from "../run-prompts.js";
import { textPageForModel } from "./prologue-text-reader.js";
import type { AssistantBudgets } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import type { AgentOnDemandTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { pageCursor } from "@molis-ai/molis-work-plugin-sdk";
import { addMaterialBytes } from "./prologue-frozen.js";
import { isAbsolute } from "node:path";
import type { DynamicTool, ResourceBinding, Runtime } from "@prologue/sdk";
import { PrologueInferenceError, type PrologueExecutionReceipt, type PrologueInputImage } from "../inference.js";

/** Keep the adapter code and execution receipt on local failures. Provider failures get their words from PrologueInferenceError itself. */
export function inferenceRefusal(code: string, message: string, text: ActionErrorText, execution?: PrologueExecutionReceipt) {
  return Object.assign(new PrologueInferenceError(code, message, undefined, execution), {
    text_key: text.key, ...(text.args ? { text_args: text.args } : {}),
  });
}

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
    if (!isAbsolute(image.root_path)) throw inferenceRefusal("agent.inference.image_path", "Image root path is not absolute", { key: "common.error.invalid" });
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
          throw inferenceRefusal("agent.inference.image_format", "Unsupported image media type", { key: "workbench.assistant-attachments.only-png-jpeg-gif-web-p-images-can" });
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
      throw inferenceRefusal("agent.inference.image_limit", "Image intake exceeded the resource limit", { key: "workbench.agent-host.error.image-input-limit" });
    }
    throw error;
  } finally {
    // Cancel also discards staged bytes after a partial/failed batch; revoke destroys published bytes.
    const cleanup = await Promise.allSettled(batches.map(async batch => {
      if (batch.state === "published") await Promise.all(batch.items.map(item => runtime.resources.revoke(item.ref)));
      else await batch.cancel();
    }));
    const rejected = cleanup.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    if (rejected.length) throw new AggregateError(rejected.map(result => result.reason), "Failed to release staged images");
  }
}

/** The only read authority for this ephemeral run is its caller's frozen set of text materials. */
export function inferenceMaterialReader(materials: readonly AgentOnDemandTextMaterial[], check: () => Promise<void>, timeoutMs: number,
  budgets: AssistantBudgets, session: string, windowTokens?: number, select?: (id: string, start: number, end: number) => void, selectPrompt?: SelectPrompt, outputTokens?: number): DynamicTool {
  const pageForModel = textPageForModel(budgets, windowTokens, selectPrompt, outputTokens);
  const byId = new Map<string, AgentOnDemandTextMaterial>();
  let bytes = 0;
  for (const material of materials) {
    bytes = addMaterialBytes(bytes, material.text);
    byId.set(material.material_id, material);
  }
  return {
    registration: {
      name: TEXT_MATERIAL_READER,
      description: TOOL_PROMPTS.readMaterial.body,
      effectKind: "read", timeoutMs,
      parameters: { type: "object", additionalProperties: false, required: ["material_id", "page_size"], properties: {
        material_id: { type: "string", enum: [...byId.keys()] }, page_size: { type: "integer", minimum: 1, maximum: budgets.untrustedChars }, cursor: { type: "string" },
      } },
    },
    async run({ args, signal, origin }) {
      if (origin?.session !== session) throw new Error(toolReply(TOOL_PROMPTS.materialSession, selectPrompt));
      signal?.throwIfAborted();
      await check();
      signal?.throwIfAborted();
      const material = byId.get(String(args.material_id));
      if (!material) throw new Error(toolReply(TOOL_PROMPTS.materialMissing, selectPrompt));
      if (typeof args.page_size !== "number" || (args.cursor !== undefined && typeof args.cursor !== "string")) throw new Error(toolReply(TOOL_PROMPTS.materialShape, selectPrompt));
      const cursor = pageCursor(["integer"], session, ["text_material", material.material_id]);
      const start = cursor.decode(args.cursor,
        () => new ActionError("actions.input_invalid", toolReply(TOOL_PROMPTS.materialCursor, selectPrompt), { text_key: "common.error.invalid" }))?.[0] ?? 0;
      const { page, end } = pageForModel(material.text, start, args.page_size,
        (text, next) => JSON.stringify({ next_cursor: next === null ? null : cursor.encode(next), text }));
      if (end > start) select?.(material.material_id, start, end);
      return page;
    },
  };
}
