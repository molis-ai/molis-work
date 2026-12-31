import type { AssistantMaterial, AssistantMethod, AssistantSurfaceContext } from "@molis-ai/molis-work-contracts/services/assistant";
import type { ComposerChoiceMention, ComposerCommand } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import type { createChoosers } from "./choosers.js";
import type { Draft } from "./drafts.js";
import type { createMaterials } from "./materials.js";
import { emit, uuid } from "./stage.js";
import type { ReadText, Session, Starter, Tray } from "./types.js";

export type { Starter };

interface StarterOptions {
  signal: AbortSignal; readText: ReadText; tray: Tray;
  heading: { paintEmpty(): void };
  unavailable(): void;
  getDraft(): Draft | null;
  unsent(): Promise<string | null>;
  unread(): void;
  materials: Pick<ReturnType<typeof createMaterials>, "pageCtx">;
  input: HTMLTextAreaElement;
}

export function createStarters({ signal, readText, tray, heading, materials, input, unavailable, getDraft, unsent, unread }: StarterOptions) {
  const plainStarters = () => [
    { label: readText("workbench.assistant-composer.summarize-page"), prompt: readText("workbench.assistant-composer.summarize-key-points-page") },
    { label: readText("workbench.assistant-composer.list-page-s-key-points"), prompt: readText("workbench.assistant-composer.list-key-points-page-one-one") },
    { label: readText("workbench.assistant-composer.what-could-come-next"), prompt: readText("workbench.assistant-composer.based-page-what-could-i-do-next") },
  ];
  const offered = {
    signature: "", request: "", answer: null as { at: number; items: Starter[]; object_key: string } | null, timer: 0,
    read(ctx: AssistantSurfaceContext) {
      const inHand = Boolean(tray.sel && !tray.removed.has("selection"));
      const signature = JSON.stringify([ctx.plugin_id, ctx.object || null, inHand]);
      const fresh = this.answer && Date.now() - this.answer.at < 15000;
      if (signature === this.signature && !inHand && (fresh || !this.answer)) return this.answer ? this.answer.items : undefined;
      if (signature !== this.signature) { this.signature = signature; this.answer = null; }
      const req = this.request = uuid();
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => { if (this.request === req && !this.answer) this.settle(req, "", []); }, 2000);
      emit(new CustomEvent("molis:assistant-starters-request", { detail: { context: ctx, request_id: req } }));
      return this.answer ? this.answer.items : undefined;
    },
    settle(req: string, objectKey: string, items: Starter[]) {
      if (req !== this.request) return;
      const changed = !this.answer || JSON.stringify([this.answer.object_key, this.answer.items]) !== JSON.stringify([objectKey, items]);
      this.answer = { object_key: objectKey, items, at: Date.now() };
      if (!changed) return;
      queueMicrotask(heading.paintEmpty);
    },
  };
  signal.addEventListener("abort", () => clearTimeout(offered.timer), { once: true });
  document.addEventListener("molis:assistant-starters", (event) => {
    const detail = (event as CustomEvent<{ request_id: string; object_key?: string; items?: Starter[] }>).detail || {};
    const items = Array.isArray(detail.items) ? detail.items.filter((item) => item && typeof item.key === "string" && typeof item.label === "string") : [];
    offered.settle(detail.request_id, typeof detail.object_key === "string" ? detail.object_key : "", items);
  }, { signal });
  const startersFor = (): Starter[] => {
    const ctx = materials.pageCtx();
    if (!ctx) return [];
    const items = offered.read(ctx);
    if (items === undefined) return [];
    if (!items.length) return plainStarters();
    const objectKey = offered.answer!.object_key;
    return items.map((item) => ({ label: item.label, hint: item.hint, kind: item.kind, key: item.key, metered: item.metered, object_key: objectKey }));
  };
  const setWords = (text: string) => { input.value = text; window.molisFit?.(input); input.dispatchEvent(new Event("input", { bubbles: true })); };
  const addQuestion = async (text: string) => {
    const draft = getDraft();
    if (!draft) return;
    // On first opening a conversation its empty box may still be waiting for the person's words.
    const kept = input.value || await unsent();
    if (signal.aborted || draft !== getDraft()) return;
    const words = input.value || kept;
    if (words === null) return unread();
    setWords(words && !words.endsWith("\n") ? words + "\n" + text : words + text);
  };
  const useStarter = (starter: Starter) => {
    if (starter.key) {
      if (!startersFor().some(item => item.object_key === starter.object_key && item.key === starter.key && item.metered === starter.metered)) {
        unavailable();
        return false;
      }
      emit(new CustomEvent("molis:assistant-starter-choose", { detail: { object_key: starter.object_key, key: starter.key } }));
      return false;
    }
    void addQuestion(starter.prompt!);
    return true;
  };
  return { startersFor, useStarter, setWords };
}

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
  let catalog: Promise<void> | null = null, catalogSeq = 0, catalogFor: string | null = null, rows: AssistantMethod[] = [], rowsIn = false, unread = false;
  const isInput = (event: Event) => (event.target as Element).matches?.(".mw-composer__input");
  const catalogReady = () => rowsIn && catalogFor === choices.selectedPartition();
  const readCatalog = () => {
    const partition = choices.selectedPartition();
    if (catalogFor === partition && catalog) return catalog;
    if (catalogFor !== partition) { rowsIn = unread = false; rows = []; }
    catalogFor = partition;
    const seq = ++catalogSeq;
    return catalog = choices.partitionApi<{ methods: AssistantMethod[] }>(partition, "methods").then((res) => res.methods || [], () => undefined).then((methods) => {
        if (seq !== catalogSeq || partition !== choices.selectedPartition()) return;
        // A failed read is not an empty list: what was read before stays, and the menu says so and offers another try.
        const next = methods ?? rows, wasUnread = unread;
        unread = !methods;
        const changed = unread !== wasUnread || JSON.stringify(next) !== JSON.stringify(rows);
        rows = next; rowsIn = true;
        const before = input.value.slice(0, input.selectionStart ?? input.value.length);
        if (changed && document.activeElement === input && /^[/、][^\n]{0,80}$/u.test(before))
          input.dispatchEvent(new InputEvent("input", { bubbles: true, data: before.length === 1 ? before : null, inputType: "insertText" }));
      }).finally(() => { if (seq === catalogSeq) catalog = null; });
  };
  compose.addEventListener("focusin", (event) => { if (isInput(event) || !catalogReady()) void readCatalog(); });
  compose.addEventListener("pointerenter", () => { if (!catalogReady()) void readCatalog(); });
  compose.addEventListener("input", (event) => { if (!catalogReady() && ((event as InputEvent).data === "/" || (event as InputEvent).data === "、") && isInput(event)) void readCatalog(); });
  const choose = (material: Omit<AssistantMaterial, "material_id" | "explicit">, same: (file: AssistantMaterial) => boolean) => () => {
    if (!tray.files.some((file) => file.kind === material.kind && same(file))) tray.files.push({ material_id: material.kind + "-" + uuid(), explicit: true, ...material });
    materials.paintMats(); input.focus();
  };
  type Skill = Extract<AssistantMethod, { kind: "skill" }>["skill"];
  const selectable = (skill: Skill) => skill.user_invocable && skill.state !== "off";
  const skillCommand = (skill: Skill) => ({
    slash: readText("workbench.assistant-composer.method"), icon: "list" as const,
    label: skill.name + " · " + skill.pack.title, hint: skill.description || skill.name,
    run: choose({ kind: "method", title: readText("workbench.assistant-composer.method-title", { name: skill.name }),
      method: { kind: "skill", ref: skill.ref } }, file => file.method?.kind === "skill"
        && file.method.ref.install_id === skill.ref.install_id && file.method.ref.skill_id === skill.ref.skill_id),
  });
  // @ and / attach the same per-message reference. Never reuse an open menu after changing space or draft.
  async function mentions(query: string, signal: AbortSignal): Promise<ComposerChoiceMention[]> {
    const partition = choices.selectedPartition(), revision = tray.materialRevision;
    const sameDraft = () => revision === tray.materialRevision && partition === choices.selectedPartition();
    if (!catalogReady() || unread) await readCatalog();
    if (signal.aborted || !sameDraft() || !catalogReady()) return [];
    const needle = query.trim().toLocaleLowerCase();
    const result: ComposerChoiceMention[] = [];
    for (const row of rows) {
      if (row.kind !== "skill" || !selectable(row.skill)) continue;
      const command = skillCommand(row.skill);
      if (needle && ![command.label, command.hint, command.slash].some(text => text.toLocaleLowerCase().includes(needle))) continue;
      result.push({ title: row.skill.name, hint: row.skill.pack.title, group: command.slash, icon: command.icon,
        pick() {
          // Refocusing the editor can refresh the catalog between showing and picking a choice.
          if (!sameDraft() || !catalogReady()) return;
          const key = skillSelectionKey(row.skill.ref);
          const current = rows.find(item => item.kind === "skill" && skillSelectionKey(item.skill.ref) === key);
          if (current?.kind === "skill" && selectable(current.skill)) skillCommand(current.skill).run();
        } });
    }
    // Keep room for folders and search hits when the person has typed only @.
    if (!needle) result.splice(6);
    if (unread) result.push({ title: readText("workbench.assistant-composer.catalog-unread"), group: readText("workbench.assistant-composer.method"),
      hint: readText("common.control.retry"), icon: "refresh", pick: () => void readCatalog() });
    return result;
  }
  const commands = (): ComposerCommand[] => [
    ...(session.project ? Array.from(document.querySelectorAll<HTMLElement>("[data-side-tools] :is([data-side-tool='files'],[data-side-tool][data-side-plugin]:not([data-side-context-owner]):not([data-side-keys]))")).map((tab) => ({ slash: readText("workbench.work-line.at-hand"), icon: "sidebar" as const,
      label: tab.getAttribute("aria-label") || "", hint: readText("workbench.work-line.at-hand-hint"), run: () => document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: tab.dataset.sideTool } })) })) : []),
    ...starters.startersFor().map((starter) => ({ slash: readText("workbench.context-onboarding.begin"), icon: "sparkles" as const, label: starter.label,
      hint: [starter.kind, starter.hint].filter(Boolean).join(" · "),
      run: () => { if (starters.useStarter(starter)) input.focus(); } })),
    ...(catalogReady() ? rows : []).filter((row) => row.kind !== "skill" || row.skill.user_invocable).map((row) => {
      if (row.kind === "skill") return skillCommand(row.skill);
      return { slash: readText("workbench.assistant-composer.role-material"), icon: "user" as const, label: row.name + " · " + row.plugin_title, hint: row.summary || row.name, run: choose({ kind: "method", title: readText("workbench.assistant-composer.role-material-title", { name: row.name }),
        method: { kind: "role", plugin_id: row.plugin_id, role_id: row.role_id } },
        (file) => file.method?.kind === "role" && file.method.plugin_id === row.plugin_id && file.method.role_id === row.role_id) };
    }),
    ...(catalogReady() && unread ? [{ slash: readText("workbench.assistant-composer.method"), icon: "list" as const, label: readText("workbench.assistant-composer.catalog-unread"),
      hint: readText("common.control.retry"), run: () => void readCatalog() }] : []),
    ...(session.project && document.documentElement.dataset.knowledgePicker === "1" ? [{ slash: readText("workbench.settings-agent-diagnostics.materials"), icon: "paperclip" as const, label: readText("workbench.assistant-composer.choose-project-knowledge"), hint: readText("workbench.assistant-composer.several-once-their-text-goes-assistant"),
      run: () => emit(new CustomEvent("molis-work:knowledge-pick", { detail: { request_id: "assistant:" + uuid(), max: 10 } })) }] : []),
  ];
  const resetCatalog = () => { catalogSeq++; catalog = null; rows = []; rowsIn = unread = false; };
  /**
   * One of the platform's own methods as a material of the message being sent, named as the person would name it with `/`. The first words in
   * a project with nothing in it carry `space-setup` this way. Null when the list cannot be read or no longer has it: the message goes as written.
   */
  async function named(pluginId: string, skillId: string): Promise<AssistantMaterial | null> {
    const partition = choices.selectedPartition();
    if (!catalogReady() || unread) await readCatalog();
    if (!catalogReady() || partition !== choices.selectedPartition()) return null;
    const row = rows.find(one => one.kind === "skill" && one.skill.pack.plugin_id === pluginId && one.skill.ref.skill_id === skillId && one.skill.state !== "off");
    return row?.kind === "skill" ? { material_id: "method-" + skillId, kind: "method", title: readText("workbench.assistant-composer.method-title", { name: row.skill.name }), explicit: true,
      method: { kind: "skill", ref: row.skill.ref } } : null;
  }
  return { readCatalog, commands, mentions, resetCatalog, named };
}
