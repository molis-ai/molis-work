import type { SkillAuthoredSource, SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { fieldsOfSource, ownership, readSource, removeSkill, setState } from "./authoring.js";
import { act, readText } from "./common.js";
import type { EditorTyping } from "./editor-typing.js";
import { listCases, readSourceFields, saveSkill } from "./editor.js";
import { type SkillEntry, type WritingContext } from "./writing-context.js";

// A Skill's own actions on the 「能力包」 page: open the form for it (a change or a copy), delete it and take
// that back, set it to auto; and what its detail shows under 08's heading.

export function skillActions(c: WritingContext, edit: EditorTyping) {
  const { project, view, draw, say } = c;
  /** The deleted Skill's fields and state for content restore. */
  let removed: { key: string; source: SkillAuthoredSource; state: SkillCatalogEntry["state"] } | undefined;
  let undeleting = false;

  async function undelete(): Promise<void> {
    if (!removed || undeleting) return;
    undeleting = true;
    const { source, state } = removed;
    // Keep the fields until the save succeeds so the person can retry a failed restore.
    let skillId: string;
    try {
      try { skillId = (await saveSkill(project, { scope: source.scope, fields: fieldsOfSource(source) }, removed.key)).skill_id; }
      catch (cause) { c.fail(cause, readText("workbench.skill-authoring.restore-failed", { n: source.name }), () => void undelete().catch(error => c.fail(error))); return; }
      removed = undefined;
      await c.reload();
      const entry = c.showOwn(source.scope, skillId);
      if (entry && state !== "off") { await setState(project, entry.skill, state); await c.reload(); c.showOwn(source.scope, skillId); }
      draw("detail");
      say(readText("workbench.skill-authoring.restored", { n: source.name }));
    } finally {
      undeleting = false;
    }
  }
  async function open(name: string, entry: SkillEntry): Promise<void> {
    if (name === "au-auto") { await setState(project, entry.skill, "auto"); await c.reload(); return say(readText("workbench.skill-authoring.now-auto", { n: entry.name })); }
    if (name === "skill-delete") {
      const confirmed = await globalThis.molisWorkPageConfirm({
        title: readText("workbench.skill-authoring.delete-confirm-title", { n: entry.name }),
        body: readText("workbench.skill-authoring.delete-confirm-body"),
        confirmLabel: readText("common.control.delete"),
        tone: "danger",
      });
      if (!confirmed) return;
      const source = await readSource(project, entry.skill);
      await removeSkill(project, entry.skill);
      removed = { key: crypto.randomUUID(), source, state: entry.skill.state };
      view.item = undefined;
      await c.reload();
      draw("detail");
      return say(readText("workbench.skill-authoring.deleted", { n: source.name }), "success", { label: readText("workbench.skill-authoring.restore-content"), attrs: act("au-undelete") });
    }
    if (name === "skill-edit") {
      const scope = entry.skill.pack.scope, skillId = entry.skill.ref.skill_id;
      const [source, cases] = await Promise.all([readSource(project, entry.skill), listCases(project, scope, skillId)]);
      const fields = fieldsOfSource(source);
      return edit.opened({ scope, kind: "own", skill_id: skillId, fields, live: fields, name: entry.name, cases });
    }
    const copy = await readSourceFields(project, c.pageScope, { ref: entry.skill.ref });
    return edit.opened({ scope: c.pageScope, kind: "copy", fields: copy.fields, live: copy.fields, source: copy.source, name: copy.source.name });
  }

  /** Opening the form, the sentence before a new Skill, deleting, and the notices' own next steps. False when it is none of these. */
  async function start(name: string, value: string | undefined, origin: HTMLElement): Promise<boolean> {
    if (name === "skill-new") { view.asking = { scope: c.pageScope, intent: "" }; view.workshop = undefined; view.detail = true; draw("au"); return true; }
    if (name === "au-undelete") {
      const button = origin as HTMLButtonElement;
      button.disabled = true;
      try { await undelete(); return true; }
      finally { button.disabled = false; }
    }
    if (name !== "skill-edit" && name !== "skill-copy" && name !== "skill-delete" && name !== "au-auto") return false;
    const entry = c.skillOf(value);
    if (!entry) return true;
    (origin as HTMLButtonElement).disabled = true;
    try { await open(name, entry); return true; } finally { if (origin.isConnected) (origin as HTMLButtonElement).disabled = false; }
  }

  /** What goes in a Skill's detail under 08's heading: whose it is. */
  function decorate(box: HTMLElement, entry: SkillEntry): void {
    box.querySelector(":scope > header")?.insertAdjacentHTML("afterend", ownership(entry.key, c.isMine(entry.skill)));
  }

  return { start, decorate };
}
