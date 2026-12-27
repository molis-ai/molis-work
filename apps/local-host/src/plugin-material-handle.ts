import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BlobSource } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import type { MaterialSource } from "@molis-ai/molis-work-contracts/services/materials";
import { nonBlockingStub } from "./extension-host/peer.js";

/** What a member of a plugin's handle answers, asked without holding the Host while the plugin's worker is busy. */
async function asked<Answer>(owner: object, member: () => Answer): Promise<Awaited<Answer>> {
  const remote = nonBlockingStub(member);
  return await (remote ? remote([]) : member.call(owner)) as Awaited<Answer>;
}

function opened(blob: BlobSource): AsyncIterator<Uint8Array> {
  const parts = (async () => {
    const stream = await asked(blob, blob.stream);
    if (!stream || typeof stream[Symbol.asyncIterator] !== "function") {
      throw new ActionError("material.invalid_data", "Material handle did not answer a stream", { text_key: "common.error.invalid" });
    }
    const iterator = await asked(stream, stream[Symbol.asyncIterator]);
    if (typeof iterator?.next !== "function") throw new ActionError("material.invalid_data", "Material stream has no iterator", { text_key: "common.error.invalid" });
    return iterator;
  })();
  // A reader that left before the first part still leaves this one answer behind.
  parts.catch(() => {});
  return {
    next: async () => (await parts).next(),
    return: async () => await (await parts).return?.() ?? { done: true, value: undefined },
  };
}

/**
 * A file a plugin hands in to be read, as the material service takes it. Its own handle is opened over the plugin's channel, and a plugin
 * whose worker is busy must not hold the Host meanwhile: the channel knows its stubs by identity (`extension-host/peer.ts`), so this is done
 * here, where the Host meets the plugin, and the service reads every handle alike. A source without a handle goes through as it is and is
 * refused there.
 */
export function pluginMaterialSource(source: MaterialSource): MaterialSource {
  // The value is a plugin's: what is no source at all is refused by the service as well, not here.
  const blob = (source as MaterialSource | null | undefined)?.blob;
  if (typeof blob?.stream !== "function") return source;
  return { file_name: source.file_name, blob: { info: blob.info, stream: () => ({ [Symbol.asyncIterator]: () => opened(blob) }) } };
}
