import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { skillErrors } from "@molis-ai/molis-work-contracts/services/skills";
import { CharacterScan } from "./character-import-scan.js";
import { pickLocalDirectory } from "./directory-picker.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";

type Who = { actor_id: string; project_id: string };
const TTL = 5 * 60_000;
const refused = () => skillErrors.import_source_unavailable("Skill directory grant expired or used", { key: "workbench.settings-skills.directory-expired" });

/** A picker result is read-only, bound to one person/project and consumed by one preview. It is never a plugin directory grant. */
export class SkillImportDirectories {
  private readonly grants = new Map<string, Who & { root: string; expires: number; dev: number; ino: number }>();
  constructor(private readonly pick = pickLocalDirectory, private readonly now = Date.now) {}

  async select(who: Who, beforeEffect: () => Promise<void>, signal?: AbortSignal) {
    await beforeEffect();
    const result = await this.pick(readWorkbenchText("workbench.settings-skills.directory-prompt"), signal);
    await beforeEffect();
    signal?.throwIfAborted();
    // Reopening the chooser replaces this person's previous unused choice in this project, including on cancellation.
    for (const [id, grant] of this.grants) if (grant.expires <= this.now() || grant.actor_id === who.actor_id && grant.project_id === who.project_id) this.grants.delete(id);
    if (result.status === "cancelled") return { status: "cancelled" as const };
    if (result.status !== "picked") throw skillErrors.import_source_unavailable("Skill directory picker unavailable", { key: "workbench.settings-skills.directory-unavailable" });
    const root = realpathSync(result.path), stat = lstatSync(root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw refused();
    const directory_id = randomUUID();
    if (this.grants.size >= 32) this.grants.delete(this.grants.keys().next().value!);
    this.grants.set(directory_id, { ...who, root, expires: this.now() + TTL, dev: stat.dev, ino: stat.ino });
    return { status: "picked" as const, directory_id };
  }

  read(id: string, who: Who) {
    const grant = this.grants.get(id);
    if (!grant || grant.actor_id !== who.actor_id || grant.project_id !== who.project_id) throw refused();
    this.grants.delete(id);
    const stat = lstatSync(grant.root, { throwIfNoEntry: false });
    if (grant.expires <= this.now() || !stat?.isDirectory() || stat.isSymbolicLink() || stat.dev !== grant.dev || stat.ino !== grant.ino || realpathSync(grant.root) !== grant.root) throw refused();
    const scan = new CharacterScan("codex", { followSkillRootLinks: false });
    scan.allow(grant.root);
    scan.scanSkills(grant.root);
    // Never import a partial snapshot when any path could not be safely read.
    if (scan.outsideSelectedRoots || scan.incomplete || scan.skills.some(skill => skill.incomplete)) throw skillErrors.import_source_unavailable("Skill directory scan incomplete or outside selection", { key: "workbench.settings-skills.directory-incomplete" });
    return { root: grant.root, skills: scan.skills };
  }
}
