import { ARTIFACT_SUBJECT_KIND, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { webPageAddress } from "@molis-ai/molis-work-contracts/platform/object-link";
import type { ComposerReference } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import type { BarReceiver } from "../plugin-frame/composer-bridge.js";
import { sameFile } from "../browser-utils.js";
import { givenTo, type DiscussionBrings, type DiscussionGiven } from "../side-tools/discussion/given.js";
import { inHand, selectionMaterial } from "./api.js";
import { objectsOf, offShelf, once, reasonOf, shelfSubject, whole, type Carried, type OnShelf } from "./carry-held.js";
import type { CarryPorts } from "./carry-loader.js";
import { asWords, linkedPage } from "./carry-web.js";

/**
 * The message box as a place to put things (119-5). It has one receiver at a time — the Assistant, or the page in front (a Coding session) —
 * and what is let go there goes to that one, never to another: a page gets references only, which its target reads again at send. The
 * discussion on the right has a box of its own: it gets words as a quote, and says where they came from only to who may read that.
 * Somebody else's words never go into the text (S-13), and nothing is sent.
 */
export interface MessageBox {
  /** Whether it is the Assistant's: it then needs no place of its own beside it. */
  readonly assistant: boolean;
  /** As the box itself names who it is for; what it is called among the places; and what it says while the thing is over it. */
  readonly name: string;
  readonly title: string;
  /** Why it takes nothing of this, where that is known without asking. */
  readonly refused?: string;
  /** Whether `refuses` has to ask first: until it answers, nothing says that it can go there. */
  readonly checks: boolean;
  /** Whether the box is still for this one: a page can take it over, or let it go, while the thing is held over it. */
  current(): boolean;
  /** Why it takes nothing of this, or null. Asked while the thing is still over it. */
  refuses(): Promise<string | null>;
  /** `files`: the ones let go, when it is files that are carried. */
  put(files?: readonly File[]): Promise<void>;
}

const ISLAND = "[data-assistant-island]", receiverNow = () => document.querySelector<HTMLElement>(ISLAND)?.dataset.receiver;

const giveTo = (name: string) => globalThis.t.text("workbench.carry.give-to", { name });
const refusing = (name: string, title: string, why: string, current: () => boolean, ports: CarryPorts): MessageBox =>
  ({ assistant: false, name, title, refused: why, checks: false, current, refuses: async () => why, put: async () => ports.refused(why, "") });

export function messageBox(carried: Carried, ports: CarryPorts): MessageBox {
  const receiver = receiverNow();
  if (receiver !== "page") return assistantBox(carried, ports);
  const page = globalThis.molisBarReceivers?.front(), box = page?.box?.();
  // The box still says a page's while the workbench turns to another one: what is let go then is nobody else's.
  if (!page || page.box && !box) return refusing("", globalThis.t.text("workbench.carry.checking"), globalThis.t.text("workbench.carry.nowhere"), () => false, ports);
  return pageBox(page, box ?? null, carried, ports);
}

function said(name: string, undo: () => void, ports: CarryPorts, kept = false) {
  // The box makes room for what came first: the line that says so then stands clear of it.
  const box = document.querySelector(ISLAND);
  requestAnimationFrame(() => void Promise.allSettled((box?.getAnimations({ subtree: true }) ?? []).map(one => one.finished))
    .then(() => ports.said(globalThis.t.text(kept ? "workbench.carry.in-receiver-kept" : "workbench.carry.in-receiver", { name }), undo, ISLAND)));
}

interface Left { readonly item: OnShelf; readonly why: string }
/** `left`: what turned out not to go after all; `kept`: the project keeps a copy of something, which taking it back leaves there. */
type Placed = { readonly added: number; readonly refused?: string; readonly left?: readonly Left[]; readonly kept?: boolean; undo(): void };
/** Each for itself, in order: one that fails does not keep the others out. */
async function eachOf<T>(items: readonly OnShelf[], otherwise: string, run: (item: OnShelf) => Promise<T>) {
  const settled = await Promise.all(items.map(item => run(item).then(value => ({ value }), (error): Left => ({ item, why: reasonOf(error, otherwise) }))));
  return { done: settled.flatMap(one => "value" in one ? [one.value] : []), left: settled.flatMap(one => "why" in one ? [one] : []) };
}
/** Files off the Shelf, each for itself: why one stays, whether the box takes anything at all now, and putting in those that go. */
interface Taker { why(item: OnShelf): string | Promise<string>; ready?(): Promise<string | null>; take(items: readonly OnShelf[]): Promise<Placed> }
function shelfBox(box: Pick<MessageBox, "assistant" | "name" | "title" | "current">, read: () => Promise<readonly OnShelf[]>, { why, ready, take }: Taker, ports: CarryPorts): MessageBox {
  const text = globalThis.t.text, otherwise = () => text("workbench.carry.not-taken", { name: box.name });
  const sorted = once(async () => Promise.all((await read()).map(async item => ({ item, why: item.why || await why(item) }))));
  return { ...box, checks: true,
    async refuses() {
      try { const all = await sorted(); return all.every(one => one.why) ? all[0]!.why : await ready?.() ?? null; } catch (error) { return reasonOf(error, otherwise()); }
    },
    async put() {
      try {
        const all = await sorted(), go = all.filter(one => !one.why), left: Left[] = all.filter(one => one.why);
        if (go.length) {
          const { added, refused, left: more = [], kept, undo } = await take(go.map(one => one.item));
          left.push(...more);
          if (added) said(box.name, undo, ports, kept);
          if (refused || !added && !more.length) ports.refused(refused || text("workbench.carry.already-there"), "");
        }
        if (left.length) {
          const names = left.map(one => one.item.name);
          ports.refused(text("workbench.carry.left-out", { files: globalThis.format?.list ? globalThis.format.list.text(names) : names.join(" · ") }), left[0]!.why);
        }
      } catch (error) { ports.refused(reasonOf(error, otherwise()), ""); }
    } };
}

/** Whose words: an answer of the person's own assistant, which nobody else has, or something with an owner that can be asked. A page of the web has none. */
const given = (carried: SurfaceFocus): DiscussionGiven | null => {
  const objects = objectsOf(carried), { kind, id } = carried.object;
  return objects ? { objects: objects.map(({ kind, id, title }) => ({ kind, id, label: title || id })) }
    : { excerpts: [{ text: selectionMaterial(asWords(carried), "").text, source: kind === "assistant_reply" ? { kind: "assistant" } : webPageAddress(carried.object) ? { kind: "none" } : { kind: "object", subject: { kind, id } } }] };
};
/** What a message has no place for yet: it brings what the project's plugins have, by its owner's name, and no files. What is text on the Shelf goes as a quote. */
const FILES = ["workspace_file", "workspace_folder"];
/** Text that can be read as text. */
const quotable = async (item: OnShelf) => item.words ? item.text().then(said => said.trim() ? "" : globalThis.t.text("workbench.carry.no-words", { name: item.name }), error => reasonOf(error, globalThis.t.text("workbench.desktop-shelf.file-read-failed"))) : globalThis.t.text("workbench.carry.no-files");
/** The box of the discussion on the right. */
export const DOCK = "[data-discussion-form]";

/** The conversation open in the discussion. */
export function discussionBox(carried: Carried, ports: CarryPorts): MessageBox {
  const text = globalThis.t.text, room = globalThis.molisWorkDiscussion, name = room?.activeTitle() || text("workbench.discussion.main-title");
  const mine = () => room === globalThis.molisWorkDiscussion;
  const files = carried === "files" || Boolean(objectsOf(carried)?.some(object => FILES.includes(object.kind))), shelf = offShelf(carried);
  const quotes = shelf && (async () => {
    const taken = await Promise.all((await shelf()).map(async item => item.why || await quotable(item) ? [] : [{ text: await item.text(), source: { kind: "object" as const, subject: shelfSubject(item.id) } }]));
    return { excerpts: taken.flat() };
  });
  const what: DiscussionBrings | null = files ? null : quotes ?? given(carried as SurfaceFocus), box = what && room && givenTo(room.intake)(what);
  if (!box) return refusing(name, giveTo(name), files ? text("workbench.carry.no-files") : text("workbench.carry.not-taken", { name }), mine, ports);
  // While a conclusion is written in its place, what is put there would not be seen. Gone to look something up, or with the panel away, the box is there.
  const plain = { assistant: false, name, title: giveTo(name), current: () => mine() && box.current() };
  const covered = () => !plain.current() || document.querySelector("[data-discussion-pane][data-stepping]") ? text("workbench.carry.not-taken", { name })
    : room!.intake.state.note && !document.querySelector("[data-discussion-input]")?.checkVisibility() ? text("workbench.carry.writing-conclusion") : null;
  if (shelf) return shelfBox(plain, shelf, { why: quotable, ready: async () => covered() ?? box.refuses(),
    take: async () => { const why = covered(); return why ? { added: 0, refused: why, undo: () => undefined } : box.put(); } }, ports);
  return { ...plain, checks: true, refuses: async () => covered() ?? box.refuses(),
    async put() {
      const why = covered();
      if (why) { ports.refused(why, ""); return; }
      const side = document.querySelector("[data-side-block]:not([hidden])");
      const { added, refused, undo } = await box.put();
      if (!added) return ports.refused(refused || text("workbench.carry.already-there"), "");
      if (plain.current() && !document.querySelector(DOCK)?.checkVisibility() && side === document.querySelector("[data-side-block]:not([hidden])")) {
        document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "discussion" } }));
      }
      said(name, undo, ports);
    } };
}

