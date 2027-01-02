import type { ProjectRole } from "@molis-ai/molis-work-contracts/platform/storage";
import { openPageDialog } from "./page-dialog.js";
import { askTeam } from "./team-workbench.js";

interface Person { userId: string; membershipId: string; name: string; role: string }
interface Invitation { id: string; role: ProjectRole; kind: "invite" | "transfer" | "designate" | "reinstate" }
interface Sharing {
  revision: number; me: string; manager: boolean; responsible: boolean; recover: boolean; vacant: boolean;
  discussion: boolean; reinstate: boolean; lead: string; assistant: boolean; canTemplate: boolean; directory: Person[];
  members: { userId: string; membershipId: string; role: ProjectRole }[];
  pending: (Invitation & { from: Person; to: Person })[];
}
interface Inbox {
  pending: (Invitation & { projectId: string; revision: number; from: string })[];
  notices: { projectId: string; lead: string; action: string; target: string }[];
}
const roleName = (role: ProjectRole) => role === "manager" ? globalThis.t.text("workbench.sharing.manager") :
  role === "editor" ? globalThis.t.text("workbench.sharing.editor") : globalThis.t.text("workbench.sharing.viewer");

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) {
  const result = document.createElement(tag);
  if (text) result.textContent = text;
  return result;
}
function button(text: string, run: () => void) {
  const control = node("button", text);
  control.type = "button";
  control.className = "mw-btn mw-btn--secondary";
  control.onclick = run;
  return control;
}

function roleSelect(manager: boolean, current: ProjectRole = "viewer") {
  const select = node("select");
  select.setAttribute("aria-label", globalThis.t.text("workbench.sharing.role"));
  const roles: ProjectRole[] = manager ? ["viewer", "editor", "manager"] : ["viewer", "editor"];
  for (const role of roles) select.add(new Option(roleName(role), role));
  select.value = current;
  return select;
}

type Submit = (action: string, fields: Record<string, unknown>, label: string, message: string) => Promise<void>;
function panel<T>(root: HTMLDetailsElement, teamId: string, projectId: string | undefined,
  render: (body: HTMLElement, data: T, submit: Submit, signal: AbortSignal) => void, parent?: AbortSignal) {
  const feedback = node("p");
  feedback.setAttribute("role", "status");
  const body = node("fieldset");
  root.append(feedback, body);
  const query = new URLSearchParams({ teamId });
  if (projectId) query.set("projectId", projectId);
  let request: AbortController | undefined;
  const load = async () => {
    request?.abort();
    body.replaceChildren();
    feedback.textContent = "";
    if (!root.open) return;
    request = new AbortController();
    const signal = parent ? AbortSignal.any([request.signal, parent]) : request.signal;
    const failed = () => {
      if (signal.aborted) return;
      feedback.textContent = globalThis.t.text("workbench.sharing.failed");
      body.replaceChildren(button(globalThis.t.text("workbench.sharing.reload"), () => void load()));
      body.disabled = false;
    };
    const submit: Submit = async (action, fields, label, message) => {
      if (body.disabled || signal.aborted) return;
      body.disabled = true;
      try {
        const confirmed = await openPageDialog({ title: label, body: message, confirmLabel: label }, { signal });
        if (confirmed !== true || signal.aborted || !root.isConnected) return;
        const operationId = crypto.randomUUID();
        await molisWorkRequest("/api/team-projects", { method: "POST", key: operationId, signal,
          body: { teamId, projectId, action, operationId, ...fields } });
        if (!signal.aborted) await load();
      } catch { failed(); }
      finally { if (!signal.aborted) body.disabled = false; }
    };
    try {
      const data = await molisWorkRequest<T>("/api/team-projects?" + query, { signal });
      if (signal.aborted || !root.isConnected) return;
      body.disabled = false;
      render(body, data, submit, signal);
    } catch { failed(); }
  };
  root.addEventListener("toggle", () => void load());
}

