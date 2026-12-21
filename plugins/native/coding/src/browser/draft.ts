import type { ComposerDraftAdapter } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { sessionTitle, type PagePorts, el, type Api, type Lifetime, type Translate } from "./dom.js";
import { commandPalette, type Command, type PaletteControl, type PalettePorts } from "./actions.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/** The page's own lifetime (packages/ui-host client-lifecycle): its timers end with the page. */
interface DraftLifetime {
  timeout(job: () => void, delay: number): number;
  clearTimeout(timer: number | undefined): void;
  listen(target: EventTarget, type: string, listener: (event: Event) => void): void;
}

/** What the Coding page's client (src/client.ts) hands the composer's draft. */
export interface DraftPorts {
  readonly lifetime: DraftLifetime;
  /** One request to the Coding routes; a failure is an Error. */
  readonly write: (id: string, body: Record<string, unknown>, premise: number) => Promise<unknown>;
  readonly premise: (id: string) => number;
  /** The session's words as the service last confirmed them (a started round clears them there itself); undefined when not known. */
  readonly confirmed: (id: string) => string | undefined;
  readonly input: HTMLTextAreaElement;
  /** The session on show. */
  readonly current: () => string;
  /** The words a session has just sent and not heard of: while the box still holds them they are no draft to save. */
  readonly onTheWay: (id: string) => string | undefined;
  /** Where this window keeps a session's unconfirmed words in sessionStorage. */
  readonly key: (id: string) => string;
  /** Each choice for a session's next round this window holds, by session, under the name it is saved as. */
  readonly choices: Readonly<Record<string, Map<string, unknown>>>;
}

/**
 * The composer's draft and the choices for a session's next round, saved to the session (the session's own service is the one
 * owner, `routes-sessions.ts` `draft:<session_id>`; unified-input-voice K4, #1803 §6 item 10). The platform's composer reaches it
 * through `adapter(id)`: it reads a session's words once that session's first read is in (`claim`), and writes what is typed,
 * throttled, with every choice this window holds for the session in the same PATCH.
 *
 * - The box is a session's once its first read claimed it (`owns`); until then nothing typed or saved goes to it as its words, so
 *   the words of the session before never land there.
 * - Words not yet confirmed by the service are kept in this window's sessionStorage and nowhere else: written as they are typed
 *   (the composer saves a moment later, and a page that goes first must not lose them), removed once the service confirmed them and
 *   the box still holds them, or when the service's own snapshot is adopted. A read finds them only when a save failed (or the page
 *   went before it was answered): then they are put back and saved again; otherwise the service's draft is the one taken.
 * Part of the Coding page bundle (mounted by browser/main/mount-composer.ts); type-checked by tsconfig.browser.json.
 */
