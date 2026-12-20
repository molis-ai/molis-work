import { CONVERSATION_ATTACHMENT_IMAGE_TYPES, materialFormatOf, type MaterialExtraction } from "@molis-ai/molis-work-contracts/services/materials";
import path from "node:path";
import { ActionError, actionErrorFromAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import { promptCallData } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginModelClient, PluginModelFailure, PluginModelImage, PluginModelResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { BoundedInferenceReceipt } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ShelfAiPorts, ShelfAiStatus, ShelfExecutionControl, ShelfMaterialPorts, ShelfModelSelection } from "../contract.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isShelfFailure, SHELF_BUTTONS, shelfErrors, type ShelfFailure } from "../index.js";
import { noAi } from "../job-steps.js";
import { SHELF_PREAMBLE } from "./prompts.js";

const originalImageTypes: readonly string[] = CONVERSATION_ATTACHMENT_IMAGE_TYPES;
const MAX_IMAGES = 50;

/** Extraction keeps coverage on the item so the file contains just the checked object or the complete paid reply. */
function finalizeShelfRecipeResult(result: Pick<PluginModelResult, "value" | "json_invalid" | "text">, coverage: readonly string[]): string {
  if (result.json_invalid) return result.text;
  if (result.value !== undefined) return JSON.stringify(result.value, null, 2);
  const text = result.text;
  const heading = tryUiText("shelf.ai.material-coverage-heading") ?? "Material coverage:\n";
  return coverage.length ? `${text}\n\n---\n${heading}${coverage.map(note => `- ${note}`).join("\n")}\n` : text;
}

/** Recipes run on the Host's model service; the frozen copies are read through Shelf's own files, never a real path. */
export function shelfAiPorts(model: PluginModelClient, materials: ShelfMaterialPorts): ShelfAiPorts {
  const status = (selection?: ShelfModelSelection | null): ShelfAiStatus => {
    const choices = model.choices().map(({ provider_id, model_id, label, vision }) => ({ provider_id, model_id, label, vision }));
    const selected = selection ? choices.find(choice => choice.provider_id === selection.provider_id && choice.model_id === selection.model_id) : choices[0];
    const state = model.availability(selection ?? undefined);
    const availability = !state.available ? state : selected ? { available: true, reason: null } as const : noAi;
    return { ...availability, choices, selected: selected ? { provider_id: selected.provider_id, model_id: selected.model_id } : null };
  };
  return { status, async generate(input, control) {
    // Only what withdraws the run (a cancel, a stop, a revoked grant) stops it between steps; the frozen input is not re-checked here.
    const check = async () => { control.signal?.throwIfAborted(); await control.beforeEffect?.(); control.signal?.throwIfAborted(); };
    await check();
    const availability = status(input.selection);
    if (!availability.available) throw actionErrorFromAvailability(availability);
    const { text, images, coverage } = await prepareSources(input, materials, control, check);
    await check();
    const separator = tryUiText("shelf.ai.issue-separator") ?? "; ";
    const notes = coverage.map(item => tryUiText("shelf.ai.coverage-note", {
      source: item.source,
      status: item.status,
      processed: item.processed_pages,
      total: item.total_pages,
      issues: item.issues.join(separator),
    }) ?? `${item.source}: ${item.status}, ${item.processed_pages}/${item.total_pages} pages; ${item.issues.join(separator)}`);
    // Job planning resolves the chosen preset before staging the copies.
    const optionId = input.option_id ?? "";
    const prompt_id = input.recipe === "shortcut" ? "shelf.shortcut"
      : SHELF_BUTTONS.find(button => button.recipe === input.recipe)!.instructions
        .find(row => !row.options || row.options.includes(optionId))!.prompt_id;
    const evidence = { recipe: input.recipe, option: optionId,
      ...(input.shortcut_prompt ? { user_instruction: input.shortcut_prompt } : {}), materials: text, images: images.map(image => image.label), coverage };
    const call = { prompt_id, data: "", materials: evidence };
    if (promptCallData(call).text.length > 180_000) throw shelfErrors.too_large("Shelf input exceeds the model request limit", { key: "workbench.shelf.error.text-too-long", args: { limit: 180_000 } });
    // The extracted fields depend on the materials. Only the top-level object is fixed.
    const output = input.recipe === "extract_structure" && optionId === "json"
      ? { schema: { type: "object" }, name: "shelf_extract_structure" }
      : "text";
    let execution: BoundedInferenceReceipt | undefined;
    try {
      const result = await model.complete(call, { ...(input.recipe === "shortcut" ? {} : { system: SHELF_PREAMBLE }),
        selection: input.selection, signal: control.signal, images, output });
      execution = result.execution;
      // Shelf's own settings (model choice, shortcut, sources) changing while it ran do not discard the answer (SLIM-10).
      await check();
      if (result.truncated || result.stop_reason === "max_tokens") {
        notes.push(tryUiText("shelf.ai.output-truncated") ?? "Model output reached the length limit. The end may be incomplete; split the input or continue generating if needed.");
      }
      return { text: finalizeShelfRecipeResult(result, notes), ...(execution ? { execution } : {}), coverage: notes };
    } catch (error) {
      // The Host withholds the answer when the model or its connection was switched off or changed during the call: a withdrawal, passed on as is.
      if (error instanceof ActionError && error.code === "actions.configuration_changed") throw error;
      const source = error as PluginModelFailure;
      await check();
      const failure: ShelfFailure = isShelfFailure(error) || error instanceof ActionError
        ? error : shelfErrors.job_failed("Shelf generation failed", { key: "shelf.panes.the-job-failed" });
      const receipt = source?.execution ?? execution;
      if (receipt && !failure.execution) failure.execution = receipt;
      throw failure;
    }
  } };
}

