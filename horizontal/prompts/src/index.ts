import { randomUUID } from "node:crypto";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterialText, joinMaterialText, MATERIALS_NOTICE, validMaterialNotices, type PromptNamed, type MaterialNotices, type MaterialText, type OwnedPrompt, promptDeclarationProblems, type PromptDefinition, type PromptUse, type ResolvedPrompt, sameMemoryCards } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { promptLayerOf } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { PROMPT_HASH_PATTERN, promptErrors, type PromptOverridesFile, type PromptOwnerRegistration, type PromptUseRecord, type PromptView } from "@molis-ai/molis-work-contracts/services/prompts";
import type { SkillRef } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { isIsoTimestamp, readFields } from "@molis-ai/molis-work-plugin-sdk";
import type { openHomeBlockDatabase } from "@molis-ai/molis-work-storage";
import { personalConfigReplica, type ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";
import { PROMPT_EDITS_NAMESPACE, PROMPT_RECORD_BYTES, isPromptEditBody, promptRecord, promptSyncBlock, readPromptEdit, writePromptEdit, type PromptEdit } from "./storage.js";
import type { MemoryCardRead } from "@molis-ai/molis-work-contracts/platform/plugin";
import { HABITS_FIELD, type InstructionPart, MEMORY_HABITS, PromptSelection, REPLY_LANGUAGE, composePrompt, fillPrompt, promptHash, replyLanguageLine } from "./text.js";

export { HABITS_FIELD, MEMORY_HABITS, PromptSelection, REPLY_LANGUAGE, composePrompt, fillPrompt, promptHash, replyLanguageLine, instructionBudgetText, PROJECT_GUIDANCE, projectGuidancePrompt, type InstructionPart, type ProjectGuidancePromptEntry } from "./text.js";
export { PROMPT_BASELINE, PROMPT_HOME_TABLES, PROMPT_TABLES_SQL, isPromptEditBody, openOwnPromptTexts } from "./storage.js";

/** The Home SQLite handle, as the storage package opens it. */
export type PromptDatabase = ReturnType<typeof openHomeBlockDatabase>;

/** How many uses of one prompt are kept. */
export const PROMPT_USES_KEPT = 200;

/**
 * Who is changing a prompt, and whether they may change this one. The Host answers from its permission service; the register asks for every
 * write and decides nothing about people itself.
 */
export interface PromptEditor {
  readonly actor_id: string;
  mayEdit(key: string): boolean;
}

export const promptKey = (ownerId: string, promptId: string): string => `${ownerId}/${promptId}`;

const skillRefKey = (ref: SkillRef): string => JSON.stringify([ref.source.kind, ref.source.plugin_id, ref.skill_id]);
const sameSkillRefs = (left: readonly SkillRef[] | undefined, right: readonly SkillRef[] | undefined): boolean => {
  const a = left ?? [], b = right ?? [];
  return a.length === b.length && a.every((item, index) => skillRefKey(item) === skillRefKey(b[index]!));
};

const promptHashes = new WeakMap<object, string>();
function hashOfPrompt(prompt: PromptDefinition): string {
  let hash = promptHashes.get(prompt);
  if (!hash) { hash = promptHash(prompt.body); promptHashes.set(prompt, hash); }
  return hash;
}

function splitPromptKey(key: string): [string, string] {
  const slash = key.indexOf("/");
  return slash > 0 ? [key.slice(0, slash), key.slice(slash + 1)] : ["", key];
}

function editBody(key: string, body: unknown): string {
  if (!isPromptEditBody(body)) throw promptErrors.invalid("Empty prompt override", { key: "workbench.prompts.error.empty" }, { key });
  return body;
}

function assertInternalClause(prompt: OwnedPrompt): void {
  if (prompt.class !== "internal") throw promptErrors.invalid("Only internal clauses may cross owners", { key: "common.error.invalid" });
}

/** What settings call a prompt, in the reader's language. The register holds keys; the Host owns the language files. */
export interface PromptWords {
  (owner: PromptOwnerRegistration, prompt: PromptDefinition, locale?: string): { title: string; purpose: string; used_by: string[] };
}

export interface PromptRegisterPorts {
  words: PromptWords;
  now?: () => Date;
  /** A use that could not be recorded: it never stops the call. */
  useUnrecorded?: (key: string, error: unknown) => void;
}

/** One prompt's text as it is in force: the person's version, or the shipped default. */
export interface PromptInForce {
  readonly body: string;
  readonly use: PromptUse;
}

/** Values the Host computes for an internal body's `{{name}}` places; a person's revision is never filled. */
type PromptParams = Readonly<Record<string, string | number>>;

export interface PromptRequest extends MaterialNotices {
  readonly owner_id: string;
  readonly prompt_id: string;
  readonly data: string;
  /** Who is calling, for the record of uses. */
  readonly caller: string;
  /** The reply language's own name (`languages.json`), used when the prompt follows the person's language. */
  readonly language: string;
  /** Internal clauses selected by Host code, never by a plugin's input. */
  readonly internal?: readonly OwnedPrompt[];
  /** More of the same owner's instruction prompts, sent first, in order. */
  readonly before?: readonly string[];
  /**
   * The bodies of the Skills the instructions follow (`PromptDeclaration.skills`, across `before` then the main instruction, deduplicated
   * in order), read by the caller: this register does not know the Skill catalog. Required when any of those instructions declares any.
   */
  readonly methods?: (refs: readonly SkillRef[]) => readonly string[];
  /**
   * The calling installation's own declarations, chosen by the Host from the running definition. The register's shared view of an owner may
   * show another installation's, which are not this call's to send. Absent: the owner's registered ones.
   */
  readonly declared?: readonly PromptDefinition[];
  /** What the call finds a name for (`PromptCall.names`). */
  readonly names?: PromptNamed;
}

/** A reader reports only the final, nonempty range returned to the model. Delivery still waits for dispatch. */
export interface PromptPageSelection {
  instruction(key: string): void;
  material(id: string, start: number, end: number): void;
}

/** A resolved call, and the record of it: written once, when the caller says the call was dispatched. */
export interface PreparedPrompt extends ResolvedPrompt {
  /** Separate editable instruction pages from short immutable directives and the language tail. */
  instructionParts(): readonly InstructionPart[];
  /** Hold the originals behind references until the next send actually includes one of their pages. */
  deferPages(instructions: Iterable<string>, taskId?: string, attachments?: readonly (MaterialText & { material_id: string })[]): PromptPageSelection;
  /** Record a fixed clause used by an adapter without appending a second copy to system. */
  selectInternal(prompt: OwnedPrompt): void;
  /** Add a fixed runtime clause before the language tail, on the same dispatch. */
  withInternal(prompt: OwnedPrompt, params?: PromptParams): string;
  /** The cards of the person's memory this call goes by and what it names. Absent when it declares none, or does not say what it names: then nothing is asked. */
  readonly goes_by?: { readonly cards: readonly MemoryCardRead[]; readonly names: PromptNamed };
  /**
   * Put what those cards hold into this call: how to use it as a fixed clause, the words as fenced data (S-13). `system` and `user` are read again after
   * it. `stand` is asked again right before each request: false once the person took one of those words back, and then the call is not sent.
   */
  withHabits(lines: readonly string[], stand?: () => boolean): void;
  /** Asked right before a request: whether what `withHabits` put in may still be sent. */
  habitsStand(): boolean;
  /** A request was held back because it no longer might, with none sent before it: the call can be made again without them. */
  readonly habits_gone: boolean;
  /** False while `goes_by` names cards and nobody has asked for them: such a call is not sent. */
  readonly settled: boolean;
  /** Buffer the revisions actually sent. Only the confirmed recipient may commit them. */
  holdForRecipient(): () => void;
  recordUse(call_id?: string): void;
}

interface PromptScope {
  current: PromptOwnerRegistration | undefined;
  concurrent: readonly PromptDefinition[];
}

/** Settings share one editable key across installations. Running declarations take precedence over stopped ones. */
function refreshOwnerScopes(
  owners: Map<string, PromptOwnerRegistration>,
  scopesMap: Map<string, Map<string, PromptScope>>,
  ownerId: string,
  scope: string,
  current: PromptOwnerRegistration | undefined,
  concurrent: readonly PromptDefinition[],
): void {
  const held = scopesMap.get(ownerId) ?? new Map<string, PromptScope>();
  if (current || concurrent.length) held.set(scope, { current, concurrent });
  else held.delete(scope);
  if (held.size) scopesMap.set(ownerId, held);
  else scopesMap.delete(ownerId);
  const scopes = [...held.values()];
  const declared = scopes.flatMap(entry => entry.current ? [entry.current] : []);
  if (!declared.length) { owners.delete(ownerId); return; }
  const running = declared.filter(owner => owner.source.kind !== "plugin" || owner.source.state !== "disabled");
  const preferred = running.length ? running : declared, prompts = new Map<string, PromptDefinition>();
  for (const owner of [...declared, ...preferred]) {
    for (const prompt of owner.prompts) {
      const existing = prompts.get(prompt.prompt_id);
      // Decision 74 ①: an editable scope or second installation may never overwrite an internal prompt across scopes.
      if (existing?.class === "internal" && prompt.class !== "internal") continue;
      prompts.set(prompt.prompt_id, prompt);
    }
  }
  for (const entry of scopes) for (const prompt of entry.concurrent) {
    if (prompt.class === "internal" && prompts.has(prompt.prompt_id)) prompts.set(prompt.prompt_id, prompt);
  }
  owners.set(ownerId, { ...preferred.at(-1)!, prompts: [...prompts.values()] });
}

/** Return only a Host registration. The visible version can omit a key that
 * still belongs to an active project. A caller's own declaration never suffices. */
function findRegisteredDefault(
  scopesMap: Map<string, Map<string, PromptScope>>,
  owner: string,
  id: string,
  selected: PromptDefinition,
): PromptDefinition | undefined {
  if (selected.prompt_id !== id) return undefined;
  const matches = (p: PromptDefinition) => p.prompt_id === id && p.kind === selected.kind && p.body === selected.body
    && p.layer === selected.layer && p.reply_language === selected.reply_language && p.role_id === selected.role_id && p.class === selected.class
    && sameSkillRefs(p.skills, selected.skills) && sameMemoryCards(p.memory_cards, selected.memory_cards);
  for (const { current, concurrent } of scopesMap.get(owner)?.values() ?? []) {
    const held = current?.prompts.find(matches) ?? concurrent.find(matches);
    if (held) return held;
  }
  return undefined;
}

function buildPromptView(
  register: PromptRegister,
  words: PromptWords,
  owner: PromptOwnerRegistration,
  prompt: PromptDefinition,
  locale?: string,
): PromptView {
  const key = promptKey(owner.owner_id, prompt.prompt_id), edited = register.edit(key), hash = hashOfPrompt(prompt), [used] = register.uses(key, 1);
  // The copy that would be sent carries the title in the Home's own language, whoever is reading.
  const blocked = edited ? promptSyncBlock(promptRecord({ owner_id: owner.owner_id, prompt_id: prompt.prompt_id, title: words(owner, prompt).title }, edited)) : null;
  return {
    key, owner_id: owner.owner_id, source: structuredClone(owner.source), prompt_id: prompt.prompt_id, kind: prompt.kind, class: prompt.class,
    reply_language: prompt.reply_language, ...(prompt.kind === "agent" ? { layer: promptLayerOf(prompt) } : {}), ...words(owner, prompt, locale),
    default_hash: hash, default_body: prompt.body, effective: edited ? "user" : "default", body: edited?.body ?? prompt.body,
    ...(edited ? { user: { revision: edited.revision, base_hash: edited.base_hash, updated_at: edited.updated_at } } : {}),
    default_updated: edited !== null && edited.base_hash !== hash,
    ...(blocked ? { sync_blocked: blocked } : {}),
    ...(used ? { last_used: { at: used.at, hash: used.hash, user_revision: used.user_revision, caller: used.caller } } : {}),
  };
}

/**
 * The Home's one register of prompts (specs/prompt-governance §3.2). Owners register what they ship, in memory, renewed each time the Host
 * or a plugin starts. The person's edits are kept beside it by owner and prompt, so they outlive an uninstalled plugin and come back with
 * it. Every text a model is told comes out of `prepare` or `inForce`: what is not registered is refused, never passed through.
 */
export class PromptRegister {
  private readonly owners = new Map<string, PromptOwnerRegistration>();
  // One visible declaration per installation. Older contents can still be running for another project.
  private readonly scopes = new Map<string, Map<string, PromptScope>>();
  private readonly words: PromptWords;
  private readonly now: () => Date;
  private readonly useUnrecorded: (key: string, error: unknown) => void;
  /** Changes whenever what is registered does: a cached answer about what may be edited compares it. */
  generation = randomUUID();

  constructor(private readonly db: PromptDatabase, ports: PromptRegisterPorts) {
    this.words = ports.words;
    this.now = ports.now ?? (() => new Date());
    this.useUnrecorded = ports.useUnrecorded ?? (() => {});
  }

  /** Renew one owner's declaration. An installation registers in its own scope, so another one cannot withdraw it. */
  register(registration: PromptOwnerRegistration, scope = "", concurrent: readonly PromptDefinition[] = []): void {
    const problems: string[] = [], ids = new Set<string>();
    const origin = registration.source.kind === "plugin" ? "plugin" : "platform";
    for (const prompt of registration.prompts) {
      problems.push(...promptDeclarationProblems(prompt, origin));
      if (typeof prompt.body !== "string") problems.push(`Prompt ${prompt.prompt_id}: no body`);
      if (ids.has(prompt.prompt_id)) problems.push(`Prompt ${prompt.prompt_id} is declared twice`);
      ids.add(prompt.prompt_id);
    }
    if (problems.length) throw promptErrors.invalid("Invalid prompt registration", { key: "common.error.invalid" }, { owner_id: registration.owner_id });
    refreshOwnerScopes(this.owners, this.scopes, registration.owner_id, scope, registration, concurrent);
    this.generation = randomUUID();
  }

  /** A replacement can declare nothing while another project still uses a previously registered default. */
  unregister(ownerId: string, scope = "", concurrent: readonly PromptDefinition[] = []): void {
    refreshOwnerScopes(this.owners, this.scopes, ownerId, scope, undefined, concurrent);
    this.generation = randomUUID();
  }

  registrations(): PromptOwnerRegistration[] { return [...this.owners.values()]; }

  /** One owner's prompts as settings see them, across its installations. */
  registration(ownerId: string): PromptOwnerRegistration | undefined { return this.owners.get(ownerId); }

  has(ownerId: string, promptId: string): boolean { return this.find(ownerId, promptId) !== undefined; }

  /** The declaration settings and calls without their own installation use. */
  definition(ownerId: string, promptId: string): PromptDefinition {
    const prompt = this.find(ownerId, promptId);
    if (!prompt) throw promptErrors.not_found("Prompt not registered", { key: "workbench.prompts.error.not-found" }, { key: promptKey(ownerId, promptId) });
    return prompt;
  }

  /** Whether no edit of this prompt may be kept or shown. One not registered here is not known to be. */
  isInternal(key: string): boolean {
    const [ownerId, promptId] = splitPromptKey(key);
    const visible = this.find(ownerId, promptId);
    if (visible) return visible.class === "internal";
    for (const { concurrent } of this.scopes.get(ownerId)?.values() ?? []) {
      if (concurrent.some(prompt => prompt.prompt_id === promptId && prompt.class === "internal")) return true;
    }
    return false;
  }

  /** Every prompt a person may edit, whoever declares it; internal ones are not among them. */
  views(locale?: string): PromptView[] {
    return [...this.owners.values()].flatMap(owner => owner.prompts.filter(prompt => prompt.class !== "internal").map(prompt => buildPromptView(this, this.words, owner, prompt, locale)));
  }

  /** One of them. An internal prompt is answered as if it were not registered: that it exists is not settings' business. */
  view(key: string, locale?: string): PromptView {
    const { owner, prompt } = this.registered(key);
    if (prompt.class === "internal") throw promptErrors.not_found("Internal prompt is not accessible here", { key: "workbench.prompts.error.not-found" }, { key });
    return buildPromptView(this, this.words, owner, prompt, locale);
  }

  /** Save the person's version: the last save wins, as on any one-person machine. */
  save(key: string, body: unknown, by: PromptEditor, locale?: string): PromptView {
    const { owner, prompt } = this.editable(key, by);
    writePromptEdit(this.db, key, { body: editBody(key, body), base_hash: hashOfPrompt(prompt), actor_id: by.actor_id }, this.now);
    return buildPromptView(this, this.words, owner, prompt, locale);
  }

  /** Back to the shipped default. The person's versions stay in the history. */
  reset(key: string, by: PromptEditor, locale?: string): PromptView {
    const { owner, prompt } = this.editable(key, by);
    if (this.edit(key)) writePromptEdit(this.db, key, { body: null, base_hash: hashOfPrompt(prompt), actor_id: by.actor_id }, this.now);
    return buildPromptView(this, this.words, owner, prompt, locale);
  }

  /** Keep an edit that came from a file, with the default it was written against. */
  bringIn(key: string, edit: { body: string; base_hash: string }, by: PromptEditor): number {
    this.editable(key, by);
    return writePromptEdit(this.db, key, { body: editBody(key, edit.body), base_hash: edit.base_hash, actor_id: by.actor_id }, this.now);
  }

  /** The hash of the default a prompt ships now. */
  defaultHash(key: string): string { return hashOfPrompt(this.registered(key).prompt); }

  /** The person's saved edit of a prompt, as it was saved. */
  edit(key: string): PromptEdit | null { return readPromptEdit(this.db, key); }

  /**
   * The text of one prompt as it runs now. `declared` is the calling installation's own declaration, when it has one: it chooses which
   * installation's text is sent, and never stands in for registering. No use is recorded.
   */
  inForce(ownerId: string, promptId: string, declared?: PromptDefinition): PromptInForce {
    const key = promptKey(ownerId, promptId);
    const prompt = declared ? findRegisteredDefault(this.scopes, ownerId, promptId, declared) : this.find(ownerId, promptId);
    if (!prompt) {
      throw promptErrors.not_found("Prompt not registered", { key: "workbench.prompts.error.not-found" }, { key });
    }
    // Internal by either account: an installation cannot open to edits what another one of the same owner keeps closed, nor the reverse.
    const closed = prompt.class === "internal" || (declared !== undefined && this.isInternal(key));
    const edited = closed ? null : this.edit(key);
    return { body: edited?.body ?? prompt.body, use: { key, hash: hashOfPrompt(prompt), user_revision: edited?.revision ?? null } };
  }

  /**
   * What one direct model call sends. The instructions are the system prompt, with the reply language last; the data is the user message and
   * is never mixed into them. The texts are taken now, so an edit saved while the call waits for authority does not change it.
   */
  prepare(request: PromptRequest): PreparedPrompt {
    const read = (promptId: string) => {
      const declared = request.declared?.find(item => item.prompt_id === promptId);
      if (request.declared && !declared) throw promptErrors.not_found("Requested prompt is not declared", { key: "workbench.prompts.error.not-found" }, { key: promptKey(request.owner_id, promptId) });
      const prompt = declared ?? this.definition(request.owner_id, promptId);
      if (prompt.kind !== "instruction") throw promptErrors.invalid("Prompt is not a model instruction", { key: "common.error.invalid" }, { key: promptKey(request.owner_id, promptId) });
      return { prompt, text: this.inForce(request.owner_id, promptId, declared) };
    };
    const own = read(request.prompt_id);
    const internal = (request.internal ?? []).map(prompt => {
      assertInternalClause(prompt);
      return { prompt, text: this.inForce(prompt.owner_id, prompt.prompt_id, prompt) };
    });
    const before = (request.before ?? []).map(read);
    const parts = [...internal, ...before, own];
    const uses = new PromptSelection();
    for (const { text } of parts) {
      if (!uses.add(text.use)) throw promptErrors.invalid("A prompt cannot appear twice in one call", { key: "common.error.invalid" });
    }
    const selectInternal = (prompt: OwnedPrompt, params?: PromptParams) => {
      assertInternalClause(prompt);
      const { body, use } = this.inForce(prompt.owner_id, prompt.prompt_id, prompt);
      const text = params ? fillPrompt(body, params) : body;
      uses.add(use);
      return { key: use.key, body: text };
    };
    let data = request.data, offsets = request.material_notice_offsets ?? [];
    if (!validMaterialNotices(data, offsets)) throw promptErrors.invalid("The request does not contain the declared material notices.", { key: "common.error.invalid" });
    let notice = offsets.length ? selectInternal(MATERIALS_NOTICE) : undefined;
    const deferPages: PreparedPrompt["deferPages"] = (instructions, taskId, attachments) => {
      for (const key of instructions) uses.defer(key);
      const pages = new Map<string, readonly number[]>();
      if (taskId && notice) pages.set(taskId, offsets);
      for (const material of attachments ?? []) {
        const positions = material.material_notice_offsets;
        if (!validMaterialNotices(material.text, positions)) throw promptErrors.invalid("The attachment does not contain the declared material notices.", { key: "common.error.invalid" });
        if (positions?.length) pages.set(material.material_id, positions);
      }
      // All of the attachments and the task share one clause. An inline occurrence is already
      // present on the first send, even if a second copy is waiting behind a reader.
      const clause = notice ?? (pages.size ? selectInternal(MATERIALS_NOTICE) : undefined);
      if (clause && (taskId || !notice)) uses.defer(clause.key);
      return {
        instruction: key => uses.include(key),
        material(id, start, end) {
          if (clause && end > start && pages.get(id)?.some(at => start < at + clause.body.length && end > at)) uses.include(clause.key);
        },
      };
    };
    // The method a button runs is the Skill an Agent reads (`PromptDeclaration.skills`): collect from `before` then the main instruction, deduplicated in order.
    const seenSkills = new Set<string>();
    const followedRefs: SkillRef[] = [];
    for (const { prompt } of [...before, own]) {
      for (const ref of prompt.skills ?? []) {
        const key = skillRefKey(ref);
        if (seenSkills.has(key)) continue;
        seenSkills.add(key);
        followedRefs.push(ref);
      }
    }
    const followed = followedRefs.length ? request.methods?.(followedRefs) : [];
    if (!followed) throw promptErrors.invalid("Missing skill body for instruction", { key: "common.error.invalid" }, { key: promptKey(request.owner_id, request.prompt_id) });
    // Always validate `{{placeholder}}` markers on shipped defaults so unfilled placeholders never leak to models,
    // while leaving user-edited text untouched.
    const instructions = [...parts.map(({ prompt, text }) => ({
      body: text.use.user_revision === null ? fillPrompt(text.body, {}) : text.body,
      ...(prompt.class !== "internal" ? { on_demand_id: text.use.key } : {}),
    })), ...followed.map(body => ({ body }))];
    const tail: InstructionPart[] = [];
    if (own.prompt.reply_language === "follow") {
      const { use } = this.inForce(REPLY_LANGUAGE.owner_id, REPLY_LANGUAGE.prompt_id, REPLY_LANGUAGE);
      uses.add(use);
      tail.push({ prompt_id: REPLY_LANGUAGE.prompt_id, position: "round_tail", body: replyLanguageLine(request.language) });
    }
    const additional = new Map<string, string>();
    const instructionParts = () => [...instructions, ...[...additional.values()].map(body => ({ body })), ...tail];
    const systemText = () => composePrompt("", ...instructionParts().map(part => part.body));
    const withInternal = (prompt: OwnedPrompt, params: PromptParams = {}) => {
      const { body, key } = selectInternal(prompt, params);
      if (!parts.some(part => part.text.use.key === key)) additional.set(key, body);
      return systemText();
    };
    const goes_by = own.prompt.memory_cards?.length && request.names ? { cards: own.prompt.memory_cards, names: request.names } : undefined;
    let settled = !goes_by;
    let stands = () => true, habits_gone = false;
    const withHabits = (lines: readonly string[], stand = stands) => {
      settled = true;
      if (!lines.length) return;
      stands = stand;
      withInternal(MEMORY_HABITS);
      notice ??= selectInternal(MATERIALS_NOTICE);
      const joined = joinMaterialText({ text: data, material_notice_offsets: offsets }, ...(data ? ["\n\n"] : []), fencedMaterialText({ [HABITS_FIELD]: lines }));
      data = joined.text; offsets = joined.material_notice_offsets ?? [];
    };
    // Overflow can introduce a reader after the first send. Bill only the new clause under this same logical call.
    let firstDispatch: string | undefined;
    let held: PromptUse[] | undefined;
    const record = (use: PromptUse) => this.recordUse(use, request.caller, firstDispatch);
    const holdForRecipient = () => {
      const dispatched = held ??= [];
      return () => { dispatched.splice(0).forEach(record); };
    };
    const recordUse = (call_id?: string) => {
      firstDispatch ??= call_id ?? randomUUID();
      uses.sent(use => { if (held) held.push(use); else record(use); });
    };
    return { get system() { return systemText(); }, get user() { return data; }, withInternal, selectInternal, instructionParts, deferPages, ...(goes_by ? { goes_by } : {}), withHabits, habitsStand: () => { const still = stands(); habits_gone ||= !still && firstDispatch === undefined; return still; }, get habits_gone() { return habits_gone; }, get settled() { return settled; }, use: own.text.use, holdForRecipient, recordUse };
  }

  recordUse(use: PromptUse, caller: string, call_id: string = randomUUID()): void {
    try {
      this.db.prepare("INSERT INTO prompt_calls(key,at,hash,user_revision,caller,call_id) VALUES (?,?,?,?,?,?)").run(use.key, this.now().toISOString(), use.hash, use.user_revision, caller, call_id);
      this.db.prepare("DELETE FROM prompt_calls WHERE key = ? AND rowid NOT IN (SELECT rowid FROM prompt_calls WHERE key = ? ORDER BY at DESC, rowid DESC LIMIT ?)").run(use.key, use.key, PROMPT_USES_KEPT);
    } catch (error) { this.useUnrecorded(use.key, error); }
  }

  uses(key: string, limit = 20): PromptUseRecord[] {
    return this.db.prepare("SELECT key, hash, user_revision, caller, call_id, at FROM prompt_calls WHERE key = ? ORDER BY at DESC, rowid DESC LIMIT ?").all(key, limit).map(row => ({
      key: String(row.key), call_id: String(row.call_id), hash: String(row.hash), user_revision: row.user_revision === null ? null : Number(row.user_revision), caller: String(row.caller), at: String(row.at) }));
  }

  /** How many uses each prompt has on record and the last one, by key: one read for a whole list. */
  useCounts(): Map<string, { count: number; last_at: string }> {
    return new Map(this.db.prepare("SELECT key, COUNT(*) AS count, MAX(at) AS last_at FROM prompt_calls GROUP BY key").all()
      .map(row => [String(row.key), { count: Number(row.count), last_at: String(row.last_at) }]));
  }

  private editable(key: string, by: PromptEditor): { owner: PromptOwnerRegistration; prompt: PromptDefinition } {
    const found = this.registered(key);
    if (found.prompt.class === "internal") throw promptErrors.internal("Internal prompts are read-only", { key: "workbench.prompts.error.read-only" }, { key });
    if (!by.mayEdit(key)) throw promptErrors.edit_not_allowed("Prompt edit permission denied", { key: "workbench.prompts.error.edit-denied" }, { key });
    return found;
  }

  private registered(key: string): { owner: PromptOwnerRegistration; prompt: PromptDefinition } {
    const [ownerId, promptId] = splitPromptKey(key), owner = this.owners.get(ownerId);
    return { owner: owner!, prompt: this.definition(ownerId, promptId) };
  }

  private find(ownerId: string, promptId: string): PromptDefinition | undefined {
    return this.owners.get(ownerId)?.prompts.find(prompt => prompt.prompt_id === promptId);
  }
}

const HASH = new RegExp(PROMPT_HASH_PATTERN, "u");
const invalidReplica = () => new ActionError("actions.input_invalid", "Invalid synced prompt override", { text_key: "common.error.invalid" });
const refuseReplica = (): never => { throw invalidReplica(); };

function readReplicaKey(key: string): [string, string] {
  const parts = key.split("/");
  if (parts.length !== 2 || parts.some(part => !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/u.test(part))) throw invalidReplica();
  return [parts[0]!, parts[1]!];
}

function portableOverride(value: unknown, key: string): PromptOverridesFile {
  const file = readFields(value, ["format", "format_version", "exported_at", "overrides"], refuseReplica);
  if (file.format !== "molis.prompt-overrides" || file.format_version !== 1 || !isIsoTimestamp(file.exported_at)
    || file.exported_at.length > 64
    || !Array.isArray(file.overrides) || file.overrides.length !== 1) throw invalidReplica();
  const row = readFields(file.overrides[0], ["owner_id", "prompt_id", "title", "base_hash", "body"], refuseReplica);
  const [owner, prompt] = readReplicaKey(key);
  if (row.owner_id !== owner || row.prompt_id !== prompt || typeof row.title !== "string"
    || !isPromptEditBody(row.body) || typeof row.base_hash !== "string" || !HASH.test(row.base_hash)) throw invalidReplica();
  return { format: "molis.prompt-overrides", format_version: 1, exported_at: file.exported_at,
    overrides: [{ owner_id: owner, prompt_id: prompt, title: row.title, base_hash: row.base_hash, body: row.body }] };
}

/**
 * The person's prompt edits as their other devices see them. They are read and written on `db`, the connection of the sync batch, so each is part
 * of its transaction; the register only says what is declared and what may be edited. An internal prompt is neither sent nor taken (S-protected-prompt-override).
 * Devices may run different releases: an edit written against another default is kept, and shows as “default updated” here.
 */
export function promptEditsReplica(db: ReplicaDatabase, actor: string, spaceId: string, authorize: () => void, prompts: PromptRegister) {
  const registered = (key: string): void => {
    const [owner, prompt] = readReplicaKey(key);
    if (!prompts.has(owner, prompt)) throw new ActionError("actions.unavailable", "Prompt not registered on this device", { text_key: "workbench.prompts.error.device-missing", details: { sync_waiting: true } });
  };
  const assertEditable = (key: string): void => {
    readReplicaKey(key);
    if (prompts.isInternal(key)) throw promptErrors.internal("Sync cannot change internal prompts", { key: "workbench.prompts.error.read-only" }, { key });
  };
  return personalConfigReplica(db, PROMPT_EDITS_NAMESPACE, { spaceId, authorize }, {
    maximumBytes: PROMPT_RECORD_BYTES,
    key: assertEditable,
    // Skip internal or malformed keys before the outbox is read, so a tampered row cannot hold up everything behind it. An edit that may not
    // leave the device is not tried either: a tried and refused one is parked as failed, and would stay parked after the person rewrote it.
    canUpload(key) {
      let owner: string, prompt: string;
      try { [owner, prompt] = readReplicaKey(key); } catch { return false; }
      if (prompts.isInternal(key)) return false;
      // One this device has not registered yet is left to `read`, which says it is waiting for that.
      return !prompts.has(owner, prompt) || !prompts.view(key).sync_blocked;
    },
    read(key) {
      const saved = readPromptEdit(db, key);
      if (!saved || saved.actor_id !== actor) return null;
      registered(key);
      return portableOverride(promptRecord(prompts.view(key), saved), key);
    },
    readReceived: (key, value) => portableOverride(value, key),
    apply(key, value) {
      const existing = readPromptEdit(db, key);
      if (existing && existing.actor_id !== actor) throw new ActionError("actions.forbidden", "Prompt override belongs to another account", { text_key: "common.error.forbidden" });
      assertEditable(key);
      if (value === null && !existing) return;
      registered(key);
      const [incoming] = value === null ? [] : portableOverride(value, key).overrides;
      writePromptEdit(db, key, { body: incoming?.body ?? null, base_hash: incoming?.base_hash ?? prompts.defaultHash(key), actor_id: actor });
    },
  });
}
