import { randomUUID } from "node:crypto";
import { rollbackPreservingError, type openHomeBlockDatabase } from "@molis-ai/molis-work-storage";
import { promptDeclarationProblems, type PromptDefinition, type PromptUse, type ResolvedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { promptLayerOf } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { promptErrors, type PromptOwnerRegistration, type PromptUseRecord, type PromptView } from "@molis-ai/molis-work-contracts/services/prompts";
import { composePrompt, fillPrompt, promptHash, replyLanguageLine } from "./text.js";

/** The Home SQLite handle, as the storage package opens it. */
export type PromptDatabase = ReturnType<typeof openHomeBlockDatabase>;

/** How many uses of one prompt are kept. */
export const PROMPT_USES_KEPT = 200;

export const promptKey = (ownerId: string, promptId: string): string => `${ownerId}/${promptId}`;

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

export interface PromptRequest {
  readonly owner_id: string;
  readonly prompt_id: string;
  readonly data: string;
  /** Who is calling, for the record of uses. */
  readonly caller: string;
  /** The reply language's own name (`languages.json`), used when the prompt follows the person's language. */
  readonly language: string;
  /** More of the same owner's instruction prompts, sent first, in order. */
  readonly before?: readonly string[];
  /** Values the program computes for the bodies' `{{name}}` places. */
  readonly params?: Readonly<Record<string, string | number>>;
  /**
   * The calling installation's own declarations, chosen by the Host from the running definition. The register's shared view of an owner may
   * show another installation's, which are not this call's to send. Absent: the owner's registered ones.
   */
  readonly declared?: readonly PromptDefinition[];
}

/** A resolved call, and the record of it: written once, when the caller says the call was dispatched. */
export interface PreparedPrompt extends ResolvedPrompt {
  recordUse(): void;
}

interface Edit { key: string; revision: number; base_hash: string; body: string; updated_at: string; actor_id: string }

/**
 * The Home's one register of prompts (specs/prompt-governance §3.2). Owners register what they ship, in memory, renewed each time the Host
 * or a plugin starts. The person's edits are kept beside it by owner and prompt, so they outlive an uninstalled plugin and come back with
 * it. Every text a model is told comes out of `prepare` or `inForce`: what is not registered is refused, never passed through.
 */
export class PromptRegister {
  private readonly owners = new Map<string, PromptOwnerRegistration>();
  private readonly scopes = new Map<string, Map<string, PromptOwnerRegistration>>();
  private readonly hashes = new WeakMap<object, string>();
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
  register(registration: PromptOwnerRegistration, scope = ""): void {
    const problems: string[] = [], ids = new Set<string>();
    const origin = registration.source.kind === "plugin" ? "plugin" : "platform";
    for (const prompt of registration.prompts) {
      problems.push(...promptDeclarationProblems(prompt, origin));
      if (typeof prompt.body !== "string") problems.push(`Prompt ${prompt.prompt_id}: no body`);
      if (ids.has(prompt.prompt_id)) problems.push(`Prompt ${prompt.prompt_id} is declared twice`);
      ids.add(prompt.prompt_id);
    }
    if (problems.length) throw promptErrors.invalid(`${registration.owner_id}: ${problems.join("; ")}`, { owner_id: registration.owner_id });
    const scopes = this.scopes.get(registration.owner_id) ?? new Map<string, PromptOwnerRegistration>();
    scopes.set(scope, registration);
    this.scopes.set(registration.owner_id, scopes);
    this.refresh(registration.owner_id);
  }

  unregister(ownerId: string, scope = ""): void {
    this.scopes.get(ownerId)?.delete(scope);
    this.refresh(ownerId);
  }

  /** Settings share one editable key across installations: the running ones' declarations come first, then whatever only a stopped one has. */
  private refresh(ownerId: string): void {
    this.generation = randomUUID();
    const declared = [...(this.scopes.get(ownerId)?.values() ?? [])];
    if (!declared.length) { this.scopes.delete(ownerId); this.owners.delete(ownerId); return; }
    const running = declared.filter(owner => owner.source.kind !== "plugin" || owner.source.state !== "disabled");
    const preferred = running.length ? running : declared, prompts = new Map<string, PromptDefinition>();
    for (const owner of [...declared, ...preferred]) for (const prompt of owner.prompts) prompts.set(prompt.prompt_id, prompt);
    this.owners.set(ownerId, { ...preferred.at(-1)!, prompts: [...prompts.values()] });
  }

  registrations(): PromptOwnerRegistration[] { return [...this.owners.values()]; }

  /** One owner's prompts as settings see them, across its installations. */
  registration(ownerId: string): PromptOwnerRegistration | undefined { return this.owners.get(ownerId); }

  has(ownerId: string, promptId: string): boolean { return this.find(ownerId, promptId) !== undefined; }

  /** The declaration settings and calls without their own installation use. */
  definition(ownerId: string, promptId: string): PromptDefinition {
    const prompt = this.find(ownerId, promptId);
    if (!prompt) throw promptErrors.not_found("没有登记这段 Prompt", { key: promptKey(ownerId, promptId) });
    return prompt;
  }

  /** Whether no edit of this prompt may be kept or shown. One not registered here is not known to be. */
  isInternal(key: string): boolean {
    const [ownerId, promptId] = this.split(key);
    return this.find(ownerId, promptId)?.class === "internal";
  }

  /** Every prompt a person may edit, whoever declares it; internal ones are not among them. */
  views(locale?: string): PromptView[] {
    return [...this.owners.values()].flatMap(owner => owner.prompts.filter(prompt => prompt.class !== "internal").map(prompt => this.viewOf(owner, prompt, locale)));
  }

  /** One of them. An internal prompt is answered as if it were not registered: that it exists is not settings' business. */
  view(key: string, locale?: string): PromptView {
    const { owner, prompt } = this.registered(key);
    if (prompt.class === "internal") throw promptErrors.not_found("没有登记这段 Prompt", { key });
    return this.viewOf(owner, prompt, locale);
  }

  /** Save the person's version: the last save wins, as on any one-person machine. */
  save(key: string, body: string, actorId: string, locale?: string): PromptView {
    const { owner, prompt } = this.editable(key);
    if (typeof body !== "string" || !body.trim()) throw promptErrors.invalid("Prompt 不能为空；要回到原来的文字请用“恢复默认”", { key });
    this.writeEdit(key, { body, base_hash: this.hashOf(prompt), actor_id: actorId });
    return this.viewOf(owner, prompt, locale);
  }

  /** Back to the shipped default. The person's versions stay in the history. */
  reset(key: string, actorId: string, locale?: string): PromptView {
    const { owner, prompt } = this.editable(key);
    if (this.edit(key)) this.writeEdit(key, { body: null, base_hash: this.hashOf(prompt), actor_id: actorId });
    return this.viewOf(owner, prompt, locale);
  }

  /** Keep or drop an edit that came from a file or another device, with the default it was written against. */
  bringIn(key: string, edit: { body: string; base_hash: string } | null, actorId: string): number {
    const { prompt } = this.editable(key);
    return this.writeEdit(key, { body: edit?.body ?? null, base_hash: edit?.base_hash ?? this.hashOf(prompt), actor_id: actorId });
  }

  /** The person's saved edit of a prompt, as it was saved. */
  edit(key: string): Edit | null {
    return (this.db.prepare("SELECT * FROM prompt_edits WHERE key = ?").get(key) as Edit | undefined) ?? null;
  }

  /** The text of one prompt as it runs now. `declared` is the calling installation's own declaration, when it has one. No use is recorded. */
  inForce(ownerId: string, promptId: string, declared?: PromptDefinition): PromptInForce {
    const key = promptKey(ownerId, promptId), registered = this.find(ownerId, promptId), prompt = declared ?? registered;
    if (!prompt) throw promptErrors.not_found("没有登记这段 Prompt", { key });
    // Internal by either account: an installation cannot open to edits what another one of the same owner keeps closed, nor the reverse.
    const closed = prompt.class === "internal" || registered?.class === "internal";
    const edited = closed ? null : this.edit(key);
    return { body: edited?.body ?? prompt.body, use: { key, hash: this.hashOf(prompt), user_revision: edited?.revision ?? null } };
  }

  /**
   * What one direct model call sends. The instructions are the system prompt, with the reply language last; the data is the user message and
   * is never mixed into them. The texts are taken now, so an edit saved while the call waits for authority does not change it.
   */
  prepare(request: PromptRequest): PreparedPrompt {
    const read = (promptId: string) => {
      const declared = request.declared?.find(item => item.prompt_id === promptId);
      if (request.declared && !declared) throw promptErrors.not_found("没有登记这段 Prompt", { key: promptKey(request.owner_id, promptId) });
      const prompt = declared ?? this.definition(request.owner_id, promptId);
      if (prompt.kind !== "instruction") throw promptErrors.invalid("这段 Prompt 不是模型调用的指令", { key: promptKey(request.owner_id, promptId) });
      return { prompt, text: this.inForce(request.owner_id, promptId, declared) };
    };
    const before = (request.before ?? []).map(read), own = read(request.prompt_id);
    const parts = [...before, own];
    const bodies = parts.map(part => request.params ? fillPrompt(part.text.body, request.params) : part.text.body);
    const system = composePrompt("", ...bodies, ...(own.prompt.reply_language === "follow" ? [replyLanguageLine(request.language)] : []));
    let recorded = false;
    return { system, user: request.data, use: own.text.use, recordUse: () => {
      // The hook that calls this may be asked more than once (a retried dispatch): one call, one use.
      if (recorded) return;
      recorded = true;
      for (const part of parts) this.recordUse(part.text.use, request.caller);
    } };
  }

  recordUse(use: PromptUse, caller: string): void {
    try {
      this.db.prepare("INSERT INTO prompt_calls(key,at,hash,user_revision,caller) VALUES (?,?,?,?,?)").run(use.key, this.now().toISOString(), use.hash, use.user_revision, caller);
      this.db.prepare("DELETE FROM prompt_calls WHERE key = ? AND rowid NOT IN (SELECT rowid FROM prompt_calls WHERE key = ? ORDER BY at DESC, rowid DESC LIMIT ?)").run(use.key, use.key, PROMPT_USES_KEPT);
    } catch (error) { this.useUnrecorded(use.key, error); }
  }

  uses(key: string, limit = 20): PromptUseRecord[] {
    return this.db.prepare("SELECT key, hash, user_revision, caller, at FROM prompt_calls WHERE key = ? ORDER BY at DESC, rowid DESC LIMIT ?").all(key, limit).map(row => ({
      key: String(row.key), hash: String(row.hash), user_revision: row.user_revision === null ? null : Number(row.user_revision), caller: String(row.caller), at: String(row.at) }));
  }

  /** How many uses each prompt has on record and the last one, by key: one read for a whole list. */
  useCounts(): Map<string, { count: number; last_at: string }> {
    return new Map(this.db.prepare("SELECT key, COUNT(*) AS count, MAX(at) AS last_at FROM prompt_calls GROUP BY key").all()
      .map(row => [String(row.key), { count: Number(row.count), last_at: String(row.last_at) }]));
  }

  private viewOf(owner: PromptOwnerRegistration, prompt: PromptDefinition, locale?: string): PromptView {
    const key = promptKey(owner.owner_id, prompt.prompt_id), edited = this.edit(key), hash = this.hashOf(prompt), [used] = this.uses(key, 1);
    return {
      key, owner_id: owner.owner_id, source: structuredClone(owner.source), prompt_id: prompt.prompt_id, kind: prompt.kind, class: prompt.class,
      reply_language: prompt.reply_language, ...(prompt.kind === "agent" ? { layer: promptLayerOf(prompt) } : {}), ...this.words(owner, prompt, locale),
      default_hash: hash, default_body: prompt.body, effective: edited ? "user" : "default", body: edited?.body ?? prompt.body,
      ...(edited ? { user: { revision: edited.revision, base_hash: edited.base_hash, updated_at: edited.updated_at } } : {}),
      default_updated: edited !== null && edited.base_hash !== hash,
      ...(used ? { last_used: { at: used.at, hash: used.hash, user_revision: used.user_revision, caller: used.caller } } : {}),
    };
  }

  private writeEdit(key: string, edit: { body: string | null; base_hash: string; actor_id: string }): number {
    const at = this.now().toISOString();
    return this.transaction(() => {
      const { next } = this.db.prepare("SELECT COALESCE(MAX(revision), 0) + 1 AS next FROM prompt_edit_history WHERE key = ?").get(key) as { next: number };
      if (edit.body === null) this.db.prepare("DELETE FROM prompt_edits WHERE key = ?").run(key);
      else {
        this.db.prepare(`INSERT INTO prompt_edits(key,revision,base_hash,body,updated_at,actor_id) VALUES (?,?,?,?,?,?)
          ON CONFLICT(key) DO UPDATE SET revision=excluded.revision, base_hash=excluded.base_hash, body=excluded.body, updated_at=excluded.updated_at, actor_id=excluded.actor_id`)
          .run(key, next, edit.base_hash, edit.body, at, edit.actor_id);
      }
      this.db.prepare("INSERT INTO prompt_edit_history(key,revision,action,body,base_hash,at,actor_id) VALUES (?,?,?,?,?,?,?)")
        .run(key, next, edit.body === null ? "reset" : "save", edit.body, edit.base_hash, at, edit.actor_id);
      return Number(next);
    });
  }

  private editable(key: string): { owner: PromptOwnerRegistration; prompt: PromptDefinition } {
    const found = this.registered(key);
    if (found.prompt.class === "internal") throw promptErrors.internal("这段 Prompt 由系统使用，不能改写", { key });
    return found;
  }

  private registered(key: string): { owner: PromptOwnerRegistration; prompt: PromptDefinition } {
    const [ownerId, promptId] = this.split(key), owner = this.owners.get(ownerId);
    return { owner: owner!, prompt: this.definition(ownerId, promptId) };
  }

  private split(key: string): [string, string] {
    const slash = key.indexOf("/");
    return slash > 0 ? [key.slice(0, slash), key.slice(slash + 1)] : ["", key];
  }

  private find(ownerId: string, promptId: string): PromptDefinition | undefined {
    return this.owners.get(ownerId)?.prompts.find(prompt => prompt.prompt_id === promptId);
  }

  private hashOf(prompt: PromptDefinition): string {
    let hash = this.hashes.get(prompt);
    if (!hash) { hash = promptHash(prompt.body); this.hashes.set(prompt, hash); }
    return hash;
  }

  private transaction<T>(run: () => T): T {
    if (this.db.isTransaction) return run();
    this.db.exec("BEGIN IMMEDIATE");
    try { const result = run(); this.db.exec("COMMIT"); return result; } catch (error) { rollbackPreservingError(error, () => this.db.exec("ROLLBACK")); throw error; }
  }
}
