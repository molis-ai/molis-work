import path from "node:path";
import { actionErrorFromAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  ShelfAiPorts,
  ShelfAiStatus,
  ShelfJobRecord,
  ShelfMaterialPorts,
  ShelfRecipeId,
  ShelfRunJobInput,
  ShelfShortcutAction,
} from "./contract.js";
import type { ExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";
import { now, requireItem, saveCatalog, type ShelfCatalogAccess, type StoredItem } from "./catalog.js";
import { contentHash } from "./copy-checks.js";
import { appendEvent, copyTree, freezeReadOnly } from "./copy-tree.js";
import { readShelfCopy, shelfErrors } from "./errors.js";
import { extractionNote, extractionText, markdownFromExtract, resultNameForExtract } from "./extract.js";
import { diskName, uniqueName } from "./item-names.js";
import { ocrMarkdown } from "./ocr.js";
import { SHELF_BUTTONS } from "./buttons.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { normalizeShelfSettings, shortcutOutputName } from "./settings.js";

export const noAi: Extract<ShelfAiStatus, { available: false }> = {
  available: false, selected: null, choices: [],
  code: "actions.model_required", reason: "No usable text model for Shelf", text_key: "common.error.model-required",
};

/** What a run was asked to do, settled before anything is copied: the recipe, the chosen shortcut, the materials and the model. */
export interface JobPlan {
  spec: { recipe: ShelfRecipeId; requires_agent: boolean };
  shortcut: ShelfShortcutAction | undefined;
  actionName: string;
  outputName: string;
  items: StoredItem[];
  optionId: string | null;
  ai: ShelfAiStatus;
}

/** A run whose input copy and `running` row are on disk. */
export interface StagedJob {
  jobId: string;
  jobRoot: string;
  inputRoot: string;
  outputFile: string;
  outputName: string;
  running: ShelfJobRecord;
  workNames: string[];
}

/** What the run learns while it works and the final write needs to know. */
export interface JobOutcomeState {
  execution?: ShelfJobRecord["execution"];
  coverage?: readonly string[];
}

/** Every check that needs no copy to be made: nothing is written until the request is known to be one this shelf can run. */
export function planJob(input: ShelfRunJobInput, access: ShelfCatalogAccess, ports: { materials: ShelfMaterialPorts; ai?: ShelfAiPorts }): JobPlan {
  const catalog = access.read();
  const settings = normalizeShelfSettings(catalog.settings);
  const shortcut = input.recipe === "shortcut"
    ? settings.shortcuts.find((action) => action.id === (input.shortcut_id ?? ""))
    : undefined;
  if (input.recipe === "shortcut" && !shortcut) {
    throw shelfErrors.recipe_unavailable("Shelf shortcut not found", { key: "workbench.shelf.error.shortcut-missing" });
  }
  const spec = shortcut
    ? { recipe: "shortcut" as const, label: shortcut.name, accepts: shortcut.kinds, minimum_count: 1, requires_agent: true }
    : SHELF_BUTTONS.find(button => button.recipe === input.recipe);
  if (!spec) throw shelfErrors.recipe_unavailable("Unknown Shelf action", { key: "shelf.recipe.unsupported-kind" });
  const itemIds = input.item_ids?.length ? [...input.item_ids] : input.item_id ? [input.item_id] : [];
  if (!itemIds.length) throw shelfErrors.empty_selection("No material selected", { key: "shelf.panes.choose-a-material" });
  const items = itemIds.map((id) => requireItem(catalog, id));
  for (const item of items) {
    if (item.group !== "material" || item.hidden) throw shelfErrors.item_not_found("Selected item is not a visible material", { key: "shelf.panes.choose-a-material" });
    if (item.sensitive) {
      throw shelfErrors.forbidden("Sensitive material cannot be processed automatically", { key: "workbench.shelf.error.sensitive-processing" }, { floor: "C-03" });
    }
    if (item.reference_only) {
      throw shelfErrors.invalid("Job needs a copy of the referenced file", { key: "workbench.shelf.error.reference-job" });
    }
    if (!spec.accepts.includes(item.kind)) {
      if (shortcut) throw shelfErrors.recipe_unavailable("Shortcut does not accept the selected material", { key: "workbench.shelf.error.shortcut-unsupported", args: { name: shortcut.name } });
      throw shelfErrors.recipe_unavailable(`${spec.recipe} does not accept ${item.kind}`, { key: "shelf.recipe.unsupported-kind" });
    }
  }
  if (items.length < spec.minimum_count) {
    throw shelfErrors.recipe_unavailable(`${spec.recipe} requires at least ${spec.minimum_count} materials`, { key: "shelf.bar.combine-needs-at-least-two" });
  }
  const ai = spec.requires_agent ? ports.ai?.status(settings.model_selection) ?? noAi : noAi;
  if (spec.requires_agent && (!ai.available || !ai.selected)) throw actionErrorFromAvailability(ai.available ? noAi : ai);
  if (!spec.requires_agent && !ports.materials.extract) throw shelfErrors.extraction_unavailable("Material extractor unavailable", { key: "workbench.shelf.error.extract-unavailable" });
  if (!spec.requires_agent && items.some(item => item.kind === "image") && !(ports.materials.imageTextAvailable?.() ?? false)) throw shelfErrors.no_ocr("On-device OCR unavailable", { key: "shelf.bar.this-mac-has-no-on" });
  const optionId = spec.recipe === "shortcut" ? null
    : input.option_id && (spec.recipe === "extract_text" || spec.choices.some(choice => choice.id === input.option_id))
      ? input.option_id : spec.default_choice;
  const outputName = spec.recipe === "shortcut" ? shortcutOutputName(items[0].name, spec.label)
    : spec.recipe === "extract_text" ? resultNameForExtract(items[0].kind)
    : spec.recipe === "extract_structure" && optionId !== "json" ? "extracted.md" : spec.output_file;
  return { spec, shortcut, actionName: spec.recipe === "shortcut" ? spec.label : spec.label.key, outputName, items, optionId, ai };
}

export function localActor(kind: StoredItem["kind"]): string {
  if (kind === "pdf") return "pdfkit";
  return kind === "image" ? "vision" : "local";
}

/** Copies the selected materials into a read-only `input/`, writes the manifest, and files the `running` row, all in one write. */
export async function stageJob(
  access: ShelfCatalogAccess,
  plan: JobPlan,
  jobId: string,
  control?: { readonly signal?: AbortSignal; assertCurrent?(): void },
): Promise<StagedJob> {
  const { spec, items, outputName, optionId } = plan;
  const jobRoot = `jobs/${jobId}`;
  const inputRoot = `${jobRoot}/input`;
  const outputRoot = `${jobRoot}/output`;
  const running: ShelfJobRecord = {
    job_id: jobId,
    recipe: spec.recipe,
    status: "running",
    item_id: items[0].item_id,
    item_ids: items.map((item) => item.item_id),
    option_id: optionId,
    runtime: spec.requires_agent ? "prologue" : localActor(items[0].kind),
    result_item_id: null,
    isolation: spec.requires_agent
      ? (tryUiText("shelf.jobs.isolation-agent") ?? "Selected materials only; no terminal or file-writing tools")
      : (tryUiText("shelf.jobs.isolation-local") ?? "On-device extraction; no model call"),
    error: null,
    created_at: now(),
    finished_at: null,
  };
  const workNames: string[] = [];
  await access.files.write((writer) => {
    control?.signal?.throwIfAborted();
    control?.assertCurrent?.();
    writer.mkdir(inputRoot);
    writer.mkdir(outputRoot);
    for (const item of items) {
      const name = uniqueName(diskName(item.name), (candidate) => writer.stat(`${inputRoot}/${candidate}`) !== null);
      if (item.kind === "folder") copyTree(writer, item.relative_path, `${inputRoot}/${name}`);
      else writer.copyFile(item.relative_path, `${inputRoot}/${name}`);
      workNames.push(name);
    }
    freezeReadOnly(writer, inputRoot);
    appendEvent(writer, jobRoot, tryUiText("shelf.jobs.event-copied-input") ?? "Copied to read-only input/");
    writer.replaceFileAtomic(`${jobRoot}/manifest.json`, Buffer.from(`${JSON.stringify({
      id: jobId,
      recipe: spec.recipe,
      action: plan.actionName,
      agent: spec.requires_agent ? "prologue" : localActor(items[0].kind),
      isolation: spec.requires_agent ? "model-input-only" : "none",
      items: items.map((item) => ({ id: item.item_id, title: item.name, checksum: item.origin_hash })),
    }, null, 2)}\n`));
    const catalog = access.from(writer);
    catalog.jobs.unshift(running);
    saveCatalog(writer, catalog);
  });
  return { jobId, jobRoot, inputRoot, outputFile: `${outputRoot}/${outputName}`, outputName, running, workNames };
}

/** The one content check after staging: each `input/` copy is byte for byte the shelf copy hashed before the run started. */
export function assertStagedCopy(files: ShelfCatalogAccess["files"], plan: JobPlan, staged: StagedJob, copyHashes: ReadonlyMap<string, string>): void {
  for (const [index, item] of plan.items.entries()) {
    if (contentHash(files, item, `${staged.inputRoot}/${staged.workNames[index]}`) !== copyHashes.get(item.item_id)) throw shelfErrors.hash_changed("Staged input differs from the Shelf copy", { key: "workbench.shelf.error.copy-changed" });
  }
}

/** The on-device path: each material is extracted through the Host's port and joined into one Markdown deliverable. */
export async function extractLocally(
  access: ShelfCatalogAccess,
  materials: ShelfMaterialPorts,
  plan: JobPlan,
  staged: StagedJob,
  lifetime: ExecutionLifetime,
  beforeEffect: () => Promise<void>,
): Promise<string> {
  const { items, optionId } = plan;
  const parts: string[] = [];
  for (const [index, item] of items.entries()) {
    const sourceName = item.kind === "pdf" ? "source.pdf" : path.extname(item.name) ? item.name : `source.${item.mime.slice("image/".length)}`;
    const extracted = await materials.extract!({ file_name: sourceName, bytes: readShelfCopy(access.files, `${staged.inputRoot}/${staged.workNames[index]}`) },
      { signal: lifetime.signal, pdfMode: "text", ...(item.kind === "image" && optionId && optionId !== "auto" ? { ocrLanguages: [optionId] } : {}),
        limits: { maxBytes: 32 * 1024 * 1024 } });
    await beforeEffect();
    if (item.kind !== "image" && !extracted.text.trim()) throw shelfErrors.no_text("PDF has no extractable text", { key: "workbench.shelf.error.pdf-no-text" });
    const body = item.kind === "image" ? ocrMarkdown([{ name: item.name,
      lines: extracted.pages.flatMap(page => page.lines ?? (page.text ? [{ text: page.text, confidence: null }] : [])) }]) + extractionNote(extracted) : extractionText(extracted);
    parts.push(items.length > 1 ? `## ${item.name}\n\n${body}` : item.kind === "image" ? body : markdownFromExtract(item.name, body));
  }
  return parts.join("\n\n");
}