function privateAnswer(root: HTMLDetailsElement, discussion: boolean, signal: AbortSignal) {
  const box = node("details");
  const output = node("p");
  output.setAttribute("role", "status");
  const question = node("textarea");
  question.className = "mw-input";
  question.placeholder = globalThis.t.text("workbench.sharing.question");
  question.setAttribute("aria-label", question.placeholder);
  const source = node("select");
  source.setAttribute("aria-label", globalThis.t.text("workbench.sharing.source"));
  source.add(new Option(globalThis.t.text("workbench.sharing.guidance"), "guidance"));
  if (discussion) source.add(new Option(globalThis.t.text("workbench.sharing.discussion"), "discussion"));
  const run = button(globalThis.t.text("workbench.team-ai.invoke"), () => void ask());
  // Asking the same again keeps its number: with no answer the first may have gone through, and it costs credits.
  let attempt: { requestId: string; prompt: string; source: string } | undefined;
  const ask = async () => {
    if (!question.value.trim() || run.disabled || signal.aborted) return;
    if (attempt?.prompt !== question.value || attempt.source !== source.value) {
      attempt = { requestId: crypto.randomUUID(), prompt: question.value, source: source.value };
    }
    run.disabled = true;
    source.disabled = true;
    question.disabled = true;
    output.textContent = globalThis.t.text("workbench.team-ai.running");
    try {
      const result = await askTeam({
        teamId: root.dataset.team, projectId: root.dataset.projectSharing, track: "managed", ...attempt,
      }, signal);
      attempt = undefined;
      if (!signal.aborted && root.open && root.isConnected) output.textContent = [result.label, result.text,
        ...(result.truncated ? [globalThis.t.text("common.model.answer-truncated")] : [])].join("\n");
    } catch (error) {
      if (!signal.aborted) molisWorkRequest.show(output, error, globalThis.t.text("workbench.sharing.summary-failed"), { retry: () => void ask() });
    } finally { run.disabled = false; source.disabled = false; question.disabled = false; }
  };
  box.append(node("summary", globalThis.t.text("workbench.sharing.private")), node("p", globalThis.t.text("workbench.sharing.cost")), source, question, run, output);
  return box;
}

const bound = new WeakSet<HTMLDetailsElement>();
export function bindProjectSharing(root: HTMLDetailsElement) {
  if (bound.has(root)) return;
  bound.add(root);
  const readOnly = root.dataset.readonly === "true";
  panel<Sharing>(root, root.dataset.team!, root.dataset.projectSharing, (body, data, submit, signal) => {
    const name = (id: string) => data.directory.find(p => p.userId === id)?.name ?? id;
    const act = (label: string, action: string, params: () => Record<string, unknown>, message: () => string) =>
      button(label, () => void submit(action, { ...params(), revision: data.revision }, label, message()));
    if (data.vacant) body.append(node("p", globalThis.t.text("workbench.sharing.vacant")));
    const list = node("ul");
    for (const person of data.directory) {
      const grant = data.members.find(p => p.userId === person.userId && p.membershipId === person.membershipId);
      const owner = person.role === "OWNER";
      if (!grant && !owner) continue;
      const labels = [person.name, roleName(grant?.role ?? "viewer")];
      if (owner) labels.push(globalThis.t.text("workbench.sharing.owner-role"));
      if (person.userId === data.lead && !data.vacant) labels.push(globalThis.t.text("workbench.sharing.lead"));
      const row = node("li", labels.join(" · "));
      if (data.manager && grant && person.userId !== data.me && person.userId !== data.lead &&
        (grant.role !== "manager" || data.responsible)) {
        const target = () => ({ userId: person.userId, membershipId: person.membershipId });
        if (!readOnly) {
          const select = roleSelect(data.responsible, grant.role);
          row.append(select, act(globalThis.t.text("workbench.sharing.save"), "change", () => ({ ...target(), role: select.value }),
            () => globalThis.t.text("workbench.sharing.change", { name: person.name, role: roleName(select.value as ProjectRole) })));
        }
        row.append(act(globalThis.t.text("workbench.sharing.remove"), "remove", target, () => owner ? globalThis.t.text("workbench.sharing.retain", { name: person.name }) :
            globalThis.t.text("workbench.sharing.lose", { name: person.name })));
      }
      list.append(row);
    }
    for (const invitation of data.pending) {
      const row = node("li", [name(invitation.to.userId), invitation.kind === "invite" ? roleName(invitation.role) :
        globalThis.t.text("workbench.sharing.lead"), globalThis.t.text("workbench.sharing.pending")].join(" · "));
      if (!readOnly && (invitation.from.userId === data.me || data.responsible && invitation.kind === "invite")) {
        row.append(act(globalThis.t.text("workbench.sharing.withdraw"), "withdraw", () => ({ invitationId: invitation.id }), () => name(invitation.to.userId)));
      }
      list.append(row);
    }
    body.append(list);
    if (readOnly) return;
    body.append(privateAnswer(root, data.discussion, signal));
    if (data.reinstate) body.append(act(globalThis.t.text("workbench.sharing.reinstate"), "reinstate", () => ({ confirm: true }),
      () => data.lead === data.me ? globalThis.t.text("workbench.sharing.reinstate-self")
        : globalThis.t.text("workbench.sharing.reinstate-confirm", { name: name(data.lead) })));
    if (data.recover) body.append(act(globalThis.t.text("workbench.sharing.takeover"), "takeover", () => ({ confirm: true }),
      () => globalThis.t.text("workbench.sharing.confirm-takeover")));
    const people = data.directory.filter(p => p.userId !== data.me);
    const picker = (choices: Person[], invite: boolean) => {
      if (!choices.length) return;
      const row = node("p"), select = node("select");
      select.setAttribute("aria-label", globalThis.t.text("workbench.sharing.person"));
      for (const person of choices) select.add(new Option(person.name, person.userId));
      const role = roleSelect(data.responsible);
      row.append(select);
      if (invite) row.append(role);
      const label = invite ? globalThis.t.text("workbench.sharing.invite") : data.recover ? globalThis.t.text("workbench.sharing.designate") : globalThis.t.text("workbench.sharing.transfer");
      row.append(act(label, invite ? "invite" : data.recover ? "designate" : "transfer",
        () => ({ userId: select.value, membershipId: choices.find(p => p.userId === select.value)!.membershipId,
          ...(invite && { role: role.value }) }),
        () => invite
          ? globalThis.t.text("workbench.sharing.preview", { name: name(select.value), role: roleName(role.value as ProjectRole) })
          : globalThis.t.text("workbench.sharing.lead-preview", { name: name(select.value) })));
      body.append(row);
    };
    if (data.manager) picker(people.filter(p => (p.userId !== data.lead || data.vacant) && !data.members.some(m => m.userId === p.userId) &&
      !data.pending.some(i => i.to.userId === p.userId)), true);
    if (data.responsible || data.recover) picker(people, false);
    if (data.canTemplate) body.append(act(globalThis.t.text("workbench.sharing.template"), "template", () => ({}), () => globalThis.t.text("workbench.sharing.template-confirm")));
    if (data.responsible) {
      const label = data.assistant ? globalThis.t.text("workbench.sharing.disable") : globalThis.t.text("workbench.sharing.enable");
      body.append(act(label, "assistant", () => ({ enabled: !data.assistant }), () => data.assistant
        ? globalThis.t.text("workbench.sharing.revoke-assistant") : globalThis.t.text("workbench.sharing.assistant")));
    }
  });
}

