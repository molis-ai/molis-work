import type { ComposerCommand } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { AssistantMethod, AssistantMaterial } from "@molis-ai/molis-work-contracts/services/assistant";
import type { createChoosers } from "./choosers.js";
import type { createMaterials } from "./materials.js";
import { emit, uuid } from "./shared.js";
import type { createStarters } from "./starters.js";
import type { ReadText, Session, Tray } from "./types.js";

type Capability = NonNullable<AssistantMaterial["capability"]> & { provider: string; enabled: boolean; description?: string };
interface Rows { capabilities: Capability[]; methods: AssistantMethod[] }
interface Options {
  choices: ReturnType<typeof createChoosers>;
  compose: HTMLElement;
  tray: Tray;
  materials: ReturnType<typeof createMaterials>;
  starters: ReturnType<typeof createStarters>;
  input: HTMLTextAreaElement;
  session: Session;
  readText: ReadText;
}

export function createCatalog({ choices, compose, tray, materials, starters, input, session, readText }: Options) {
  /* “/”: what this work may use now and the methods it may follow, read again each time the person comes to the input (a plugin
     turned off or a method taken away meanwhile is gone from it); the last list stays until the new one is in, so the menu does not
     flicker. A method (how to do it) or a capability (what to use) chosen there goes with the next Send only, on the strip above the input. */
  let catalog: Promise<void> | null = null, catalogSeq = 0, catalogFor: string | null = null, rows: Rows = { capabilities: [], methods: [] }, rowsIn = false;
  const isInput = (event: Event) => (event.target as Element).matches?.(".mw-composer__input");
  const catalogReady = () => rowsIn && catalogFor === choices.selectedPartition();
  const readCatalog = () => {
    const partition = choices.selectedPartition();
    if (catalogFor === partition && catalog) return catalog;
    if (catalogFor !== partition) { rowsIn = false; rows = { capabilities: [], methods: [] }; }
    catalogFor = partition;
    const seq = ++catalogSeq;
    return catalog = Promise.all([choices.partitionApi<Pick<Rows, "capabilities">>(partition, "capabilities").then((res) => (res.capabilities || []).filter((row) => row.enabled), () => []),
      choices.partitionApi<Pick<Rows, "methods">>(partition, "methods").then((res) => res.methods || [], () => [])]).then(([capabilities, methods]) => {
        if (seq !== catalogSeq || partition !== choices.selectedPartition()) return;
        const next = { capabilities, methods }, changed = JSON.stringify(next) !== JSON.stringify(rows);
        rows = next; rowsIn = true;
        const before = input.value.slice(0, input.selectionStart ?? input.value.length);
        if (changed && document.activeElement === input && /^[/、][^\n]{0,80}$/u.test(before))
          input.dispatchEvent(new InputEvent("input", { bubbles: true, data: before.length === 1 ? before : null, inputType: "insertText" }));
      }).finally(() => { if (seq === catalogSeq) catalog = null; });
  };
  compose.addEventListener("focusin", (event) => { if (isInput(event) || !catalogReady()) void readCatalog(); void choices.ensureExecutors(); });
  compose.addEventListener("pointerenter", () => { if (!catalogReady()) void readCatalog(); void choices.ensureExecutors(); });
  compose.addEventListener("input", (event) => { if (!catalogReady() && ((event as InputEvent).data === "/" || (event as InputEvent).data === "、") && isInput(event)) void readCatalog(); });
  const choose = (material: Omit<AssistantMaterial, "material_id" | "explicit">, same: (file: AssistantMaterial) => boolean) => () => {
    if (!tray.files.some((file) => file.kind === material.kind && same(file))) tray.files.push({ material_id: material.kind + "-" + uuid(), explicit: true, ...material });
    materials.paintMats(); input.focus();
  };
  // Every method and capability is listed (the menu scrolls); the composer's "/" narrows them by the words typed after it.
  const commands = (): ComposerCommand[] => [
    // 手边 (specs/work-line §4.2): the side pages plugins keep things on, one press from the input; what is picked there goes with the next send.
    ...(session.project ? Array.from(document.querySelectorAll<HTMLElement>("[data-side-tools] :is([data-side-tool='files'],[data-side-tool][data-side-plugin]:not([data-side-context-owner]):not([data-side-keys]))")).map((tab) => ({ slash: readText("workbench.work-line.at-hand"), icon: "sidebar" as const,
      label: tab.getAttribute("aria-label") || "", hint: readText("workbench.work-line.at-hand-hint"), run: () => document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: tab.dataset.sideTool } })) })) : []),
    // Each kind keeps the glyph Coding gives the same kind (its ＋), so a method or a capability looks the same wherever it is added.
    ...starters.startersFor().map((starter) => ({ slash: readText("workbench.context-onboarding.begin"), icon: "sparkles" as const, label: starter.label + (starter.kind ? " · " + starter.kind : ""), ...(starter.hint ? { hint: starter.hint } : {}),
      run: () => { if (starters.useStarter(starter)) input.focus(); } })),
    /* A Skill is chosen by its exact reference from the shared catalog; a role by its Plugin id and role id. */
    ...(catalogReady() ? rows.methods : []).filter((row) => row.kind !== "skill" || row.skill.user_invocable).map((row) => {
      if (row.kind === "skill") {
        const skill = row.skill, same = (ref: typeof skill.ref) => ref && ref.install_id === skill.ref.install_id && ref.skill_id === skill.ref.skill_id;
        return { slash: readText("workbench.assistant-composer.method"), icon: "list" as const, label: skill.name + " · " + skill.pack.title, hint: skill.description || skill.name, run: choose({ kind: "method", title: readText("workbench.assistant-composer.method-title", { name: skill.name }),
          method: { kind: "skill", ref: skill.ref } }, (file) => file.method?.kind === "skill" && same(file.method.ref)) };
      }
      return { slash: readText("workbench.assistant-composer.role-material"), icon: "user" as const, label: row.name + " · " + row.plugin_title, hint: row.summary || row.name, run: choose({ kind: "method", title: readText("workbench.assistant-composer.role-material-title", { name: row.name }),
        method: { kind: "role", plugin_id: row.plugin_id, role_id: row.role_id } },
        (file) => file.method?.kind === "role" && file.method.plugin_id === row.plugin_id && file.method.role_id === row.role_id) };
    }),
    ...(catalogReady() ? rows.capabilities : []).map((row) => {
      const title = row.provider + " · " + row.title;
      return { slash: readText("workbench.assistant-composer.use"), icon: "workflow" as const, label: title, hint: row.description || title, run: choose({ kind: "capability", title: readText("workbench.assistant-composer.use-title", { title }),
        capability: { capability_id: row.capability_id, provider_id: row.provider_id, title } }, (file) => file.capability!.capability_id === row.capability_id && file.capability!.provider_id === row.provider_id) };
    }),
    ...(session.project && document.documentElement.dataset.knowledgePicker === "1" ? [{ slash: readText("workbench.settings-agent-diagnostics.materials"), icon: "paperclip" as const, label: readText("workbench.assistant-composer.choose-project-knowledge"), hint: readText("workbench.assistant-composer.several-once-their-text-goes-assistant"),
      run: () => emit(new CustomEvent("molis-work:knowledge-pick", { detail: { request_id: "assistant:" + uuid(), max: 10 } })) }] : []),
  ];

  const resetCatalog = () => { catalogSeq++; catalog = null; rows = { capabilities: [], methods: [] }; rowsIn = false; };

  return { readCatalog, commands, resetCatalog };
}
