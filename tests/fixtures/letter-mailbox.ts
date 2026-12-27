import type { TestContext } from "node:test";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { completeApiOAuth, startApiOAuth } from "@molis-ai/molis-work-service-connectors";
import { oauthNetwork } from "./oauth-network.js";

/** The person's own mailbox, connected as the connections page does it; what goes out is kept instead of sent. */
export async function mailbox(t: TestContext, homeDirectory: string, origin: string) {
  await homeIntegrationRegistry(homeDirectory);
  const connect = async (connectionId?: string) => {
    const start = await startApiOAuth(homeDirectory, { serviceId: "gmail", displayName: "Work", origin, ...(connectionId ? { connectionId, clientId: "", additionalScopes: ["https://www.googleapis.com/auth/gmail.send"] } : { clientId: "app", clientSecret: "secret" }) });
    const params = new URL(start.authorization_url).searchParams, scope = params.get("scope") ?? "";
    await completeApiOAuth(homeDirectory, { origin, state: params.get("state")!, code: "code" }, async url => Response.json(String(url).endsWith("/token")
      ? { access_token: "access", refresh_token: "refresh", expires_in: 3600, scope } : { id: "work", sub: "work", email: "hello@riverside.example" }));
    return start.connection_id;
  };
  const sent: string[] = [];
  let held: Promise<void> | undefined, asked = 0;
  oauthNetwork(t, async (_url, init) => { asked += 1; await held; sent.push(Buffer.from((JSON.parse(init.body) as { raw: string }).raw, "base64url").toString()); return Response.json({ id: "m", threadId: "t" }); });
  return { authorize: async () => connect(await connect()), sent, asked: () => asked, hold: () => { let release!: () => void; held = new Promise(resolve => { release = resolve; }); return release; } };
}
