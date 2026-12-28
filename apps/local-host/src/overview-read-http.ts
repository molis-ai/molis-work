import type { IncomingMessage, ServerResponse } from "node:http";
import { overviewReadAction, OVERVIEW_PROVIDER_ID } from "@molis-ai/molis-work-contracts/platform/plugin";
import { authorizationSettingsControl } from "./authorization-settings-control.js";
import { LOCAL_OWNER_PERMISSIONS, localWebActionContext } from "./local-web-actions.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { readLocalWebBody, sendLocalWebJson } from "./web-http.js";

/** `POST /api/runtime/overview/read`: a page of what every space keeps for the Home (tasks, events, what runs by itself, …), read as the person. */
export async function handleOverviewReadHttp(request: IncomingMessage, response: ServerResponse, url: URL, host: MolisWorkLocalHost, homeDirectory: string | undefined, accountCurrent?: () => void): Promise<boolean> {
  if (!homeDirectory || request.method !== "POST" || url.pathname !== "/api/runtime/overview/read") return false;
  const control = authorizationSettingsControl(request, response, host, accountCurrent);
  try {
    control.assertCurrent();
    const input = await readLocalWebBody(request);
    control.assertCurrent();
    const caller = await localWebActionContext(host, undefined, LOCAL_OWNER_PERMISSIONS, control.signal, { assertCurrent: control.assertCurrent });
    const rows = await host.homeActionClient().invoke(caller, { ...overviewReadAction, provider_id: OVERVIEW_PROVIDER_ID }, input);
    control.assertCurrent();
    sendLocalWebJson(response, 200, rows);
  } finally {
    control.dispose();
  }
  return true;
}
