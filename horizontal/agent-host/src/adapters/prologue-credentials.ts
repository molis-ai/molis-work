import type { PrologueCredentialInput } from "../inference.js";
import { createHash } from "node:crypto";
import type { ExactRef } from "@prologue/sdk";
import type { AgentMcpOperationControl } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { CredentialChannel, PrologueNodeAdapterOptions } from "./prologue-node-kit.js";
import { agentErrors } from "../errors.js";

/** Prologue's own credential store, as much of it as this bridge needs. */
export interface PrologueCredentialHost {
  writeCredential(input: {
    label: string;
    secret: { plaintext: Uint8Array };
  }, control?: AgentMcpOperationControl): Promise<{ ref: ExactRef<"credential"> }>;
}

/**
 * Hands a key across from Molis Work's secret store to Prologue's.
 *
 * Each Run resolves the current secret so rotation and removal take effect.
 * Within one channel and Work reference, equal secrets share one in-flight exchange.
 * The bridge caches the handle and a digest of the secret.
 * The plaintext bytes are zeroed right after the handover — the string itself
 * cannot be scrubbed in JavaScript, but the buffer that reached Prologue can.
 */
export class PrologueCredentialBridge {
  readonly #host: PrologueCredentialHost;
  readonly #resolve: PrologueNodeAdapterOptions["resolveCredential"];
  readonly #exchanged = new Map<string, { digest: string; result: Promise<ExactRef<"credential">> }>();

  constructor(input: {
    host: PrologueCredentialHost;
    resolve: PrologueNodeAdapterOptions["resolveCredential"];
  }) {
    this.#host = input.host;
    this.#resolve = input.resolve;
  }

  /**
   * A model's key for the runtime, or none for a model reached without one (an empty reference: `auth_mode: "none"`, D-30). Without
   * a key the runtime itself reaches only a loopback address, so no key-less request leaves this machine.
   */
  async modelRefFor(credentialRef: string, resolve = this.#resolve, signal?: AbortSignal): Promise<ExactRef<"credential"> | undefined> {
    return credentialRef === "" ? undefined : this.prologueRefFor(credentialRef, resolve, signal);
  }

  /** Exchange a model credential when the caller requires a key. */
  prologueRefFor(credentialRef: string, resolve = this.#resolve, signal?: AbortSignal): Promise<ExactRef<"credential">> {
    return this.#exchange("model", credentialRef, resolve, signal);
  }

  mcpRefFor(credentialRef: string, control?: AgentMcpOperationControl): Promise<ExactRef<"credential">> {
    return this.#exchange("mcp", credentialRef, this.#resolve, control?.signal, control);
  }

  async #exchange(
    channel: CredentialChannel, credentialRef: string, resolve = this.#resolve, signal?: AbortSignal, control?: AgentMcpOperationControl,
  ): Promise<ExactRef<"credential">> {
    if (resolve === undefined) {
      throw agentErrors.model_credential_unavailable("Credential resolver is not configured", { key: "common.error.unavailable" });
    }
    const check = () => { signal?.throwIfAborted(); control?.assertCurrent?.(); };
    check();
    const plaintext = await resolve(credentialRef, channel, control);
    if (control) await control.beforeDispatch?.();
    check();
    if (credentialRef === "" || plaintext === null || plaintext.trim() === "") {
      const missing = agentErrors.model_credential_unavailable("Credential is unavailable", { key: "workbench.agent-host.error.credential-missing" });
      // The reference stays in the cause for local diagnostics: words and `details` both reach the caller (C-02).
      missing.cause = new Error(`No key for credential reference ${credentialRef}`);
      throw missing;
    }
    const digest = createHash("sha256").update(plaintext).digest("hex");
    const label = `${channel}:${credentialRef}`;
    const cached = this.#exchanged.get(label);
    if (cached?.digest === digest) {
      const ref = await cached.result;
      check();
      if (await resolve(credentialRef, channel, control) !== plaintext) throw agentErrors.model_credential_changed("Credential changed during exchange", { key: "workbench.agent-host.error.credential-changed" });
      check();
      return ref;
    }
    const bytes = new TextEncoder().encode(plaintext);
    const result = this.#host.writeCredential({ label, secret: { plaintext: bytes } }, control)
      .then((snapshot) => snapshot.ref)
      .finally(() => bytes.fill(0));
    this.#exchanged.set(label, { digest, result });
    try {
      const ref = await result;
      check();
      if (await resolve(credentialRef, channel, control) !== plaintext) throw agentErrors.model_credential_changed("Credential changed during exchange", { key: "workbench.agent-host.error.credential-changed" });
      check();
      return ref;
    } catch (error) {
      if (this.#exchanged.get(label)?.result === result) this.#exchanged.delete(label);
      throw error;
    }
  }
}


/** One prepared credential and its rotation/cancellation check for a bounded inference. */
export function prepareInferenceCredential(credentials: PrologueCredentialBridge) {
  return async (input: PrologueCredentialInput, signal: AbortSignal) => {
    const normalize = (value: string | null) => value?.trim() ? value : null;
    signal.throwIfAborted();
    await input.beforeDispatch?.();
    // A model reached without a key (D-30): nothing to exchange, nothing to rotate.
    if (input.credential_ref === "") return { ref: undefined, assertCurrent: async () => signal.throwIfAborted() };
    const snapshot = normalize(await input.resolveCredential(input.credential_ref));
    signal.throwIfAborted();
    const assertCurrent = async () => {
      signal.throwIfAborted();
      if (normalize(await input.resolveCredential(input.credential_ref)) !== snapshot) throw agentErrors.model_credential_changed("Model credential or configuration changed", { key: "workbench.agent-host.error.credential-changed" });
      signal.throwIfAborted();
    };
    if (snapshot === null) throw agentErrors.model_credential_unavailable("Credential is unavailable", { key: "workbench.agent-host.error.credential-missing" });
    const ref = await credentials.prologueRefFor(input.credential_ref, async () => { await assertCurrent(); return snapshot; }, signal);
    return { ref, assertCurrent };
  };
}
