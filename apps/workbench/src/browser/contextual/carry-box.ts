import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ComposerReference } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { WORKSPACE_FILE_SUBJECT_KIND, WORKSPACE_FOLDER_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { MATERIALS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { KNOWLEDGE_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/knowledge";
import type { SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import type { BarReceiver } from "../plugin-frame/composer-bridge.js";
import { inHand, selectionMaterial } from "./api.js";
import type { CarryPorts } from "./carry-loader.js";

/**
 * The message box as a place to put things (119-5). It has one receiver at a time — the Assistant, the page in front (a Coding session), or
 * the discussion — and what is let go there goes to that one, never to another: a page gets references only, which its target reads again at
 * send. Somebody else's words never go into the text (S-13), and nothing is sent.
 */
export interface MessageBox {
  readonly name: string;
  /** Why it takes nothing of this, or null. Asked while the thing is still over it. */
  refuses(): Promise<string | null>;
  put(): Promise<void>;
}

const text = (key: string, args?: Record<string, string>) => globalThis.t.text("workbench.carry." + key, args);

const objectsOf = (focus: SurfaceFocus): readonly SurfaceFocus["object"][] | null => focus.granularity === "object" ? [focus.object]
  : focus.granularity === "objects" && focus.targets.every(target => target.ref) ? focus.targets.map(target => target.ref!) : null;

const refusing = (name: string, why: string, ports: CarryPorts): MessageBox => ({ name, refuses: async () => why, put: async () => ports.refused(why, "") });

export function messageBox(focus: SurfaceFocus, ports: CarryPorts): MessageBox {
  const receiver = document.querySelector<HTMLElement>("[data-assistant-island]")?.dataset.receiver;
  if (receiver === "discussion") return refusing(globalThis.t.text("workbench.discussion.main-title"), text("not-discussion"), ports);
  if (receiver !== "page") return assistantBox(focus, ports);
  // The box still says a page's while the workbench turns from it: what is let go then is nobody else's.
  const page = globalThis.molisBarReceivers?.front();
  return page ? pageBox(page, focus, ports) : refusing("", text("nowhere"), ports);
}

function said(name: string, undo: () => void, ports: CarryPorts) {
  // The box makes room for what came first: the line that says so then stands clear of it.
  const box = document.querySelector("[data-assistant-island]");
  requestAnimationFrame(() => void Promise.allSettled((box?.getAnimations({ subtree: true }) ?? []).map(one => one.finished))
    .then(() => ports.said(text("in-receiver", { name }), undo, "[data-assistant-island]")));
}

function assistantBox(focus: SurfaceFocus, ports: CarryPorts): MessageBox {
  const name = globalThis.t.text("workbench.common.assistant");
  return { name, refuses: async () => null, put: async () => {
    const { new: _new, ...given } = inHand(focus), { object: { kind, id, title }, granularity } = focus;
    // A whole object goes as itself: its owner is asked for its text when the message is sent.
    const detail = granularity === "object" ? { source: given.source, materials: [{ title: title || id, subject: { kind, id } }] } : given;
    document.dispatchEvent(new CustomEvent("molis:assistant-open", { cancelable: true, detail: { ...detail, open: false, placed: (undo: () => void) => said(name, undo, ports) } }));
  } };
}

/** The page in front, whose own box this one is. What it may read is asked with its authority, so a refusal comes before it is let go. */
function pageBox(page: BarReceiver, focus: SurfaceFocus, ports: CarryPorts): MessageBox {
  const name = (page.options.kind === "ai" && page.options.receiver?.()?.label) || "", objects = objectsOf(focus), box = page.box?.();
  const missing = text("not-taken", { name }), why = (error: unknown) => molisWorkRequest.text(error, missing);
  const takes = Boolean(box?.handle.put && (objects ? page.root.dataset.pluginPage : page.options.excerpts));
  let asked: Promise<ComposerReference[]> | undefined;
  const references = () => asked ??= Promise.all(objects!.map(object => referenceTo(object, page.root.dataset.pluginPage!)));
  return {
    name,
    async refuses() {
      if (!takes) return missing;
      if (objects) try { await references(); } catch (error) { asked = undefined; return why(error); }
      return null;
    },
    async put() {
      if (!takes) { ports.refused(missing, ""); return; }
      // The handle is the one of the draft it was let go on: what takes a while to keep lands there, whoever the box is for by then.
      const { handle, alive } = box!;
      let given: ComposerReference[];
      try {
        await handle.ready();
        given = objects ? await references() : [await excerptOf(page, focus)];
      } catch (error) { ports.refused(alive() ? why(error) : text("receiver-gone", { name }), ""); return; }
      const { added, refused, undo } = alive() ? handle.put!(given) : { added: 0, refused: text("receiver-gone", { name }), undo: () => undefined };
      if (added) said(name, undo, ports); else ports.refused(refused || text("already-there"), "");
    },
  };
}

async function excerptOf(page: BarReceiver, focus: SurfaceFocus): Promise<ComposerReference> {
  const { object: { kind, id, title }, plugin_id } = focus;
  const kept = await page.options.excerpts!.keep({ text: selectionMaterial(focus, "").text, source: { kind, id, ...(title ? { title } : {}), ...(plugin_id ? { plugin_id } : {}) } }, new AbortController().signal);
  return { kind: "material", ref: kept.ref, title: kept.title, from: globalThis.t.text("workbench.context-actions.selection"), source: { capability_id: "composer.excerpt", provider_id: page.key.split(":")[0]! } };
}

/** The object as it is now, read by its owner for the plugin whose page this is; the answer stays in the workbench. */
async function referenceTo({ kind, id, title }: SurfaceFocus["object"], pageId: string): Promise<ComposerReference> {
  const subject: ActionSubject = { kind, id }, file = kind === WORKSPACE_FILE_SUBJECT_KIND || kind === WORKSPACE_FOLDER_SUBJECT_KIND;
  const reference = file ? { capability_id: "materials.read", provider_id: MATERIALS_PROVIDER_ID } : { capability_id: "knowledge.read", provider_id: KNOWLEDGE_PROVIDER_ID };
  const read = await molisWorkRequest<{ title?: string; read_revision?: string; revision?: string }>((document.body.dataset.routePrefix || "") + "/api/host/plugin-page-actions", {
    body: { reference, input: file ? { ref: { subject, pin: { mode: "current", read_revision: "size:0" } }, mode: "head" } : { subject, max_lines: 1 } },
    headers: { "x-molis-plugin-page": pageId },
  });
  return { kind: "material", title: title || read.title || id, ref: { subject, pin: { mode: "current", read_revision: (file ? read.read_revision : read.revision)! } }, source: reference };
}
