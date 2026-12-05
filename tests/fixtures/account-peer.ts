import { createServer } from "node:http";
import { createTrialAuthPeer, trialAccountConfig } from "../../examples/personal-trial-tools/mock-auth.mjs";
/** Only the remote Auth peer is substituted; local account admission remains real. */
/** `refused` true: Auth answers this login's session read and token refresh with 401 (the login has expired upstream). */
export function accountPeer(
  user: () => string = () => "alice",
  beforeIdentity?: () => Promise<void>,
  refused: () => boolean = () => false,
) {
  let productOrigin = "http://127.0.0.1:4173";
  const peer = createTrialAuthPeer({
    configuration: () => trialAccountConfig(origin(), productOrigin, "work", "web-test"),
    user,
    waits: { identity: beforeIdentity },
  });
  const server = createServer(async (req, res) => {
    try {
      if (refused() && (req.url === "/api/v1/users/me" || req.url === "/api/v1/auth/token")) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { code: "SESSION_EXPIRED" }, requestId: "request_expired0" }));
        return;
      }
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const headers = new Headers();
      for (let i = 0; i < req.rawHeaders.length; i += 2) headers.append(req.rawHeaders[i]!, req.rawHeaders[i + 1]!);
      const r = await peer.fetch(origin() + req.url, {
        method: req.method,
        headers,
        body: chunks.length ? Buffer.concat(chunks).toString() : undefined,
      });
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.end(Buffer.from(await r.arrayBuffer()));
    } catch {
      res
        .writeHead(503, { "content-type": "application/json" })
        .end(JSON.stringify({ requestId: "synthetic-failure", error: { code: "AUTH_UNAVAILABLE" } }));
    }
  });
  function origin() {
    const address = server.address();
    if (!address || typeof address !== "object") throw Error("Peer not listening");
    return "http://127.0.0.1:" + address.port;
  }
  return {
    server,
    configure(value: string) {
      productOrigin = value;
      return JSON.stringify(trialAccountConfig(origin(), value, "work", "web-test"));
    },
  };
}
