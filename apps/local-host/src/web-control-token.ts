import type { ServerResponse } from "node:http";
import { createHmac, randomBytes } from "node:crypto";
import fs from "node:fs";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import path from "node:path";
import { resolveConfiguredHome } from "./product-home.js";

export const WEB_CONTROL_TOKEN_RELATIVE_PATH = "config/web-control-token";

function validStoredToken(token: string): boolean {
  return token.length >= 32 && token.length <= 512 && !/[\r\n\0]/.test(token);
}

/** A missing credential permits an offline read where supported. A failed read proves nothing about the service. */
export async function readResidentControlToken(home: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const token = (await fs.promises.readFile(path.join(home, WEB_CONTROL_TOKEN_RELATIVE_PATH), { encoding: "utf8", signal })).trim();
    if (validStoredToken(token)) return token;
  } catch (error) {
    signal?.throwIfAborted();
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
  }
  throw new ActionError("actions.service_unavailable", "Cannot read the resident service credential", { text_key: "workbench.http.service-credential-unreadable" });
}

export function resolveWebControlToken(options: {
  controlToken?: string;
  homeDirectory?: string;
  renew?: boolean;
}): string {
  const injected = options.controlToken?.trim();
  if (injected) {
    if (injected.length < 32 || injected.length > 512) {
      throw new Error("Invalid web control token length");
    }
    return injected;
  }
  const home = resolveConfiguredHome(options.homeDirectory);
  const filePath = path.join(home, WEB_CONTROL_TOKEN_RELATIVE_PATH);
  if (!options.renew) try {
    const existing = fs.readFileSync(filePath, "utf8").trim();
    if (validStoredToken(existing)) {
      return existing;
    }
  } catch {
    // First start, or the file is missing.
  }
  const token = randomBytes(32).toString("base64url");
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${token}\n`, { encoding: "utf8", mode: 0o600 });
  return token;
}

/** SYS-14: a fresh challenge authenticates these exact health bytes without disclosing the Home key. */
export function webHealthProof(token: string, challenge: string, body: Buffer | string): Buffer {
  return createHmac("sha256", token).update(challenge + "\n").update(body).digest();
}

export function sendWebHealth(response: ServerResponse, status: number, payload: unknown, token: string, challenge: string | null): void {
  if (challenge !== null && !/^[A-Za-z0-9_-]{43}$/.test(challenge)) { response.writeHead(400); response.end(); return; }
  const body = JSON.stringify(payload);
  const proof = challenge === null ? undefined : webHealthProof(token, challenge, body).toString("base64url");
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "content-length": Buffer.byteLength(body), ...(proof ? { "x-molis-work-proof": proof } : {}) });
  response.end(body);
}
