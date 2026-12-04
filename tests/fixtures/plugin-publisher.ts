import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import type { PluginPackageSigner } from "@molis-ai/molis-work-contracts/platform/plugin";

/** A publisher's key pair and its identity, which signs packages in isolated test Homes. */
export function newPublisher(keys = generateKeyPairSync("ed25519")) {
  const spki = keys.publicKey.export({ type: "spki", format: "der" });
  const identity = `ed25519:sha256:${createHash("sha256").update(spki).digest("hex")}`;
  const signer: PluginPackageSigner = { publisher_identity: identity, public_key_spki_base64: spki.toString("base64"), sign: bytes => sign(null, bytes, keys.privateKey) };
  return { identity, signer, keys };
}

/** Repeatable public test identities, used only for packages in isolated acceptance Homes. */
export function fixturePublisher(label: string) {
  const seed = createHash("sha256").update("Molis test publisher: " + label).digest();
  const privateKey = createPrivateKey({ format: "der", type: "pkcs8", key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]) });
  return newPublisher({ privateKey, publicKey: createPublicKey(privateKey) });
}