/** What the Shelf knows to be text is given as text: whoever gets it goes by its type or its name, and `LICENSE` or a link has neither. */
const typed = async (item: OnShelf) => {
  const file = await item.file();
  return item.words && !file.type ? new File([file], file.name, { type: "text/plain", lastModified: file.lastModified }) : file;
};

/** The Assistant, also while the box is somebody else's: it then turns to the Assistant, where what came is seen (`ask`). */
export function assistantBox(carried: Carried, ports: CarryPorts): MessageBox {
  // A work of another executor's, or with a role of its own, is named on the box; plain, it is the Assistant's.
  const own = !receiverNow(), plain = globalThis.t.text("workbench.common.assistant");
  const name = own && document.querySelector("[data-assistant-composer] .mw-composer__to .mw-tag > :is(button, span)")?.textContent?.trim() || plain;
  const open = (detail: object) => document.dispatchEvent(new CustomEvent("molis:assistant-open", { cancelable: true, detail: { ...detail, open: false, ask: true } }));
  const box = { assistant: true, name, title: name === plain ? globalThis.t.text("workbench.carry.say") : giveTo(name), current: () => !receiverNow() }, shelf = offShelf(carried);
  // Off the Shelf a file is a file, as from the desktop: a picture is then seen, and a document read.
  if (shelf) return shelfBox(box, shelf, { why: () => "", async take(items) {
    const { done: files, left } = await eachOf(items, globalThis.t.text("workbench.desktop-shelf.file-read-failed"), typed);
    let placed: Placed | undefined;
    if (files.length) open({ files, placed: (undo: () => void, added: number) => { placed = { added, left, undo }; } });
    return placed ?? { added: 0, left, ...(files.length ? { refused: globalThis.t.text("workbench.desktop-shelf.no-message-box") } : {}), undo: () => undefined };
  } }, ports);
  return { ...box, checks: false, refuses: async () => null,
    put: async (files = []) => {
      if (carried === "files") { open({ files }); return; }
      const { new: _new, ...given } = inHand(asWords(carried)), { object: { id, title } } = carried, url = webPageAddress(carried.object);
      // A whole object goes as itself, and so does each of several: its owner is asked for its text when the message is sent. Nobody here has
      // a page of the web: what is given is its words or its name, with where it is.
      const detail = url ? { source: given.source, materials: given.materials.map(one => ({ ...one, ...(linkedPage(carried) ? { title: title || id } : {}), url })) }
        : whole(carried) ? { source: given.source, materials: objectsOf(carried)!.map(({ kind, id, title }) => ({ title: title || id, subject: { kind, id } })) } : given;
      let added: number | undefined;
      open({ ...detail, placed: (undo: () => void, count: number) => { added = count; if (count) said(name, undo, ports); } });
      // Only a thing is known again. Of words, nothing taken is nothing there: a picture picked in a document has none.
      if (!added) ports.refused(globalThis.t.text(added === undefined ? "workbench.desktop-shelf.no-message-box" : whole(carried) ? "workbench.carry.already-there" : "workbench.context-bus.there-nothing-put"), "");
    } };
}

