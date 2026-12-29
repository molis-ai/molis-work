import { isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { CharacterRoleContent } from "@molis-ai/molis-work-contracts/modules/characters";
import type { Part } from "./common.js";
import { portrait } from "./portrait.js";

type Step = "name" | "compose" | "skills" | "tools" | "saved";
type Source = "tools" | "actions";
type Mode = "follow" | "choose" | "none";
const modeOf = (refs: readonly unknown[] | null | undefined): Mode => refs == null ? "follow" : refs.length ? "choose" : "none";

/** Views of the same editor. Choosing "none" keeps the list around until the draft is closed. */
export class RoleEditor {
  private step: Step | null = null;
  private readonly modes: Record<Source, Mode> = { tools: "follow", actions: "follow" };
  private scroll = 0;
  private returnTo: "name" | "compose" = "name";
  private timer?: ReturnType<typeof setTimeout>;
  private observer?: ResizeObserver;
  constructor(private readonly q: Part) {}
  get active(): boolean { return this.step !== null; }
  get receipt(): boolean { return this.step === "saved"; }
  none(source: Source): boolean { return this.active && this.modes[source] === "none"; }

  start(naming: boolean): void {
    this.stop();
    this.scroll = 0;
    this.show(naming ? "name" : "compose");
    if (typeof ResizeObserver !== "undefined") {
      this.observer = new ResizeObserver(() => this.size());
      this.observer.observe(this.q("drawer-body"));
    }
  }

  fill(content: CharacterRoleContent): void {
    this.select("tools", modeOf(content.host_tools));
    this.select("actions", modeOf(content.action_tools));
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.draw();
    this.size();
  }

  stop(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.observer?.disconnect();
    this.timer = undefined;
    this.step = null;
    this.q("drawer").hidden = true;
  }

  select(source: Source, mode: Mode): void {
    this.modes[source] = mode;
    this.q(source + "-options").querySelectorAll<HTMLButtonElement>("[data-role-mode]").forEach(button => {
      const selected = button.dataset.roleMode === mode;
      button.setAttribute("aria-pressed", String(selected));
      button.classList.toggle("is-current", selected);
    });
    this.q<HTMLInputElement>(source === "tools" ? "inherit" : "actions-inherit").checked = mode !== "choose";
    this.q(source + "-field").hidden = mode !== "choose";
  }

  summarize(skills: number, name?: string): void {
    if (!this.active) return;
    const label = this.q("skill-summary");
    label.textContent = name || (skills ? globalThis.t.text("workbench.characters.selected-skills-count", { count: skills }) : globalThis.t.text("workbench.roles.add-skills"));
    label.parentElement?.classList.toggle("is-set", skills > 0);
    const { tools, actions } = this.modes;
    const restricted = tools !== "follow" || actions !== "follow";
    this.q("tool-summary").parentElement?.classList.toggle("is-set", restricted);
    this.q("tool-summary").textContent = globalThis.t.text(!restricted ? "workbench.roles.tools"
      : tools === "none" && actions === "none" ? "workbench.roles.none-selected" : "workbench.roles.restricted");
  }

  private show(step: Step): void {
    const previous = this.position();
    this.step = step;
    this.q("drawer").dataset.roleView = step;
    const composing = step === "name" || step === "compose";
    this.q("compose").hidden = !composing;
    this.q("receipt").hidden = step !== "saved";
    this.q("tools-section").hidden = step !== "tools";
    this.q("skills-section").hidden = step !== "skills";
    this.q("detail").hidden = step !== "tools" && step !== "skills";
    this.q("drawer-body").scrollTop = composing ? this.scroll : 0;
    if (previous) this.move(previous);
  }

  write(): void {
    if (this.step !== "name") return;
    this.show("compose");
    this.size();
  }

  detail(step: "tools" | "skills"): void {
    if (this.step !== "name" && this.step !== "compose") return;
    this.returnTo = this.step;
    this.scroll = this.q("drawer-body").scrollTop;
    const name = this.q<HTMLTextAreaElement>("title").value.trim();
    this.finishName();
    this.q("mini-name").textContent = name || globalThis.t.text("workbench.roles.new-role");
    const heading = this.q("detail-title");
    heading.textContent = globalThis.t.text(step === "skills" ? "workbench.roles.add-skills" : "workbench.roles.tools");
    this.show(step);
    heading.focus();
  }

  back(restoreFocus = true): boolean {
    const step = this.step;
    if (step !== "skills" && step !== "tools") return false;
    this.show(this.returnTo);
    this.size();
    if (restoreFocus) this.q("compose").querySelector<HTMLButtonElement>('[data-roles-drawer="' + step + '"]')?.focus();
    return true;
  }

  resume(): void {
    const field = this.step === "skills" || this.step === "tools" ? "detail-title" : this.step === "name" ? "title" : "instructions";
    this.q(field).focus();
  }

  saved(content: CharacterRoleContent, skills: string): void {
    this.finishName();
    this.q("saved-name").textContent = content.title;
    this.q("saved-words").textContent = content.instructions;
    this.q("saved-skills").textContent = skills;
    const { host_tools, action_tools } = content;
    this.q("saved-access").textContent = host_tools == null && action_tools == null ? ""
      : globalThis.t.text(host_tools?.length === 0 && action_tools?.length === 0 ? "workbench.roles.none-selected" : "workbench.roles.restricted");
    this.show("saved");
  }

  /** Only the picture travels between layouts. Focus and saving never wait for motion. */
  private position(): DOMRect | undefined {
    const figure = this.q("portrait");
    if (this.active && figure.clientWidth && !isCraftStill()) {
      return figure.getBoundingClientRect();
    }
  }

  reveal(row?: HTMLElement | null): void {
    // The list leaves the layout as soon as the editor becomes visible.
    const study = row?.closest(".roles-roster")?.querySelector(".roles-study svg");
    const origin = study?.clientWidth && row?.classList.contains("is-previewed") ? study : row?.querySelector(".roles-portrait");
    const from = origin?.clientWidth ? origin.getBoundingClientRect() : null;
    this.q("drawer").hidden = false;
    this.size();
    if (from && this.position()) this.move(from);
  }

  private move(from: DOMRect): void {
    const figure = this.q("portrait");
    if (from.bottom <= 0 || from.top >= innerHeight) return;
    for (const motion of figure.getAnimations()) if (motion.id === "role-move") motion.cancel();
    const to = figure.getBoundingClientRect();
    if (!to.width || !to.height) return;
    const x = from.left - to.left + (from.width - to.width) / 2;
    const y = from.top - to.top + (from.height - to.height) / 2;
    if (Math.abs(x) + Math.abs(y) < 1 && from.width === to.width) return;
    const tokens = getComputedStyle(figure);
    figure.animate([
      { transform: `translate(${x}px,${y}px) scale(${from.width / to.width})` },
      { transform: "none" },
    ], { id: "role-move", duration: parseFloat(tokens.getPropertyValue("--dur-arrive")), easing: tokens.getPropertyValue("--ease-quint").trim() });
  }

  private finishName(): void {
    if (this.timer === undefined) return;
    clearTimeout(this.timer);
    this.draw();
  }

  private draw(): void {
    this.timer = undefined;
    const name = this.q<HTMLTextAreaElement>("title").value.trim();
    const figure = this.q("portrait");
    figure.classList.toggle("is-blank", !name);
    figure.innerHTML = portrait(name, true);
  }

  typeName(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.draw(), 180);
  }

  size(): void {
    const title = this.q<HTMLTextAreaElement>("title"), way = this.q<HTMLTextAreaElement>("instructions");
    if (title.clientWidth) window.molisFit?.(title);
    if (way.clientWidth) window.molisFit?.(way);
    this.align();
  }

  // The shared field handler has already sized typed input before it reaches the drawer.
  align(): void {
    const way = this.q<HTMLTextAreaElement>("instructions");
    if (!way.clientWidth) return;
    const stage = this.q("drawer-body"), scroll = stage.scrollTop;
    const lines = way.scrollHeight / parseFloat(getComputedStyle(way).lineHeight);
    this.q("drawer").classList.toggle("is-long", way.value.includes("\n") || lines > 2.5);
    stage.scrollTop = scroll;
  }
}
