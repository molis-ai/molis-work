import { isSubjectReader, type ActionSubject, type ActionSubjectContext, type ActionView, type SubjectContextRequest } from "@molis-ai/molis-work-contracts/platform/actions";
import { PRESENTATION_SUBJECTS_AT_ONCE, type PresentationObject, type PresentationValueItem, type PresentationValuesInput } from "@molis-ai/molis-work-contracts/platform/presentation";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import { presentationValuesProblems } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { readFailureReason, subjectKey, viewRef, type SurfaceComposePorts, type SurfacePlugin } from "./ports.js";

/** One whole composition shares this deadline (surface-composition §8.1; 3 s since the user's 2026-11-13 decision, was 1 s). A page's
 *  home counts it from its first content read: finding the plugins and their actions right after a start is not an owner being slow.
 *  For that home it is only how long the first drawing waits: the reads go on, and what is not in yet is said as being read. */
const DEADLINE_MS = 3_000;
const PARALLEL_READS = 4;
type ReadResult<T> = { value: T } | { error: unknown };

export function startDeadline(parent: AbortSignal | undefined, mode: "bounded" | "home" | "slice" = "bounded") {
  const expires = new AbortController();
  const signal = parent ? AbortSignal.any([parent, expires.signal]) : expires.signal;
  let at = Number.POSITIVE_INFINITY, timer: ReturnType<typeof setTimeout> | undefined;
  const startClock = () => {
    if (mode === "slice" || timer || signal.aborted) return;
    at = performance.now() + DEADLINE_MS;
    timer = setTimeout(() => expires.abort(), DEADLINE_MS);
  };
  if (mode === "bounded") startClock();
  let stopped: () => void = () => undefined;
  const untilStopped = signal.aborted ? Promise.resolve(undefined) : new Promise<undefined>(resolve => {
    stopped = () => resolve(undefined);
    signal.addEventListener("abort", stopped, { once: true });
  });
  let closedSlots = 0;
  const active = () => {
    if (performance.now() >= at) expires.abort();
    return !signal.aborted;
  };
  /** What every read depends on. It does not start a home's clock, so only the parent (or a clock already running) ends it. */
  const prepare = <T>(pending: Promise<T>) => Promise.race([untilStopped, pending]);
  const wait = <T>(pending: Promise<T>) => { startClock(); return prepare(pending); };
  const workSignal = mode === "bounded" ? signal : parent ?? new AbortController().signal;
  return {
    signal: workSignal,
    get progressive() { return mode !== "bounded"; },
    get active() { return active(); },
    prepare,
    wait,
    /** Answers the jobs nothing had been heard of when the time ran out. Outside a bounded read they are under way, or wait their turn. */
    async read<Job, Output>(jobs: readonly Job[], current: () => void, invoke: (job: Job, signal: AbortSignal) => Promise<Output>,
      receive: (job: Job, result: ReadResult<Output>) => void): Promise<readonly Job[]> {
      startClock();
      if (!active() && (mode === "bounded" || workSignal.aborted)) return jobs;
      let cursor = 0;
      const waiting = new Set(jobs);
      const worker = async () => {
        while (!workSignal.aborted && cursor < jobs.length) {
          current();
          if (mode === "bounded" && !active()) return;
          const job = jobs[cursor++]!;
          let result: ReadResult<Output>;
          try { result = { value: await invoke(job, workSignal) }; } catch (error) { result = { error }; }
          current();
          if (active()) { waiting.delete(job); receive(job, result); }
          else if (mode === "bounded") return;
          const kind = "error" in result ? actionErrorKind(result.error) : undefined;
          // A gateway timeout can settle before the provider stops, including in the overview phase.
          if (kind === "timeout" || kind === "cancelled") { closedSlots++; return; }
        }
      };
      await wait(Promise.all(Array.from({ length: Math.min(jobs.length, PARALLEL_READS - closedSlots) }, worker)));
      current();
      return [...waiting];
    },
    dispose() { clearTimeout(timer); signal.removeEventListener("abort", stopped); expires.abort(); },
  };
}

interface ValueCandidate { subject: ActionSubject; fields: readonly string[]; action: ActionView }
interface Batch { action: ActionView; subjects: ActionSubject[]; fields: Set<string> }
interface ValueAnswer { item?: PresentationValueItem; denied?: true }

function makeBatches(candidates: readonly ValueCandidate[]): Batch[] {
  const byAction = new Map<ActionView, Batch[]>();
  for (const candidate of candidates.flatMap(candidate => {
    const fields = [...new Set(candidate.fields)];
    return fields.length <= 32 ? [candidate] : Array.from({ length: Math.ceil(fields.length / 32) },
      (_, i) => ({ ...candidate, fields: fields.slice(i * 32, (i + 1) * 32) }));
  })) {
    // Keep the original directory rows separate, including the same provider and ref in another scope.
    let batches = byAction.get(candidate.action);
    if (!batches) { batches = []; byAction.set(candidate.action, batches); }
    const { fields } = candidate;
    let batch = batches.find(group => group.subjects.length < PRESENTATION_SUBJECTS_AT_ONCE
      && new Set([...group.fields, ...fields]).size <= 32);
    if (!batch) {
      batch = { action: candidate.action, subjects: [], fields: new Set() };
      batches.push(batch);
    }
    batch.subjects.push(candidate.subject);
    for (const field of fields) batch.fields.add(field);
  }
  return [...byAction.values()].flat();
}