export function codingDraft({ lifetime, write, premise, confirmed, input, current, onTheWay, key, choices }: DraftPorts) {
  const drafts = new Map<string, string>(), writes = new Map<string, Promise<unknown>>(), done = Promise.resolve();
  /** Each session's read the composer is waiting on, settled by that session's claim. */
  const waiting = new Map<string, { promise: Promise<string>; resolve: (text: string) => void }>();
  /** One adapter per session for the page's life: the composer keys what it retains for a draft by its adapter. */
  const adapters = new Map<string, ComposerDraftAdapter>();
  // Whose the box is, and whether it holds that session's words yet: it is empty until the composer, mounted or taking the bar back, has read them.
  let owner = "", filled = false, timer: number | undefined;
  const owns = (id: string) => Boolean(id) && owner === id;
  const unconfirmed = (id: string): string | undefined => {
    try { return sessionStorage.getItem(key(id)) ?? undefined; } catch { return undefined; /* storage closed: nothing kept there */ }
  };
  const keep = (id: string, value: string) => { try { sessionStorage.setItem(key(id), value); } catch { /* storage closed: the service write is all there is */ } };
  const confirm = (id: string, value?: string) => { try { if (value === undefined || sessionStorage.getItem(key(id)) === value) sessionStorage.removeItem(key(id)); } catch { /* storage closed */ } };
  const remember = (id: string, value: string) => { drafts.set(id, value); };
  // Typed words are unconfirmed from the keystroke: the box's own session keeps them until a save is confirmed.
  lifetime.listen(input, "input", () => { const id = current(); if (owns(id)) { filled = true; keep(id, input.value); } });
  /**
   * What this window knows of a session's words: the box itself once it holds them (the composer saves what is typed a moment
   * later), else what it last saw or wrote, or what it could not get confirmed.
   */
  const local = (id: string): string | undefined => owns(id) && id === current() && filled ? input.value : unconfirmed(id) ?? drafts.get(id);
  // Saved with the draft: every choice this window holds for the session; picked is a dialog's selection not yet held.
  const save = (id: string, value: string, picked?: Record<string, unknown>): Promise<void> => {
    if (!id) return done;
    // Saved again now, words just sent would be a new draft of what a round is about to take: only the choices are saved.
    const own = (id !== current() || owns(id)) && value !== onTheWay(id);
    if (own) { remember(id, value); keep(id, value); }
    const held = Object.entries(choices).flatMap(([name, map]) => map.has(id) ? [[name, map.get(id)]] : []);
    const body: Record<string, unknown> = structuredClone({ ...(own ? { draft: value } : {}), ...Object.fromEntries(held), ...picked });
    if (!body.configuration) delete body.configuration;
    const observed = premise(id);
    const next = (writes.get(id) ?? done).catch(() => undefined).then(() => write(id, body, observed));
    writes.set(id, next);
    // Confirmed: the words are the service's now, so this window's unconfirmed copy goes (unless newer words replaced it meanwhile).
    return next.then(() => { if (own) confirm(id, value); });
  };
  const wait = (id: string) => {
    // Claimed already (the composer is mounted once the read is in, and takes the bar back after a subtask's): its words are known, those
    // typed but not yet saved first.
    if (owns(id)) return Promise.resolve(unconfirmed(id) ?? drafts.get(id) ?? "");
    let entry = waiting.get(id);
    if (!entry) {
      let resolve!: (text: string) => void;
      const promise = new Promise<string>((done) => { resolve = done; });
      waiting.set(id, entry = { promise, resolve });
    }
    return entry.promise;
  };
  return {
    owns, local, remember, save,
    /** A save that may wait a moment (an answer being typed into a question card): the next one replaces it. */
    later(job: () => void) { lifetime.clearTimeout(timer); timer = lifetime.timeout(job, 400); },
    /** An adopted snapshot supersedes what this window held and the save still waiting; queued writes retain their original premise. */
    adopt(id: string, value: string) { if (id === current()) lifetime.clearTimeout(timer); remember(id, value); confirm(id); },
    /**
     * The session's first read is in: the box is its own. Words this window could not get confirmed win and are saved again; else
     * the service's draft is the session's words. The composer waiting on this session's read gets them.
     */
    claim(id: string, saved?: string) {
      const pending = unconfirmed(id), words = pending ?? saved ?? "";
      remember(id, words);
      owner = id; filled = false;
      waiting.get(id)?.resolve(words);
      waiting.delete(id);
      if (pending !== undefined && pending !== (saved ?? "")) void save(id, pending).catch(() => undefined);
    },
    // Another session is on show: until its first read claims the box, the box is no session's.
    release() { owner = ""; filled = false; },
    /** Words sent from here were taken, though the box they were sent from is gone (the person was elsewhere meanwhile): what still holds just them lets go. */
    async took(id: string, text: string) {
      if (local(id) !== text) return;
      if (owns(id)) { input.value = ""; window.molisFit?.(input); }
      await save(id, "");
    },
    flush() { const id = current(); return owns(id) ? save(id, local(id) ?? "") : done; },
    saveChoices: (id: string) => save(id, local(id) ?? ""),
    // Words put in from elsewhere (review notes handed back, a rework request) go only to the session the box holds.
    async append(id: string, build: (value: string) => string, refusal: string) {
      if (!owns(id)) throw new Error(refusal);
      const value = build(local(id) ?? "");
      input.value = value;
      window.molisFit?.(input);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await save(id, value);
    },
    /**
     * The composer's way to this session's words (`draft.adapter`): read once the session's first read is in, written with the
     * session's choices, and cleared after a send of what the box held then.
     */
    adapter(id: string): ComposerDraftAdapter {
      let one = adapters.get(id);
      if (!one) adapters.set(id, one = {
        read: (signal) => { if (owns(id)) filled = false; return Promise.race([wait(id), new Promise<string>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))]); },
        write: (text) => owns(id) ? save(id, text) : done,
        // After a send: a round that started from these words already cleared them in the session, so only words still there are cleared.
        sent: () => {
          if (!owns(id)) return done;
          if (confirmed(id) !== "") return save(id, "");
          remember(id, "");
          confirm(id);
          return done;
        },
      });
      return one;
    },
  };
}

export type CodingDraft = ReturnType<typeof codingDraft>;

// Merged from browser/commands.ts
export type { Command, SessionLine } from "./actions.js";

export interface CommandPorts extends PalettePorts, Pick<PagePorts, "status"> {
  /** The composer's text area, where "/" typed anywhere on the page starts a command. */
  readonly input: () => HTMLTextAreaElement;
}