/** The page in front, whose own box this one is. What it may read is asked with its authority, so a refusal comes before it is let go. */
function pageBox(page: BarReceiver, box: ReturnType<NonNullable<BarReceiver["box"]>>, carried: Carried, ports: CarryPorts): MessageBox {
  const name = (page.options.kind === "ai" && page.options.receiver?.()?.label) || "", files = carried === "files", objects = carried === "files" ? null : objectsOf(carried), pageId = page.root.dataset.pluginPage;
  const missing = files ? globalThis.t.text("workbench.carry.no-files") : globalThis.t.text("workbench.carry.not-taken", { name }), why = (error: unknown) => molisWorkRequest.text(error, missing) || missing;
  const takes = Boolean(files ? box && page.options.attachments : box?.handle.put && (objects ? pageId : page.options.excerpts));
  let asked: Promise<ComposerReference[]> | undefined;
  const references = () => asked ??= Promise.all(objects!.map(object => referenceTo(object, pageId!)));
  const current = () => receiverNow() === "page" && globalThis.molisBarReceivers?.front() === page && page.box?.()?.handle === box?.handle;
  const gone = () => globalThis.t.text("workbench.carry.receiver-gone", { name }), shelf = offShelf(carried);
  if (shelf) return shelfBox({ assistant: false, name, title: giveTo(name), current }, shelf, shelfToPage(box, page, pageId, missing, gone, ports), ports);
  return {
    assistant: false, name, title: giveTo(name), ...(takes ? {} : { refused: missing }), checks: takes && Boolean(objects), current,
    async refuses() {
      if (!takes) return missing;
      if (objects) try { await references(); } catch (error) { asked = undefined; return why(error); }
      return null;
    },
    async put(given_files = []) {
      if (!takes) { ports.refused(missing, ""); return; }
      // As if dropped on the box itself: the page reads each one and says on its row what it cannot take.
      if (carried === "files") { if (current()) box!.handle.attach(given_files); else ports.refused(gone(), ""); return; }
      // The handle is the one of the draft it was let go on: what takes a while to keep lands there, whoever the box is for by then.
      const { handle, alive } = box!;
      let given: ComposerReference[];
      try {
        await handle.ready();
        given = objects ? await references() : [await excerptOf(page, carried)];
      } catch (error) { ports.refused(alive() ? why(error) : gone(), ""); return; }
      const { added, refused, undo } = alive() ? handle.put!(given) : { added: 0, refused: gone(), undo: () => undefined };
      if (added) said(name, undo, ports); else ports.refused(refused || globalThis.t.text("workbench.carry.already-there"), "");
    },
  };
}

