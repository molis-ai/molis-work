import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export function withBlobTransport(base: typeof fetch): typeof fetch {
  const chunkSize = 4 * 1024 * 1024;
  const blobs = new Map<string, { size: number; ready: boolean; chunks: Map<number, { bytes: Uint8Array; checksum: string }> }>();
  const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

  return async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const method = init?.method ?? 'GET';

    if (!url.pathname.startsWith('/v1/blobs/')) {
      return base(input, init);
    }

    if (url.pathname === '/v1/blobs/reserve') {
      const body = JSON.parse(String(init?.body)) as { digest: string; size: number };
      let entry = blobs.get(body.digest);
      if (!entry) {
        entry = { size: body.size, ready: false, chunks: new Map() };
        blobs.set(body.digest, entry);
      }
      return Response.json({
        digest: body.digest,
        size: entry.size,
        ready: entry.ready,
        parts: [...entry.chunks.entries()].map(([part, info]) => ({ part, checksum: info.checksum })),
      });
    }

    if (url.pathname === '/v1/blobs/status') {
      const digest = url.searchParams.get('digest') ?? '';
      const entry = blobs.get(digest);
      assert.ok(entry, `blob ${digest} should exist in synthetic cloud`);
      return Response.json({
        digest,
        size: entry.size,
        ready: entry.ready,
        parts: [...entry.chunks.entries()].map(([part, info]) => ({ part, checksum: info.checksum })),
      });
    }

    if (url.pathname === '/v1/blobs/chunk') {
      const digest = url.searchParams.get('digest') ?? '';
      const part = Number(url.searchParams.get('part'));
      const entry = blobs.get(digest);
      assert.ok(entry, `blob ${digest} should be reserved`);
      if (method === 'PUT') {
        const raw = init?.body;
        const bytes = raw instanceof ArrayBuffer
          ? new Uint8Array(raw)
          : ArrayBuffer.isView(raw)
            ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
            : Buffer.from(String(raw ?? ''));
        const copy = new Uint8Array(bytes);
        entry.chunks.set(part, { bytes: copy, checksum: sha256(copy) });
        return new Response(null);
      }
      const saved = entry.chunks.get(part);
      assert.ok(saved, `chunk ${part} of ${digest} should exist`);
      assert.ok(saved.bytes.byteLength <= chunkSize);
      return new Response(Buffer.from(saved.bytes));
    }

    assert.equal(url.pathname, '/v1/blobs/complete');
    const body = JSON.parse(String(init?.body)) as { digest: string };
    const entry = blobs.get(body.digest);
    assert.ok(entry);
    entry.ready = true;
    return Response.json({ ready: true });
  };
}