export interface CommandsClient {
  readonly openPalette: () => void;
  /** Runs a command, saying in the status line when it failed. */
  readonly run: (command: { readonly run: () => unknown }) => Promise<void>;
}

const editable = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

/**
 * Shortcuts, chosen to stay clear of the browser's and the workbench's own (⌘K search, ⌘F find, tab switching): the palette,
 * stepping through sessions, a command's own keys, and "/" to start a command from anywhere on the page (it opens the composer's
 * own `/` menu, as typing it there does).
 */
function shortcuts(ports: CommandPorts, palette: PaletteControl, run: (command: Command) => Promise<void>) {
  const { lifetime, input, commands, sessions, current, openSession } = ports;
  const step = (delta: number) => {
    const list = sessions(), at = list.findIndex(session => session.session_id === current()), next = list[at < 0 ? 0 : (at + delta + list.length) % list.length];
    if (next) void openSession(next.session_id, sessionTitle(next));
  };
  lifetime.listen(document, "keydown", event => {
    if (!(event instanceof KeyboardEvent)) return;
    const task = input();
    if (!task.isConnected || task.closest("[hidden]")) return;
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.shiftKey && !event.altKey && event.key.toLowerCase() === "p") {
      event.preventDefault();
      if (palette.isOpen()) palette.close();
      else palette.open();
      return;
    }
    if (palette.isOpen() || event.isComposing) return;
    if (mod && event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      step(event.key === "ArrowUp" ? -1 : 1);
      return;
    }
    const byKeys = commands().find(command => command.enabled !== false && command.keys && command.keys.startsWith("Mod+Alt+") && mod && event.altKey && event.code === "Key" + command.keys.slice(-1));
    if (byKeys) {
      event.preventDefault();
      void run(byKeys);
      return;
    }
    if (event.key === "/" && !mod && !event.altKey && !editable(event.target) && !document.querySelector("dialog[open]") && !task.disabled) {
      event.preventDefault();
      task.focus();
      if (task.value) return;
      task.value = "/";
      task.dispatchEvent(new InputEvent("input", { bubbles: true, data: "/", inputType: "insertText" }));
    }
  });
}

/** The command palette and the page's shortcuts, over the one list of commands the composer's `/` offers too. */
export function commandsClient(ports: CommandPorts): CommandsClient {
  const { lifetime } = ports;
  const run = async (command: { readonly run: () => unknown }) => {
    try {
      await command.run();
    } catch (error) {
      if (!lifetime.alive) return;
      ports.status({ error });
    }
  };
  const palette = commandPalette(ports, run);
  shortcuts(ports, palette, run);
  return {
    openPalette: palette.open,
    run,
  };
}

