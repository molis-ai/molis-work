import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { withConnectorConnections, type OAuthReturn } from "@molis-ai/molis-work-service-connectors";
import { type ContextJourney, contextJourneyId, withContextJourneys } from "./context-onboarding-store.js";
import { syncIntegrationRegistry } from "./integration-registry.js";

/** A named service or account stays selected even if another mailbox connects. */
export function selectedMailbox(home: string, source?: ContextJourney["sources"][number]) {
  const boxes = syncIntegrationRegistry(home)?.mailboxes() ?? [];
  if (source?.service_id) return boxes.find(box => box.service_id === source.service_id);
  const matches = withConnectorConnections(home, store => boxes.filter(box => store.list(box.service_id).some(row =>
    source?.connection_id ? row.connection_id === source.connection_id : store.state(row) === "connected")), true) ?? [];
  return matches.length === 1 ? matches[0] : !source?.connection_id && boxes.length === 1 ? boxes[0] : undefined;
}

export function expiredMailOAuthMessage(home: string, journey: Pick<ContextJourney, "sources">): string {
  const mailSource = journey.sources.find(source => source.kind === "mail");
  const driver = selectedMailbox(home, mailSource);
  return driver ? readWorkbenchText("workbench.connectors.error.mail-expired", undefined, textArgs({ account: driver.account_title, title: driver.title }))
    : readWorkbenchText("workbench.connectors.error.mail-expired-default");
}

export function requestedOAuthReturn(home: string, body: { onboarding_id?: unknown; onboarding_first_run?: unknown }): OAuthReturn | undefined {
  if (typeof body.onboarding_id !== "string") return undefined;
  const onboarding = { id: contextJourneyId(body.onboarding_id), ...(body.onboarding_first_run === true ? { first_run: true as const } : {}) };
  withContextJourneys(home, store => { if (store.get(onboarding.id).phase !== "selecting") throw new ActionError("actions.conflict", "Onboarding is no longer selecting sources", { text_key: "workbench.connectors.error.restart-source" }); });
  return { onboarding };
}

export function beginOAuthReturn(home: string, back: OAuthReturn | undefined, state: string, expiresAt: number): void {
  const onboarding = back?.onboarding;
  if (!onboarding) return;
  withContextJourneys(home, store => {
    const journey = store.get(onboarding.id);
    journey.oauth_status = "pending"; journey.oauth_state = state; journey.oauth_expires_at = expiresAt; journey.error = null;
    journey.oauth_first_run = onboarding.first_run;
    store.save(journey);
  });
}

export function assertOAuthReturnPending(home: string, back: OAuthReturn | undefined, state: string): void {
  const onboarding = back?.onboarding;
  if (!onboarding) return;
  withContextJourneys(home, store => {
    const journey = store.get(onboarding.id);
    if (journey.phase !== "selecting" || journey.oauth_status !== "pending" || (journey.oauth_state && journey.oauth_state !== state)) {
      throw new ActionError("actions.conflict", "Onboarding authorization is no longer pending", { text_key: "workbench.connectors.error.authorization-ended" });
    }
  });
}

export function finishOAuthReturn(home: string, back: OAuthReturn | undefined, state: string, outcome: { connected: string; service?: string } | { ended: "cancelled" | "failed" }): void {
  const onboarding = back?.onboarding;
  if (!onboarding) return;
  withContextJourneys(home, store => {
    const journey = store.get(onboarding.id);
    if ((journey.oauth_state && journey.oauth_state !== state) || journey.oauth_status !== "pending") return;
    if ("connected" in outcome) {
      if (journey.phase !== "selecting") return;
      const mail = journey.sources.find(source => source.kind === "mail" && (!outcome.service || !source.service_id || source.service_id === outcome.service));
      if (mail) {
        mail.connection_id = outcome.connected;
        if (outcome.service && !mail.service_id) mail.service_id = outcome.service;
      }
      journey.oauth_status = "connected";
    } else {
      journey.auto_start = false;
      journey.oauth_status = outcome.ended;
    }
    store.save(journey);
  });
}

export function expiredOAuthReturn(home: string, state: string): OAuthReturn | undefined {
  return withContextJourneys(home, store => {
    const journey = store.waitingForOAuth(state);
    if (!journey || (journey.oauth_expires_at ?? 0) > Date.now()) return undefined;
    journey.auto_start = false;
    journey.oauth_status = "failed";
    journey.error = expiredMailOAuthMessage(home, journey);
    store.save(journey);
    return { onboarding: { id: journey.id, ...(journey.oauth_first_run ? { first_run: true } : {}) } };
  });
}

export function oauthReturnLocation(back: OAuthReturn | undefined, ended: "connected" | "cancelled" | "failed"): string | undefined {
  const onboarding = back?.onboarding;
  return onboarding ? `/onboarding?${onboarding.first_run ? "" : "mode=new-project&"}journey=${onboarding.id}&oauth=${ended}` : undefined;
}
