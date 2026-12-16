import type { Config, Journey } from "./types.js";
import type { Problem, Selection } from "./state.js";

export const contextPath = "/api/onboarding/context";
export const api = <T>(path: string, body?: unknown) =>
  molisWorkRequest<T>(path, { body, fallback: globalThis.t.text("workbench.context-onboarding.request-failed-try-again") });
export const failureText = (value: unknown) => (typeof value === "string" ? value : molisWorkRequest.text(value));
export const message = (err: unknown) => String((err as { message?: unknown } | null)?.message || err);
export const keepFailure = (err: unknown): Problem => (err && typeof err === "object" && "callId" in err ? err : message(err));

export function journeyRequests(selection: Selection) {
  const params = new URLSearchParams(location.search),
    project = params.get("project");
  const projectQuery = project ? "?project=" + encodeURIComponent(project) : "";
  const readConfig = () => api<Config>(contextPath + projectQuery);
  const endpoint = (suffix?: string) => contextPath + "/" + selection.journey!.id + (suffix ? "/" + suffix : "");
  const readJourney = (id: string) => api<Journey>(contextPath + "/" + encodeURIComponent(id) + projectQuery);
  return { params, project, endpoint, readConfig, readJourney };
}
export type Requests = ReturnType<typeof journeyRequests>;