// Merged from browser/inputs.ts
export interface InputValue { draft: string; question_drafts: Record<string, unknown> }
interface InputBase extends InputValue { revision: number }
interface InputState { base: InputBase | null; overwritten: InputBase | null; generation: number; inFlight: { value: InputValue } | null }
export interface InputSnapshot { draft?: string; question_drafts?: Readonly<Record<string, unknown>>; input_revision: number }
interface InputPorts {
 lifetime: Lifetime; root: HTMLElement; current: () => string; api: Api;
 path: (id: string) => string; storageKey: (id: string) => string;
 localDraft: (id: string) => string | undefined; localQuestions: (id: string) => Record<string, unknown> | undefined;
 replace: (id: string, value: InputValue) => void; note: HTMLElement;
 status: PagePorts["status"]; translate: Translate; editing: (id: string) => boolean;
}
export function codingInputs(ports: InputPorts) {
 const {lifetime,root,current,api,path,storageKey,localDraft,localQuestions,replace,note,status}=ports,states=new Map<string, InputState>();
 // A window keeps only words the service has not confirmed (browser/draft.ts): keeping none, its words are the confirmed ones.
 const local=(id: string)=>({draft:localDraft(id)??baseFor(id).base?.draft,question_drafts:localQuestions(id)});
 const readText=ports.translate;
 const copy=<T>(value: T): T=>structuredClone(value),shape=(value: Partial<InputValue>)=>JSON.stringify({draft:value.draft,question_drafts:value.question_drafts||{}});
 const saved=(value: InputSnapshot): InputBase=>({draft:value.draft||'',question_drafts:copy(value.question_drafts||{}),revision:value.input_revision});
 const valid=(value: unknown): value is InputBase=>!!value&&typeof value==="object"&&"revision" in value&&typeof value.revision==="number"&&"draft" in value&&"question_drafts" in value&&Number.isSafeInteger(value.revision)&&value.revision>=0&&typeof value.draft==='string'&&!!value.question_drafts&&typeof value.question_drafts==='object'&&!Array.isArray(value.question_drafts);
 const key=(id: string)=>storageKey(id)+':input-base';
 const persist=(id: string,base: InputBase)=>{try{sessionStorage.setItem(key(id),JSON.stringify(base));}catch{/* The mounted window still retains its original premise. */}};
 const baseFor=(id: string): InputState=>{
  const held=states.get(id);if(held)return held;
  let base: unknown;try{base=JSON.parse(sessionStorage.getItem(key(id))||'null');}catch{/* Ignore unreadable session cache. */}
  const state: InputState={base:valid(base)?base:null,overwritten:null,generation:0,inFlight:null};states.set(id,state);return state;
 };
 const remember=(id: string,base: InputBase,adopt=false)=>{const state=baseFor(id);if(adopt&&JSON.stringify(state.base)!==JSON.stringify(base))state.generation++;state.base=copy(base);persist(id,base);};
 const node=<T extends keyof HTMLElementTagNameMap>(tag: T,text?: string,cls?: string)=>el(tag,text??'',cls);
 const notice=(id: string)=>{
  if(id!==current())return false;
  if(!baseFor(id).overwritten){note.replaceChildren();note.hidden=true;return false;}
  note.hidden=false;
  if(note.querySelector('[data-coding-input-undo]'))return true;
  note.replaceChildren(node('span',uiText.text('coding.input.overwritten')));
  const button=node('button',uiText.text('coding.input.undo'),'mw-btn mw-btn--link');button.type='button';button.dataset.codingInputUndo='';note.append(button);return true;
 };
 const ack=(id: string,revision: number,value: InputValue)=>{
  if(!Number.isSafeInteger(revision)||revision<0)throw new Error(uiText.text('coding.input.invalid-receipt'));
  const state=baseFor(id);if(!state.base||revision>=state.base.revision)remember(id,{...copy(value),revision});notice(id);
 };
 const write=async(id: string,body: Record<string, unknown>,expected?: number,_premise?: number)=>{
  const state=baseFor(id),base=state.base;
  const value: InputValue={draft:typeof body.draft==='string'?body.draft:base?.draft??'',question_drafts:copy((body.question_drafts??base?.question_drafts??{}) as Record<string, unknown>)};
  const fromRevision=expected??base?.revision,pending={value};
  state.inFlight=pending;
  try{
   const payload=fromRevision===undefined?{...body}:{...body,expected_input_revision:fromRevision};
   const result=await api<{input_revision: number; previous_inputs?: InputBase}>(path(id),'PATCH',payload);
   lifetime.assertCurrent();
   const prev=result.previous_inputs;
   state.overwritten=valid(prev)&&fromRevision!==undefined&&prev.revision!==fromRevision&&shape(prev)!==shape(value)?copy(prev):null;
   ack(id,result.input_revision,value);
   return result;
  }
  finally{if(state.inFlight===pending)state.inFlight=null;}
 };
 const undo=async()=>{
  const id=current(),prev=baseFor(id).overwritten;
  if(!prev)return;
  await write(id,{draft:prev.draft,question_drafts:copy(prev.question_drafts)});
  if(!lifetime.alive||id!==current())return;
  baseFor(id).overwritten=null;
  replace(id,copy({draft:prev.draft,question_drafts:prev.question_drafts}));
  notice(id);
  status(uiText.text('coding.input.undone'));
 };
 lifetime.listen(root,'click',event=>{if(event.target instanceof Element&&event.target.closest('[data-coding-input-undo]'))void undo().catch(error=>{if(lifetime.alive)status({error});});});
 return {
  write,notice,premise:(id: string)=>baseFor(id).generation,confirmed:(id: string)=>baseFor(id).base?.draft,
  observe(id: string,value: InputSnapshot){const incoming=saved(value);if(!valid(incoming))throw new Error(readText('coding.input.unreadable'));const state=baseFor(id),mine=local(id),base=state.base;
   if(base&&incoming.revision<base.revision)return;
   if(state.inFlight&&shape(incoming)===shape(state.inFlight.value))return;
   const pristine=base?shape(mine)===shape(base):mine.draft===undefined&&mine.question_drafts===undefined;
   if(pristine&&!ports.editing(id)||shape(mine)===shape(incoming)){remember(id,incoming,true);replace(id,copy(incoming));}
   notice(id);
  },
  accepted(id: string,revision: number | undefined,task: string){const base=baseFor(id).base;if(base&&revision===base.revision+1&&base.draft===task)remember(id,{...base,draft:'',revision});},
 };
}
export type InputEditor = ReturnType<typeof codingInputs>;