type SourceText = { source: string; text: string } | { source: string; empty_directory: true };

type SourceCoverage = { source: string } & MaterialExtraction["coverage"];

async function prepareSources(input: Parameters<ShelfAiPorts["generate"]>[0], materials: ShelfMaterialPorts,
  control: ShelfExecutionControl, check: () => Promise<void>): Promise<{ text: SourceText[]; images: PluginModelImage[]; coverage: SourceCoverage[] }> {
  const { files, root } = input, text: SourceText[] = [], images: PluginModelImage[] = [], coverage: SourceCoverage[] = [];
  let totalBytes = 0, characters = 0;
  const read = (relative: string) => {
    const bytes = files.read(`${root}/${relative}`);
    if (!bytes) throw shelfErrors.path_invalid("Staged material could not be read", { key: "common.error.invalid" });
    return bytes;
  };
  // The files are the run's frozen `input/` copy, each read once; before each one only the withdrawal checks run (cheap, C-09).
  const visit = async (relative: string, display: string, kind?: string, mime?: string): Promise<void> => {
    await check();
    const stat = files.stat(`${root}/${relative}`);
    if (!stat) throw shelfErrors.path_invalid("Staged material is missing", { key: "common.error.invalid" });
    if (stat.kind === "directory") {
      const entries = files.list(`${root}/${relative}`).map(entry => entry.name).sort();
      if (!entries.length) text.push({ source: display, empty_directory: true });
      for (const entry of entries) await visit(`${relative}/${entry}`, `${display}/${entry}`);
      return;
    }
    totalBytes += stat.byte_length;
    if (stat.byte_length > 32 * 1024 * 1024 || totalBytes > 128 * 1024 * 1024) throw shelfErrors.too_large("Staged materials exceed the file or batch size limit", { key: "workbench.shelf.error.file-too-large", args: { limit: 32 } });
    const format = materialFormatOf(relative);
    if (kind === "image" || format?.extractor === "image" || mime?.startsWith("image/")) {
      if (!originalImageTypes.includes(format?.mime ?? "") && !originalImageTypes.includes(mime ?? "")) throw shelfErrors.image_unsupported("Unsupported input image format", { key: "common.error.invalid" });
      if (images.length >= MAX_IMAGES) throw shelfErrors.too_large(`Model request exceeds the ${MAX_IMAGES} image limit`, { key: "common.error.invalid" });
      images.push({ bytes: read(relative), label: display });
      return;
    }
    const bytes = read(relative);
    if (!materials.extract) throw shelfErrors.extraction_unavailable("Material extractor unavailable", { key: "workbench.shelf.error.extract-unavailable" });
    let content: string;
    if (kind === "pdf" || format?.extractor === "pdf" || format?.extractor === "html" || format?.office) {
      const extracted = await materials.extract({ file_name: kind === "pdf" ? "source.pdf" : path.posix.basename(relative), bytes },
        { signal: control.signal, pdfMode: "text", textFormat: "markdown", limits: { maxBytes: 32 * 1024 * 1024 } });
      if (extracted.coverage.status !== "sufficient" || extracted.coverage.truncated) coverage.push({ ...extracted.coverage, source: display });
      content = extracted.text;
      if (!content.trim()) throw shelfErrors.no_text("No text extracted from staged material", { key: "workbench.shelf.error.material-unreadable" });
    } else {
      // Generic source files use the same strict text decoder (including BOM support), not a second parser.
      const extracted = await materials.extract({ file_name: "source.txt", bytes }, {
        signal: control.signal, textFormat: "text",
        limits: { maxBytes: 32 * 1024 * 1024, maxCharacters: 175_000 },
      });
      if (extracted.coverage.truncated) throw shelfErrors.too_large("Shelf input exceeds the model request limit", { key: "workbench.shelf.error.text-too-long", args: { limit: 175_000 } });
      content = extracted.text;
    }
    characters += content.length + display.length;
    if (characters > 175_000) throw shelfErrors.too_large("Shelf input exceeds the model request limit", { key: "workbench.shelf.error.text-too-long", args: { limit: 175_000 } });
    text.push({ source: display, text: content });
  };
  for (const source of input.sources) await visit(source.relative_path, source.name, source.kind, source.mime);
  return { text, images, coverage };
}
