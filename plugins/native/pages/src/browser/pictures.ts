import { dataPicture, mapPictures, isPictureRef, pictureDigest, pictureSources } from "../picture-refs.js";
import type { PagesPictures } from "../editor-pictures.js";
import type { PagesHost, PagesRequest } from "./dom.js";

/** The library's pictures as this page reaches them, and a body's two forms: with references, and with the pictures themselves. */
export interface PagePictures extends Omit<PagesPictures, "refused" | "leftBehind" | "failed"> {
  /** The body to send: a picture still whole in it (pasted from elsewhere, taken from a fixed version) is kept first. */
  stored<T>(body: T): Promise<T>;
  /** The body for a file or a print, and how many of its pictures could not be read. */
  whole<T>(body: T): Promise<{ readonly body: T; readonly missing: number }>;
}

const AT_ONCE = 4;

export function pagePictures(request: PagesRequest, host: Pick<PagesHost, "pluginRoute" | "loadMedia">): PagePictures {
  /** Pictures that reached the page but not the library, such as those of a shared document this person may only read. */
  const unkept = new Map<string, string>();
  const read = async (ref: string) => unkept.get(ref) ?? (await request<{ src: string }>("GET", `/pictures/${pictureDigest(ref)}?whole=1`)).src;
  const add = async (src: string) => (await request<{ src: string }>("POST", "/pictures", { src })).src;
  const replace = async <T>(body: T, wanted: (src: string) => boolean, change: (src: string) => Promise<string>): Promise<T> => {
    const changed = new Map<string, string>(), waiting = pictureSources(body).filter(wanted);
    // A few at a time: one by one keeps the person waiting, all at once holds every picture several times over in memory.
    await Promise.all(Array.from({ length: AT_ONCE }, async () => { for (let src; (src = waiting.shift()) !== undefined;) changed.set(src, await change(src)); }));
    return changed.size ? mapPictures(body, src => changed.get(src) ?? src) : body;
  };
  return {
    read, add,
    show(image, ref) {
      const src = unkept.get(ref);
      if (src) image.src = src;
      else host.loadMedia(image, host.pluginRoute("/pages/pictures/" + pictureDigest(ref)));
    },
    async missing(refs) { return refs.length ? (await request<{ missing: string[] }>("POST", "/pictures/missing", { srcs: [...refs] })).missing : []; },
    arrived(ref, src) { unkept.set(ref, src); },
    stored: body => replace(body, src => dataPicture(src) !== null, add),
    async whole(body) {
      let missing = 0;
      const next = await replace(body, isPictureRef, ref => read(ref).catch(() => { missing += 1; return ref; }));
      return { body: next, missing };
    },
  };
}