/** A picture is attached. Anything else goes as the project's own copy, which the plugin reads and everyone in the project can: only text can be kept so, and the Shelf says what cannot. */
function shelfToPage(box: ReturnType<NonNullable<BarReceiver["box"]>>, page: BarReceiver, pageId: string | undefined, missing: string, gone: () => string, ports: CarryPorts): Taker {
  const kept = new Map<string, () => Promise<{ fingerprint: string }>>(), route = (item: OnShelf) => ports.route(`/api/platform/shelf/items/${encodeURIComponent(item.id)}/project-material`);
  const copy = (item: OnShelf) => { const read = kept.get(item.id) ?? once(() => molisWorkRequest<{ fingerprint: string }>(route(item), { method: "GET" })); kept.set(item.id, read); return read(); };
  return {
    why: async item => item.image ? box && page.options.attachments ? "" : missing : !box?.handle.put || !pageId ? missing : copy(item).then(() => "", error => reasonOf(error, missing)),
    async take(items) {
      const { handle, alive } = box!;
      await handle.ready();
      const [texts, pictures] = await Promise.all([
        eachOf(items.filter(item => !item.image), missing, async item => {
          const { reference } = await molisWorkRequest<{ reference: ArtifactReference }>(route(item), { body: { expected_fingerprint: (await copy(item)).fingerprint } });
          return referenceTo({ kind: ARTIFACT_SUBJECT_KIND, id: reference.version_uuid, title: item.name }, pageId!);
        }),
        eachOf(items.filter(item => item.image), missing, item => item.file()),
      ]);
      if (!alive()) return { added: 0, refused: gone(), undo: () => undefined };
      const put = texts.done.length ? handle.put!(texts.done) : { added: 0, undo: () => undefined };
      // One that is in this message already is not put there twice, and taking this back leaves it.
      const fresh = pictures.done.filter(file => !handle.files().some(one => sameFile(one, file)));
      if (fresh.length) handle.attach(fresh);
      return { ...put, added: put.added + fresh.length, left: [...texts.left, ...pictures.left], kept: put.added > 0, undo() { put.undo(); if (fresh.length) handle.attach([], fresh); } };
    },
  };
}

