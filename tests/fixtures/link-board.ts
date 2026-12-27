import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

/** Issue a real page session and request a fresh whiteboard on it, through the installed HTTP routes. */
export async function boardPage(origin: string, account = "") {
  const response = await fetch(origin + "/projects/personal/", { headers: { cookie: account } });
  assert.equal(response.status, 200);
  const cookie = response.headers.getSetCookie().find(line => line.startsWith("molis-work-web-"))?.split(";")[0];
  const proof = /<meta name="molis-work-page-session" content="([^"]+)"/u.exec(await response.text())?.[1];
  assert.ok(cookie && proof);
  const browser = { cookie: [account, cookie].filter(Boolean).join("; "), "sec-fetch-site": "same-origin" };
  const call = (method: string, endpoint: string) => fetch(origin + endpoint, {
    method, body: "{}", headers: { ...browser, origin, "x-molis-work-page-session": proof, "content-type": "application/json",
      "x-molis-work-idempotency-key": randomUUID() },
  });
  const open = await call("POST", "/api/link-kit/whiteboard");
  assert.equal(open.status, 200);
  const { url, localBoardOwner } = await open.json() as { url: string; localBoardOwner?: string };
  const entry = new URL(url, origin);
  const frame = { ...browser, "sec-fetch-dest": "iframe" };
  return { entry, frame, localBoardOwner, revoke: () => call("DELETE", "/api/web-session") };
}
