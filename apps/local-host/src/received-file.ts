import { createHash } from "node:crypto";
import { open, rm, writeFile } from "node:fs/promises";
import { Readable } from "node:stream";

async function streamToFile(
  body: Readable,
  path: string,
  take: (chunk: Buffer) => void,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const file = await open(path, "wx", 0o600);
  const output = file.createWriteStream({ autoClose: true });
  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false, ended = false;
      const cleanup = () => {
        body.off("data", onData);
        body.off("end", onEnd);
        body.off("error", onError);
        body.off("aborted", onAborted);
        body.off("close", onClose);
        output.off("drain", onDrain);
        output.off("error", onOutputError);
        output.off("finish", onFinish);
        signal?.removeEventListener("abort", onAbort);
      };
      const fail = (error: unknown, drainSource: boolean) => {
        if (settled) return;
        settled = true;
        cleanup();
        // Keep an error sink while the write handle closes so a simultaneous disk error cannot go unhandled.
        output.on("error", () => {});
        if (drainSource) {
          // Leave the HTTP request socket intact and drain remaining bytes unread so the route can still reply 413 JSON.
          if (body.listenerCount("error") === 0) body.on("error", () => {});
          body.resume();
        } else if (!body.destroyed && !body.readableEnded) {
          body.destroy();
        }
        output.destroy();
        reject(error);
      };
      const onDrain = () => { if (!settled) body.resume(); };
      const onData = (chunk: Buffer | string) => {
        if (settled) return;
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        try { take(buffer); }
        catch (error) { fail(error, true); return; }
        if (!output.write(buffer)) body.pause();
      };
      const onEnd = () => {
        if (settled) return;
        ended = true;
        output.end();
      };
      const onFinish = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const onError = (error: unknown) => fail(error, false);
      const onAborted = () => fail(signal?.aborted ? signal.reason : new Error("Upload stream aborted"), false);
      const onClose = () => {
        if (!ended) fail(signal?.aborted ? signal.reason : new Error("Premature close"), false);
      };
      const onOutputError = (error: unknown) => fail(error, false);
      const onAbort = () => fail(signal!.reason, false);

      output.on("drain", onDrain);
      output.on("error", onOutputError);
      output.on("finish", onFinish);
      body.on("data", onData);
      body.on("end", onEnd);
      body.on("error", onError);
      body.on("aborted", onAborted);
      body.on("close", onClose);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();
      else if (body.destroyed && !body.readableEnded) onClose();
      else if (body.readableEnded) onEnd();
    });
  } finally {
    if (!output.closed && !output.destroyed) output.destroy();
    await new Promise<void>(resolve => output.closed ? resolve() : output.once("close", resolve));
  }
}

/**
 * Writes what arrives to a new file as it comes, never holding it whole, and answers its digest and size. More than `max_bytes`, a broken
 * source or a cancelled `signal` leaves no file behind. Exceeding `max_bytes` drains the source instead of destroying it so HTTP callers
 * can still answer with a 413 JSON response.
 */
export async function receiveFile(body: Readable | Buffer, path: string,
  options: { signal?: AbortSignal; max_bytes?: number; too_large?: () => Error } = {}): Promise<{ sha256: string; size_bytes: number }> {
  const hash = createHash("sha256");
  let size = 0;
  const take = (chunk: Buffer) => {
    size += chunk.length;
    if (options.max_bytes !== undefined && size > options.max_bytes) throw options.too_large?.() ?? new RangeError("The file is larger than allowed");
    hash.update(chunk);
  };
  try {
    options.signal?.throwIfAborted();
    if (Buffer.isBuffer(body)) { take(body); await writeFile(path, body, { flag: "wx", mode: 0o600, ...(options.signal ? { signal: options.signal } : {}) }); }
    else await streamToFile(body, path, take, options.signal);
    return { sha256: hash.digest("hex"), size_bytes: size };
  } catch (error) {
    // A file that was there before is not this call's to remove.
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") await rm(path, { force: true });
    throw error;
  }
}