export function readRuleValues(candidates: readonly (Omit<ValueCandidate, "fields"> & { object: PresentationObject })[],
  ports: SurfaceComposePorts, deadline: ReturnType<typeof startDeadline>, current: () => void, late: Set<string>) {
  return readSurfaceValues(candidates.map(({ subject, action, object }) => ({ subject, action,
    fields: object.fields.filter(field => field.role === "status" || field.role === "relation").map(field => field.key) })), ports, deadline, current, late);
}

export async function readSurfaceValues(candidates: readonly ValueCandidate[], ports: Pick<SurfaceComposePorts, "values" | "diagnostic">, deadline: ReturnType<typeof startDeadline>, current: () => void,
  /** Takes the subjects an owner had not answered for when the time ran out, as opposed to those it could not answer. */
  late?: Set<string>) {
  const batches = makeBatches(candidates).map(({ action, subjects, fields }) => ({ action, input: { subjects, fields: [...fields].sort() } satisfies PresentationValuesInput }));
  const answers = new Map<string, ValueAnswer>();
  const pending = new Map<string, number>();
  for (const { input } of batches) for (const subject of input.subjects) {
    const key = subjectKey(subject);
    pending.set(key, (pending.get(key) ?? 0) + 1);
  }
  const unanswered = await deadline.read(batches, current, ({ action, input }, signal) => ports.values(action, input, signal, current), ({ action, input }, result) => {
    if ("value" in result && !presentationValuesProblems(input, result.value).length) {
      for (const item of result.value.items) {
        const key = subjectKey(item.subject), previous = answers.get(key);
        pending.set(key, pending.get(key)! - 1);
        if (previous?.denied || item.state === "forbidden") { answers.set(key, { denied: true }); continue; }
        if (!previous) { answers.set(key, { item }); continue; }
        const prior = previous.item;
        if (!prior || prior.revision !== item.revision || prior.state !== item.state) { answers.set(key, {}); continue; }
        answers.set(key, { item: { ...item, ...(item.values || prior.values ? { values: { ...prior.values, ...item.values } } : {}) } });
      }
    } else if ("error" in result && actionErrorKind(result.error) === "forbidden") {
      for (const subject of input.subjects) answers.set(subjectKey(subject), { denied: true });
    } else {
      const reason = "error" in result
        ? readFailureReason(result.error)
        : `invalid:${presentationValuesProblems(input, result.value).slice(0, 3).join(",")}`;
      ports.diagnostic?.("values_unavailable", { provider_id: action.provider.provider_id, ref: viewRef(action), reason });
    }
  });
  for (const { input } of unanswered) for (const subject of input.subjects) late?.add(subjectKey(subject));
  for (const [key, remaining] of pending) if (remaining && !answers.get(key)?.denied) answers.delete(key);
  return answers;
}

export type SurfaceSubjectReader = (view: ActionView, input: SubjectContextRequest, signal: AbortSignal, current: () => void) => Promise<ActionSubjectContext>;
export type SurfaceSubjectSummary = Pick<ActionSubjectContext, "title" | "revision" | "open">;
export interface SurfaceFallbackProof extends SurfaceSubjectSummary {
  readonly subject: ActionSubject;
  readonly plugin: SurfacePlugin;
  readonly reader: ActionView;
}

/** The extra automatic read is only for a free, local subject query. */
export function isSurfaceFallbackReader(view: ActionView): boolean {
  const { action } = view;
  return view.availability.available && isSubjectReader(action) && view.operation === "query" && action.kind === "query"
    && action.effect === "read" && !action.external && action.execution?.cost === "none"
    && !action.permissions.some(permission => /^(model|network|connections|image-api|agent):/u.test(permission)
      || permission === "actions:delegate" || permission === "terminal:run" || permission === "materials:fetch");
}

/** Use the original gateway, then drop everything but this display proof. */
export async function readSurfaceSubject(reader: ActionView, subject: ActionSubject, invoke: SurfaceSubjectReader,
  signal: AbortSignal, current: () => void): Promise<SurfaceSubjectSummary | undefined> {
  if (!isSurfaceFallbackReader(reader) || !reader.action.subject_kinds.includes(subject.kind)) return undefined;
  const answer = await invoke(reader, { subject_id: subject.id }, signal, current);
  current();
  signal.throwIfAborted();
  if (answer.subject.kind !== subject.kind || answer.subject.id !== subject.id || !answer.revision) return undefined;
  const title = answer.title.trim();
  if (!title || title === subject.id.trim()) return undefined;
  return { title, revision: answer.revision, ...(answer.open ? { open: { surface: answer.open.surface, id: answer.open.id } } : {}) };
}
