import type { EffectiveSetting } from "@molis-ai/molis-work-contracts/platform/settings";
import {
  ASSISTANT_IDENTITY_SETTING, ASSISTANT_PICTURE_BYTES, ASSISTANT_PICTURE_SETTING, type AssistantIdentity, type AssistantPicture,
} from "@molis-ai/molis-work-contracts/services/assistant-identity";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";

const PREFERENCES = "/api/assistant/preferences";
const digestOf = async (bytes: Uint8Array<ArrayBuffer>) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(byte => byte.toString(16).padStart(2, "0")).join("");

/** The person's Assistant as a page changes it. One change after another, each on what the one before left; a refused one leaves the last that was kept. */
export function openAssistantIdentity() {
  let kept: { value: AssistantIdentity; revision: string } | undefined, queue: Promise<unknown> = Promise.resolve();
  const snapshots = async () => (await molisWorkRequest<{ values: EffectiveSetting[] }>(PREFERENCES)).values;
  const settled = (values: readonly EffectiveSetting[], key: string) => {
    const found = values.find(one => one.key === key);
    if (found?.state !== "ok") throw new Error(found?.reason ?? t.text("common.error.unavailable"));
    return found;
  };
  const read = async () => {
    const found = settled(await snapshots(), ASSISTANT_IDENTITY_SETTING);
    kept = { value: found.value as unknown as AssistantIdentity, revision: found.revision };
    return kept.value;
  };
  const put = (key: string, revision: string, value: unknown) => molisWorkRequest(PREFERENCES, { body: {
    key, layer: "personal", expected_revision: revision, change: { set: value }, request_id: crypto.randomUUID() } });
  const inTurn = <T>(run: () => Promise<T>): Promise<T> => { const next = queue.then(run, run); queue = next.catch(() => {}); return next; };
  return {
    read: () => inTurn(read),
    save: (part: Partial<AssistantIdentity>) => inTurn(async () => {
      if (!kept) await read();
      await put(ASSISTANT_IDENTITY_SETTING, kept!.revision, { ...kept!.value, ...part });
      return await read();
    }),
    /** Kept before the record names it, so no page is ever told of a picture that is not there. */
    keepPicture: (picture: AssistantPicture) => inTurn(async () => {
      await put(ASSISTANT_PICTURE_SETTING, settled(await snapshots(), ASSISTANT_PICTURE_SETTING).revision, picture);
    }),
  };
}
export type AssistantIdentityClient = ReturnType<typeof openAssistantIdentity>;

/** How large a side is tried, largest first: a photograph as a PNG may pass the limit at the first. */
const SIDES = [256, 208, 160, 112] as const;

/** The middle of the person's picture as a square PNG within the limit. What is not a picture is refused in words. */
export async function squarePicture(file: Blob): Promise<AssistantPicture> {
  const refused = () => new Error(t.text("workbench.names.picture-unreadable"));
  const image = await createImageBitmap(file).catch(() => { throw refused(); });
  try {
    const side = Math.min(image.width, image.height), canvas = document.createElement("canvas"), pen = canvas.getContext("2d");
    if (!pen || !side) throw refused();
    for (const size of SIDES) {
      canvas.width = canvas.height = size;
      pen.imageSmoothingQuality = "high";
      pen.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, size, size);
      const made = await new Promise<Blob | null>(done => canvas.toBlob(done, "image/png"));
      if (!made) throw refused();
      if (made.size > ASSISTANT_PICTURE_BYTES) continue;
      const bytes = new Uint8Array(await made.arrayBuffer());
      let binary = "";
      for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
      return { sha256: await digestOf(bytes), png: btoa(binary) };
    }
    throw refused();
  } finally { image.close(); }
}
