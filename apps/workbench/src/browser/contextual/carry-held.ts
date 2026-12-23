import type { SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import { linkedPage } from "./carry-web.js";

/**
 * What is held: words, things of the project as themselves, or files off the Shelf (119-5). A file on the Shelf goes where it is let go as
 * what it is there: a message box gets the file, the discussion and a document its words, a page's plugin a copy kept in the project.
 */
type Thing = SurfaceFocus["object"];
export type Carried = SurfaceFocus | "files";

/** The things themselves, one or several; null for words, for a link to the web, which nobody here owns, and for files from outside. */
export const objectsOf = (carried: Carried): readonly Thing[] | null => carried === "files" || linkedPage(carried) ? null : carried.granularity === "object" ? [carried.object]
  : carried.granularity === "objects" && carried.targets.every(target => target.ref) ? carried.targets.map(target => target.ref!) : null;
/** Several things, each as itself. */
export const several = (focus: SurfaceFocus) => focus.granularity === "objects" && whole(focus);
/** Tabs, rows and cards. Things picked on a page that says their words too (`selecting`) stand for those words, and a link to the web goes wherever words go. */
export const whole = (focus: SurfaceFocus) => focus.granularity === "object" && !linkedPage(focus) || focus.granularity === "objects" && focus.activity === "browsing";
/** As it is shown beside the pointer. */
export const nameOf = (focus: SurfaceFocus) => {
  const title = focus.object.title || "";
  return several(focus) ? globalThis.t.text("workbench.carry.several", { title: title || focus.object.id, count: focus.targets.length }) : (focus.selection_text ?? focus.targets.map(target => target.text).join(" ")).replace(/\s+/g, " ").trim() || title;
};

const SHELF = "/api/platform/shelf", SHELVED = "shelf_item";
interface Entry { readonly item_id: string; readonly kind: string; readonly name: string; readonly mime: string; readonly created_at: string; readonly relative_path: string; readonly status: string; readonly words?: boolean; readonly sensitive?: boolean; readonly reference_only?: boolean }
export interface OnShelf {
  readonly id: string;
  readonly name: string;
  readonly image: boolean;
  /** It is text as it lies there, which its owner says: that can be quoted, or go into a document. */
  readonly words: boolean;
  /** Why it goes nowhere: it holds nothing to hand on, or is kept from AI and plugins (C-03). Empty when it can go. */
  readonly why: string;
  /** Its name may be told: a folder, or a file too large to copy, still names something to do. */
  readonly named: boolean;
  file(): Promise<File>;
  text(): Promise<string>;
}

/** Why something stays where it is, in the person's own language. */
export class Stays extends Error {}
export const reasonOf = (error: unknown, otherwise: string) => error instanceof Stays ? error.message : molisWorkRequest.text(error, otherwise) || otherwise;

/** A question asked once; one that failed is asked again. */
export const once = <T>(ask: () => Promise<T>) => {
  let asked: Promise<T> | undefined;
  return () => asked ??= ask().catch(error => { asked = undefined; throw error; });
};

function shelved(entry: Entry | undefined, { id, title }: Thing): OnShelf {
  const text = globalThis.t.text, name = entry?.name || title || id;
  const { kind = "", mime = "", created_at = "" } = entry ?? {};
  const why = !entry ? text("workbench.carry.off-shelf", { name }) : entry.sensitive ? text("workbench.shelf.error.sensitive-processing")
    : kind === "folder" ? text("workbench.carry.whole-folder", { name }) : entry.reference_only ? text("workbench.carry.name-only", { name }) : !entry.relative_path || entry.status === "failed" ? text("workbench.carry.empty-item", { name }) : "";
  const file = once(async () => {
    const response = await molisWorkRequest<Response>(`${SHELF}/items/${encodeURIComponent(id)}/file`, { method: "GET", as: "response" });
    if (!response.ok) throw new Stays(await response.json().then(({ error }: { error?: string }) => error, () => "") || text("workbench.desktop-shelf.file-read-failed"));
    const bytes = await response.blob();
    // The Host sends what it shows in no page as plain bytes: without a type, whoever gets it goes by the name. The same file twice is one.
    return new File([bytes], name, { type: bytes.type === "application/octet-stream" ? "" : bytes.type, lastModified: Date.parse(created_at) || 0 });
  });
  return {
    id, name, why, named: !!entry && !entry.sensitive, image: kind === "image" || mime.startsWith("image/"), words: !!entry?.words, file,
    text: once(async () => {
      const bytes = await (await file()).arrayBuffer();
      let said = "\0";
      try { said = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { /* Text of another encoding, which would come out as gibberish. */ }
      if (said.includes("\0")) throw new Stays(text("workbench.shelf.error.convert-to-text"));
      return said;
    }),
  };
}

const known = new WeakMap<SurfaceFocus, () => Promise<readonly OnShelf[]>>(), found = new WeakMap<SurfaceFocus, readonly OnShelf[]>();
/** The same once it has been read; for what has to be said at once. */
export const shelvedNow = (carried: Carried) => carried === "files" ? undefined : found.get(carried);
/** What is held, off the Shelf: read from it once for a drag. Null for anything that is not all from there. */
export function offShelf(carried: Carried): (() => Promise<readonly OnShelf[]>) | null {
  const objects = objectsOf(carried);
  if (carried === "files" || !objects?.length || objects.some(({ kind }) => kind !== SHELVED)) return null;
  const read = known.get(carried) ?? once(async () => {
    const { materials, results } = await molisWorkRequest<{ materials: Entry[]; results: Entry[] }>(`${SHELF}/`, { method: "GET" }), all = new Map([...materials, ...results].map(entry => [entry.item_id, entry]));
    const items = objects.map(object => shelved(all.get(object.id), object));
    found.set(carried, items);
    return items;
  });
  known.set(carried, read);
  return read;
}
export const shelfSubject = (id: string) => ({ kind: SHELVED, id });
