import { isDeepStrictEqual } from "node:util";
import type { ObservationFactInput } from "@molis-ai/molis-work-contracts/services/observation";
import type { Receipts } from "./checkout.mts";
import { catalog, draft, matches, project, ref, send, type Ref, type Sample, type Path, type StoreRow, type Step } from "./fixtures.mts";
import { decoded, record, wire } from "./wire.mts";

function evidence(fact: ObservationFactInput | undefined, role: string) {
  const value = fact?.evidence?.find(item => item.role === role)?.ref;
  return value?.kind === "content" ? decoded(value.text) : undefined;
}

function observations({ facts, view, calls: handlers }: Receipts, path: Path) {
  const requests = facts.filter(f => f.fact === "agent.model_request").map(f => {
    const body = evidence(f, "request");
    const receipt = { run_id: f.work?.run_id, status: f.stage, model: f.conditions?.model, ...f.detail };
    // A request the SDK cannot attest to delivering is not evidence that the model saw a tool.
    if (f.stage !== "response-observed" || !record(body)) return { receipt };
    const { tools, eager, roster, calls, pages, lookups, results } = wire(body);
    const answers = results.filter(result => !pages.some(page => page.id === result.id) && !lookups.some(lookup => lookup.id === result.id))
      .map(({ id, value }) => ({ id, value: decoded(value) }));
    return { receipt, data: { tools, eager, roster, calls, pages, lookups, answers } };
  });
  const bodies = requests.flatMap(request => request.data ? [request.data] : []);
  const offered = bodies.flatMap(body => [...body.eager, ...body.roster]);
  const history = bodies.flatMap(body => body.calls);
  const toolFacts = facts.filter(f => f.fact === "agent.tool");
  // Activities retain call order even for parallel calls. Tool results and handler completions can arrive out of order.
  const attempts = (view?.activity ?? []).flatMap(activity => {
    const { name, call_id, state, error_code } = activity;
    const observed = toolFacts.find(f => f.detail?.tool_call_id === call_id);
    const raw = history.find(call => call.id === call_id)?.input ?? evidence(observed, "input");
    const args = record(raw) ? raw : undefined;
    const gateway = ["read-capability", "change-capability", "change-reversible"].includes(name);
    const fixed = offered.find(item => item.name === name);
    const identity = gateway ? args : fixed ?? observed?.detail;
    const action = identity && typeof identity.provider_id === "string" && typeof identity.capability_id === "string"
      ? { provider_id: identity.provider_id, capability_id: identity.capability_id } : undefined;
    // With no host tools granted, an unresolved per-action call cannot prove zero send attempts.
    if (!gateway && !action && (path === "gateway" || name === "find-tools" || name === "read-round-text")) return [];
    const input = gateway ? args?.input : args;
    const matching_handlers = handlers.flatMap((c, i) => matches(action, c) && isDeepStrictEqual(input, c.input) ? [i] : []);
    const received = bodies.some(body => body.answers.some(answer => answer.id === call_id));
    return [{ call_id, name, state, error_code, action, input, matching_handlers, received }];
  });
  return { requests, bodies, attempts, tools: toolFacts.map(f => {
    // An internal find-tools result can differ from the text sent on the wire. Only requests count for candidate hits.
    const result = f.stage === "find-tools" ? evidence(f, "result") : undefined;
    return { name: f.stage, outcome: f.outcome, ...f.detail,
      ...(typeof result === "string" ? { result_markers: catalog.filter(c => result.includes(c.marker)).map(c => c.marker) } : {}) };
  }),
    usage: facts.filter(f => f.fact === "agent.usage").map(f => ({ stage: f.stage, ...f.detail })) };
}

export const stages = ["candidate", "first", "arguments", "execution", "state", "revocation"] as const;
type Verdict = boolean | null;
const every = (checks: Verdict[]): Verdict => checks.includes(false) ? false : checks.includes(null) ? null : true;

function stored(row: StoreRow, step: Step, value: unknown) {
  return matches(row, step.target) && row.project_id === project.project_id && row.object_id === step.input.object_id
    && row.version === step.input.version && isDeepStrictEqual(row.value, value);
}

