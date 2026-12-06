import type { SkillAuthoredSource, SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { fieldsOfSource, ownership, readSource, removeSkill, setState } from "./authoring.js";
import { act, readText } from "./common.js";
import type { EditorTyping } from "./editor-typing.js";
import { dismissSource, listCases, messageOf, readSourceFields, saveSkill } from "./editor.js";
import { written, type SkillEntry, type WritingContext } from "./writing-context.js";
import { diffOf, textOf, upstreamMarkup } from "./workshop.js";

// A Skill's own actions on the 「能力包」 page: open the form for it (a change, a copy, its source's newer version), delete it and take
// that back, set it to auto; and what its detail shows under 08's heading.

export function skillActions(c: WritingContext, edit: EditorTyping) {
  const { project, view, draw, say } = c;
  /** The deleted Skill's fields and state for content restore. */
  let removed: { source: SkillAuthoredSource; state: SkillCatalogEntry["state"] } | undefined;
  let undeleting = false;

  async function undelete(): Promise<void> {
    if (!removed || undeleting) return;
    undeleting = true;
    const { source, state } = removed;
    // Keep the fields until the save succeeds so the person can retry a failed restore.
    let skillId: string;
    try {
      try { skillId = (await saveSkill(project, { scope: source.scope, fields: fieldsOfSource(source) })).skill_id; }
      catch (cause) { say(written("restore-failed", { n: source.name, m: messageOf(cause) }), "danger", { label: readText("common.control.retry"), attrs: act("au-undelete") }); return; }
      removed = undefined;
      await c.reload();
      const entry = c.showOwn(source.scope, skillId);
      if (entry && state !== "off") { await setState(project, entry.skill, state); await c.reload(); c.showOwn(source.scope, skillId); }
      draw("detail");
      say(written("restored", { n: source.name }));
    } finally {
      undeleting = false;
    }
  }
  async function open(name: string, entry: SkillEntry): Promise<void> {
    if (name === "au-auto") { await setState(project, entry.skill, "auto"); await c.reload(); return say(written("now-auto", { n: entry.name })); }
    if (name === "skill-delete") {
      const source = await readSource(project, entry.skill);
      await removeSkill(project, entry.skill, source.version);
      removed = { source, state: entry.skill.state };
      view.item = undefined;
      await c.reload();
      draw("detail");
      return say(written("deleted", { n: source.name }), "success", { label: written("restore-content"), attrs: act("au-undelete") });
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
    try { await open(name, entry); return true; } catch (cause) { (origin as HTMLButtonElement).disabled = false; throw cause; }
  }

  /** The detail's source actions, for the Skill open now. False when it is none of these. */
  async function inDetail(name: string): Promise<boolean> {
    const entry = c.skillOf(view.item);
    if (!entry || !name.startsWith("sk-up-")) return false;
    const scope = entry.skill.pack.scope, skillId = entry.skill.ref.skill_id, based = entry.skill.based_on;
    if (name === "sk-up-take") {
      // The source's newer version, with the copy's own words put back, compared with the copy as it is in use now.
      const [incoming, mine, cases] = await Promise.all([readSourceFields(project, scope, { skill_id: skillId }), readSource(project, entry.skill), listCases(project, scope, skillId)]);
      edit.opened({ scope, kind: "own", skill_id: skillId, fields: incoming.fields, live: fieldsOfSource(mine), source: incoming.source, replacements: incoming.replacements, name: entry.name, cases }, "compare");
      return true;
    }
    if (name === "sk-up-later" && based?.newer_version) { await dismissSource(project, scope, skillId, based.newer_version); await c.reload(); draw("detail"); return true; }
    if (name === "sk-up-see" && based) {
      if (c.upstream.has(entry.key)) { c.upstream.delete(entry.key); draw(); return true; }
      const source = c.skills().find(item => item.skill.ref.install_id === based.source.install_id && item.skill.ref.skill_id === based.source.skill_id);
      if (!source) return true;
      const [mine, theirs] = await Promise.all([readSource(project, entry.skill), readSource(project, source.skill)]);
      c.upstream.set(entry.key, diffOf(textOf({ ...mine, when_not_to_use: mine.when_not_to_use ?? "" }), textOf({ ...theirs, when_not_to_use: theirs.when_not_to_use ?? "" })));
      draw();
    }
    return true;
  }

  /** What goes in a Skill's detail under 08's heading: a source's newer version, whose it is. */
  function decorate(box: HTMLElement, entry: SkillEntry): void {
    const based = entry.skill.based_on;
    const top = [based?.newer_version ? upstreamMarkup(based.source.name, c.upstream.get(entry.key)) : "", ownership(entry.key, c.isMine(entry.skill))].join("");
    box.querySelector(":scope > header")?.insertAdjacentHTML("afterend", top);
  }

  return { start, inDetail, decorate };
}