async function excerptOf(page: BarReceiver, focus: SurfaceFocus): Promise<ComposerReference> {
  const { object: { kind, id, title }, plugin_id } = focus;
  const kept = await page.options.excerpts!.keep({ text: selectionMaterial(asWords(focus), "").text, source: { kind, id, ...(title ? { title } : {}), ...(plugin_id ? { plugin_id } : {}) } }, new AbortController().signal);
  return { kind: "material", ref: kept.ref, title: kept.title, from: globalThis.t.text("workbench.context-actions.selection"), source: { capability_id: "composer.excerpt", provider_id: page.key.split(":")[0]! } };
}

/**
 * The object as it is now, read by its owner for the plugin whose page this is; the answer stays in the workbench. Its outline is asked,
 * not its text: a drag that only passes over the box has given nobody anything to read, and leaves no record of a reading.
 */
async function referenceTo({ kind, id, title }: SurfaceFocus["object"], pageId: string): Promise<ComposerReference> {
  const subject: ActionSubject = { kind, id }, file = kind === "workspace_file" || kind === "workspace_folder";
  const reference = file ? { capability_id: "materials.read", provider_id: "system.materials" } : { capability_id: "knowledge.outline", provider_id: "system.knowledge" };
  const read = await molisWorkRequest<{ title?: string; read_revision?: string; revision?: string }>((document.body.dataset.routePrefix || "") + "/api/host/plugin-page-actions", {
    body: { reference, input: file ? { ref: { subject, pin: { mode: "current", read_revision: "size:0" } }, mode: "head" } : { subject } }, readOnly: true,
    headers: { "x-molis-plugin-page": pageId },
  });
  return { kind: "material", title: read.title || title || id, ref: { subject, pin: { mode: "current", read_revision: (file ? read.read_revision : read.revision)! } }, source: reference };
}