export function projectInvitations(teamId: string, readOnly: boolean, signal: AbortSignal) {
  const root = node("details");
  root.append(node("summary", globalThis.t.text("workbench.sharing.inbox")));
  panel<Inbox>(root, teamId, undefined, (body, data, submit) => {
    if (!data.pending.length && !data.notices.length) body.append(node("p", globalThis.t.text("workbench.sharing.empty")));
    for (const invitation of data.pending) {
      const { id, revision, projectId, from } = invitation;
      const row = node("p", [from, projectId, invitation.kind === "invite" ? roleName(invitation.role) :
        globalThis.t.text("workbench.sharing.lead")].join(" · "));
      const access = invitation.kind === "invite" ? globalThis.t.text("workbench.sharing.history")
        : globalThis.t.text("workbench.sharing.lead-history");
      for (const action of ["accept", "decline"]) {
        const label = action === "accept" ? globalThis.t.text("workbench.sharing.accept") : globalThis.t.text("workbench.sharing.decline");
        if (!readOnly) row.append(button(label, () => void submit(action, { projectId, revision, invitationId: id }, label,
          action === "accept" ? access : projectId)));
      }
      body.append(row);
    }
    for (const notice of data.notices) {
      const result = notice.action === "decline" ? globalThis.t.text("workbench.sharing.declined") :
        notice.action === "withdraw" || notice.action === "remove" ? globalThis.t.text("workbench.sharing.withdrawn") :
          notice.action === "accept" || notice.action === "takeover" ? globalThis.t.text("workbench.sharing.assigned") : globalThis.t.text("workbench.sharing.pending");
      body.append(node("p", [notice.projectId, result, notice.target].join(" · ")));
    }
  }, signal);
  return root;
}
