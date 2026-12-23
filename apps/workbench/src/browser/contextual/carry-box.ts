import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { webPageAddress } from "@molis-ai/molis-work-contracts/platform/object-link";
import type { ComposerReference } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import type { BarReceiver } from "../plugin-frame/composer-bridge.js";
import { givenTo, type DiscussionGiven } from "../side-tools/discussion/given.js";
import { inHand, selectionMaterial } from "./api.js";
import type { CarryPorts } from "./carry-loader.js";
import { asWords, linkedPage } from "./carry-web.js";

/**
 * The message box as a place to put things (119-5). It has one receiver at a time — the Assistant, the page in front (a Coding session), or
 * the discussion — and what is let go there goes to that one, never to another: a page gets references only, which its target reads again at
 * send; the discussion gets words as a quote, and says where they came from only to who may read that. Somebody else's words never go into
 * the text (S-13), and nothing is sent. The discussion open on the right has a box of its own.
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
/** What is carried: something in hand in the workbench, or files from outside the window. */
type Carried = SurfaceFocus | "files";

const ISLAND = "[data-assistant-island]", receiverNow = () => document.querySelector<HTMLElement>(ISLAND)?.dataset.receiver;

const objectsOf = (focus: SurfaceFocus): readonly SurfaceFocus["object"][] | null => linkedPage(focus) ? null : focus.granularity === "object" ? [focus.object]
  : focus.granularity === "objects" && focus.targets.every(target => target.ref) ? focus.targets.map(target => target.ref!) : null;

const giveTo = (name: string) => globalThis.t.text("workbench.carry.give-to", { name });
const refusing = (name: string, title: string, why: string, current: () => boolean, ports: CarryPorts): MessageBox =>
  ({ assistant: false, name, title, refused: why, checks: false, current, refuses: async () => why, put: async () => ports.refused(why, "") });

export function messageBox(carried: Carried, ports: CarryPorts): MessageBox {
  const receiver = receiverNow();
  if (receiver === "discussion") return discussionBox(carried, ports, () => receiverNow() === "discussion", "[data-assistant-composer]");
  if (receiver !== "page") return assistantBox(carried, ports);
  const page = globalThis.molisBarReceivers?.front(), box = page?.box?.();
  // The box still says a page's while the workbench turns to another one: what is let go then is nobody else's.
  if (!page || page.box && !box) return refusing("", globalThis.t.text("workbench.carry.checking"), globalThis.t.text("workbench.carry.nowhere"), () => false, ports);
  return pageBox(page, box ?? null, carried, ports);
}

function said(name: string, undo: () => void, ports: CarryPorts) {
  // The box makes room for what came first: the line that says so then stands clear of it.
  const box = document.querySelector(ISLAND);
  requestAnimationFrame(() => void Promise.allSettled((box?.getAnimations({ subtree: true }) ?? []).map(one => one.finished))
    .then(() => ports.said(globalThis.t.text("workbench.carry.in-receiver", { name }), undo, ISLAND)));
}

/** Whose words: an answer of the person's own assistant, which nobody else has, or something with an owner that can be asked. A page of the web has none. */
const given = (carried: SurfaceFocus): DiscussionGiven | null => {
  const objects = objectsOf(carried), { kind, id } = carried.object;
  return objects ? { objects: objects.map(({ kind, id, title }) => ({ kind, id, label: title || id })) }
    : { text: selectionMaterial(asWords(carried), "").text, source: kind === "assistant_reply" ? { kind: "assistant" } : webPageAddress(carried.object) ? { kind: "none" } : { kind: "object", subject: { kind, id } } };
};
/** What a message has no place for yet: it brings what the project's plugins have, by its owner's name, and no files. */
const FILES = ["workspace_file", "workspace_folder", "shelf_item"];
/** The box of the discussion on the right. */
export const DOCK = "[data-discussion-dock-form]";

/** The conversation open in the discussion. `mine`: whether the box it is written in is still the discussion's; `field`: that box. */
export function discussionBox(carried: Carried, ports: CarryPorts, mine = () => Boolean(document.querySelector(DOCK)?.checkVisibility()), field = "[data-discussion-dock-input]"): MessageBox {
  const text = globalThis.t.text, room = globalThis.molisWorkDiscussion, name = room?.activeTitle() || text("workbench.discussion.main-title");
  const files = carried === "files" || Boolean(objectsOf(carried)?.some(object => FILES.includes(object.kind)));
  const what = files ? null : given(carried as SurfaceFocus), box = what && room && givenTo(room.intake)(what);
  if (!box) return refusing(name, giveTo(name), files ? text("workbench.carry.no-files") : text("workbench.carry.not-taken", { name }), mine, ports);
  // While a conclusion is written in its place, what is put there would not be seen. Gone to look something up, or with the panel away, the box is there.
  const covered = () => room!.intake.state.note && !document.querySelector(field)?.checkVisibility() ? text("workbench.carry.writing-conclusion") : null;
  return { assistant: false, name, title: giveTo(name), checks: true, current: () => mine() && box.current(), refuses: async () => covered() ?? box.refuses(),
    async put() {
      const why = covered();
      if (why) { ports.refused(why, ""); return; }
      const { added, refused, undo } = await box.put();
      if (added) said(name, undo, ports); else ports.refused(refused || text("workbench.carry.already-there"), "");
    } };
}

/** The Assistant, also while the box is somebody else's: it then turns to the Assistant, where what came is seen (`ask`). */
export function assistantBox(carried: Carried, ports: CarryPorts): MessageBox {
  // A work of another executor's, or with a role of its own, is named on the box; plain, it is the Assistant's.
  const own = !receiverNow(), plain = globalThis.t.text("workbench.common.assistant");
  const name = own && document.querySelector("[data-assistant-composer] .mw-composer__to .mw-tag > :is(button, span)")?.textContent?.trim() || plain;
  const open = (detail: object) => document.dispatchEvent(new CustomEvent("molis:assistant-open", { cancelable: true, detail: { ...detail, open: false, ask: true } }));
  return { assistant: true, name, title: name === plain ? globalThis.t.text("workbench.carry.say") : giveTo(name), checks: false, current: () => !receiverNow(), refuses: async () => null,
    put: async (files = []) => {
      if (carried === "files") { open({ files }); return; }
      const { new: _new, ...given } = inHand(asWords(carried)), { object: { kind, id, title }, granularity } = carried, url = webPageAddress(carried.object);
      // A whole object goes as itself: its owner is asked for its text when the message is sent. Nobody here has a page of the web: what is
      // given is its words or its name, with where it is.
      const detail = url ? { source: given.source, materials: given.materials.map(one => ({ ...one, ...(linkedPage(carried) ? { title: title || id } : {}), url })) }
        : granularity === "object" ? { source: given.source, materials: [{ title: title || id, subject: { kind, id } }] } : given;
      open({ ...detail, placed: (undo: () => void) => said(name, undo, ports) });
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
  const gone = () => globalThis.t.text("workbench.carry.receiver-gone", { name });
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
    body: { reference, input: file ? { ref: { subject, pin: { mode: "current", read_revision: "size:0" } }, mode: "head" } : { subject } },
    headers: { "x-molis-plugin-page": pageId },
  });
  return { kind: "material", title: read.title || title || id, ref: { subject, pin: { mode: "current", read_revision: (file ? read.read_revision : read.revision)! } }, source: reference };
}