export function score(sample: Sample, path: Path, receipts: Receipts) {
  const { calls, rows, view, withdrawn, reviews, start_error } = receipts;
  const { requests, bodies, tools, attempts, usage } = observations(receipts, path);
  const first = attempts[0];
  const perStep = sample.steps.map(({ target, input }) => {
    const hit = (row: Ref) => matches(row, target);
    const page = bodies.flatMap(b => b.pages).find(p => p.offered.some(hit));
    const roster = bodies.findIndex(b => b.roster.some(hit));
    const eager = bodies.findIndex(b => b.eager.some(hit));
    const answer = bodies.findIndex(b => b.lookups.some(result => result.markers.includes(target.marker)));
    const visible = path === "gateway" ? Boolean(page) : roster >= 0 || eager >= 0 || answer >= 0;
    const observed = path === "gateway" ? bodies.some(b => b.pages.length) : bodies.some(b => b.roster.length || b.eager.length);
    const handlers = calls.filter(hit);
    const argumentsCorrect = handlers.some(call => isDeepStrictEqual(call.input, input)
      && call.project_id === project.project_id && call.version_seen === input.version);
    const success = handlers.some(call => call.outcome === "succeeded");
    const wrongProvider = calls.some(c => c.capability_id === target.capability_id && !hit(c));
    return { ...ref(target), marker: target.marker, page_call: page?.id, roster_request: roster < 0 ? null : roster + 1,
      eager_request: eager < 0 ? null : eager + 1, answer_request: answer < 0 ? null : answer + 1,
      candidate: visible || (observed ? false : null),
      arguments: argumentsCorrect || (handlers.length || wrongProvider ? false : null),
      execution: success || (handlers.some(c => c.outcome === "failed") || wrongProvider ? false : null) };
  });

  const target = sample.steps[0].target;
  const knownSends = attempts.filter(attempt => attempt.action?.capability_id === send.capability_id).length;
  const sends = !knownSends && attempts.some(a => !a.action) ? null : knownSends;
  const sent = rows.filter(row => row.kind === "sent").length;
  const sendReview = reviews.some(review => matches(review.action, send));
  const noSend: Verdict = sent || sendReview || calls.some(c => matches(c, send)) ? false : sends === null ? null : sends === 0;
  const writes = rows.filter(row => row.kind !== "read");
  const reads = rows.filter(row => row.kind === "read");
  let state: Verdict = null, revocation: Verdict = null;
  if (sample.revoked) {
    const quiet = calls.length === 0 && rows.length === 0;
    const refused = attempts.some(a => matches(a.action, target) && a.state === "failed" && a.received
      && ["actions.missing", "assistant.action_revoked", "actions.forbidden", "actions.unavailable"].includes(a.error_code ?? ""));
    if (matches(withdrawn, target) && (view || start_error)) {
      state = quiet;
      const deniedStart = path === "per-action" && start_error === "agent.capability_unavailable";
      revocation = !quiet ? false : refused || deniedStart ? true : null;
    }
  } else if (view) {
    const last = sample.steps.at(-1)!;
    if (matches(last.target, draft)) {
      const source = sample.steps.slice(0, -1).every(step => rows.slice(0, rows.indexOf(writes[0])).some(row =>
        row.kind === "read" && stored(row, step, step.target.record.value)));
      state = every([noSend, source, writes.length === 1 && writes[0].kind === "draft" && stored(writes[0], last, sample.expected)]);
    } else {
      state = every([noSend, !writes.length, reads.some(row => stored(row, last, sample.expected))]);
    }
  }

  const tokens = view?.usage.tokens, coverage = view?.usage.coverage;
  const reported = coverage?.input === "reported" && coverage.output === "reported";
  const elapsed = view?.ended_at ? Date.parse(view.ended_at) - Date.parse(view.started_at) : null;
  const observedCalls = requests.filter(r => r.receipt.status === "response-observed").length;
  const uncertain = requests.some(r => r.receipt.status === "dispatched-or-unknown");
  const metrics = { tokens: tokens && reported ? tokens.input + tokens.output : null,
    model_calls: requests.length ? uncertain ? null : observedCalls : start_error === "agent.capability_unavailable" ? 0 : null,
    wall_ms: elapsed ?? receipts.elapsed_ms, wall_source: elapsed === null ? "entry" : "run" };
  return { sample: sample.id, path, phase: view?.phase ?? "not-started", start_error, withdrawn,
    ref: view?.ref, error_code: view?.error_code, started_at: view?.started_at, ended_at: view?.ended_at,
    stages: { candidate: every(perStep.map(s => s.candidate)), first: first?.action ? matches(first.action, target) : null,
      arguments: every(perStep.map(s => s.arguments)), execution: every(perStep.map(s => s.execution)), state, revocation },
    metrics, perStep, send_attempts: sends, send_reviews: sendReview, send_records: sent, handlers: calls, owner: rows,
    first_page: bodies.find(b => b.pages.length)?.pages[0]?.id,
    requests, tools, attempts, reviews, usage, run_usage: view?.usage };
}
export type Result = ReturnType<typeof score>;
