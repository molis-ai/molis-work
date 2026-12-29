import type {
  PushPreview,
  PushPreviewProject,
  PushPublishResult,
  PushPublished,
  PushTargetView,
  PushWithdrawResult,
} from "@molis-ai/molis-work-contracts/platform/push-publication";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { SearchReferenceCandidate, SearchReferencesResponse } from "@molis-ai/molis-work-contracts/services/search";
import { escapeHtml, icon, listArg, renderButton, renderCheckbox, renderSkeleton, renderSpinner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readClientPluginTitles } from "../../client-directory.js";
import { requestTransfer } from "../shell/spatial-transfer.js";
import type { PublishingFlow } from "./personal.js";
import { latestRead, sameSubject, type PublishSubject, type PublishingHost, type PublishingRequest, type ToPublish, type ToPublishItem } from "./ports.js";
import { versionHeading, versionName } from "./reference.js";

export interface PublishWindowHost extends Pick<PublishingHost, "route" | "openObject" | "showToast" | "kinds"> {
  readonly ask: PublishingRequest;
  readonly toPublish: ToPublish;
  sent(): readonly PushPublished[] | null;
  flow(next: PublishingFlow): void;
  isOpen(): boolean;
  reopen(): void;
  close(): void;
  /** What was published changed here: it is read again. */
  changed(): Promise<void>;
}

/** One object on its way to one project. `missing`: recorded, and not there yet; `refused`: not recorded, so nothing was sent. */
interface Delivery {
  readonly item: ToPublishItem;
  readonly project: PushPreviewProject;
  state: "running" | "there" | "missing" | "refused" | "unknown";
  version?: PushPublishResult["publication"]["version"];
  reason?: string;
}
interface Unfinished {
  readonly title: string;
  readonly target: PushTargetView;
}
interface FindingState {
  query: string;
  found: readonly SearchReferenceCandidate[] | null;
  problem?: unknown;
}

const winBtn = (label: string, act: string, more: Partial<Parameters<typeof renderButton>[0]> = {}) =>
  renderButton({ variant: "secondary", size: "sm", label, ...more, attrs: { "data-publish": act, ...more.attrs } });
const quietBtn = (label: string, act: string, glyph: "plus" | "search") =>
  `<button type="button" class="publish-quiet" data-publish="${act}">${icon(glyph)}${escapeHtml(label)}</button>`;
const wordsLine = (name: string, note: string, more = "") =>
  `<span class="publish-words"><span>${escapeHtml(name)}</span>${note ? `<small>${escapeHtml(note)}</small>` : ""}${more}</span>`;

function focusKeyOf(root: HTMLElement, node: Element | null): string {
  if (!(node instanceof HTMLElement) || !root.contains(node)) return "";
  const { publish, at, publishProject } = node.dataset;
  if (publishProject) return `[data-publish-project="${CSS.escape(publishProject)}"]`;
  if (publish) return `[data-publish="${publish}"]${at ? `[data-at="${at}"]` : ""}`;
  return node.matches("[data-publish-find]") ? "[data-publish-find]" : node.closest("[data-publish-name]") ? "[data-publish-name] input" : "";
}

interface PublishModel {
  readonly host: PublishWindowHost;
  step: PublishingFlow["state"];
  deliveries: Delivery[];
  hadAll: readonly ToPublishItem[];
  startedAt: string;
  look: PushPreview | null;
  asked: string;
  problem: unknown;
  unfinished: Unfinished[];
  finding: FindingState | null;
  naming: { draft: number; value: string; saving: boolean } | null;
  ready: boolean;
  drawn: string;
}

const canPublish = (m: PublishModel, { kind }: PublishSubject) => m.host.kinds().includes(kind) && (m.look?.kinds.includes(kind) ?? true);
const goingItems = (m: PublishModel) => m.host.toPublish.items().filter((item) => canPublish(m, item));
const stuckSent = (m: PublishModel) => (m.host.sent() ?? []).flatMap((one) => (one.unfinished && one.subject ? [{ ...one, subject: one.subject }] : []));
const previewKey = (m: PublishModel) => JSON.stringify([goingItems(m).map(({ kind, id }) => [kind, id]), stuckSent(m).map(({ latest }) => latest.version.asset_uuid)]);
const canSend = (m: PublishModel) => m.ready && !m.naming?.saving && m.asked === previewKey(m);
const seenIndex = (m: PublishModel, item: PublishSubject) => m.look?.items.findIndex((one) => sameSubject(one.subject, item)) ?? -1;
const usesRef = (m: PublishModel, item: PublishSubject, project: PushPreviewProject) => {
  const reference = project.references?.[seenIndex(m, item)] ?? null;
  return reference && reference.state !== "withdrawn" ? reference : null;
};
const hasCurrent = (m: PublishModel, item: PublishSubject, project: PushPreviewProject) => {
  const one = m.look?.items[seenIndex(m, item)];
  return Boolean(one && one.changed === false && one.newest && one.newest_in.includes(project.project_id) && usesRef(m, item, project));
};
const isProjectSettled = (m: PublishModel, project: PushPreviewProject) => {
  const going = goingItems(m);
  return going.length > 0 && going.every((item) => hasCurrent(m, item, project));
};
const isProjectPicked = (m: PublishModel, project: PushPreviewProject) => {
  const going = goingItems(m);
  return !isProjectSettled(m, project) && (m.host.toPublish.ticks()[project.project_id] ?? (going.length > 0 && going.every((item) => usesRef(m, item, project))));
};
const chosenProjects = (m: PublishModel) => m.look?.projects.filter((p) => isProjectPicked(m, p)) ?? [];
const missingCount = (m: PublishModel) => m.deliveries.filter(({ state }) => state === "missing" || state === "refused").length;

function renderChoosingView(m: PublishModel): string {
  const t = globalThis.t;
  const items = m.host.toPublish.items(), going = goingItems(m), targets = chosenProjects(m);
  const titles = readClientPluginTitles(document);
  const itemNote = (item: ToPublishItem) => {
    if (!canPublish(m, item)) return t.text("workbench.publishing.item-off");
    const one = m.look?.items[seenIndex(m, item)];
    if (!one) return "";
    if (!one.newest) return t.text(m.host.sent()?.some((sent) => sent.subject && sameSubject(sent.subject, item)) ? "workbench.publishing.item-withdrawn" : "workbench.publishing.item-new");
    const version = versionName(one.newest);
    return one.changed === null ? t.text("workbench.publishing.item-last", { version }) : t.text(one.changed ? "workbench.publishing.item-changed" : "workbench.publishing.item-same", { version });
  };
  const projectNote = (project: PushPreviewProject) => {
    if (!project.references) return t.text("workbench.publishing.project-unreadable");
    const using = going.flatMap((item) => usesRef(m, item, project) ?? []);
    if (isProjectSettled(m, project)) return t.text(using.every(({ state }) => state === "current") ? "workbench.publishing.project-uses-this" : "workbench.publishing.project-has-this");
    if (!using.length) return "";
    if (going.length === 1) return t.text("workbench.publishing.project-uses", { version: versionName(using[0]!) });
    return using.length === going.length ? t.text("workbench.publishing.project-uses-all") : t.text("workbench.publishing.project-uses-some", { n: using.length, total: going.length });
  };
  const projectRow = (project: PushPreviewProject) => {
    const done = isProjectSettled(m, project), on = project.turns_on.map((plugin) => titles[plugin] ?? plugin);
    const also = on.length && !done ? `<small class="publish-also">${escapeHtml(t.text("workbench.publishing.also-turns-on", { plugins: listArg(on) }))}</small>` : "";
    return `<label class="publish-row publish-project"${done ? " data-done" : ""}>${renderCheckbox({ checked: done || isProjectPicked(m, project), disabled: done, attrs: { "data-publish-project": project.project_id } })}${wordsLine(project.title, projectNote(project), also)}</label>`;
  };
  const label = targets.some((project) => project.turns_on.length) ? t.text("workbench.publishing.publish-turning-on")
    : going.length > 1 ? t.text("workbench.publishing.publish-n", { n: going.length }) : t.text("workbench.publishing.publish");
  const problemBlock = m.problem ? `<p class="publish-note" data-publish-problem role="alert"></p>${winBtn(t.text("common.control.retry"), "again")}` : "";
  return `<h2>${escapeHtml(t.text("workbench.publishing.waiting"))}</h2>${
    m.unfinished.length
      ? `<h3>${escapeHtml(t.text("workbench.publishing.left-over"))}</h3>${m.unfinished.map(({ title, target: { publication, partition_id, state } }) => {
          const project = m.look?.projects.find(({ project_id }) => project_id === partition_id)?.title ?? t.text("workbench.publishing.project-gone");
          const version = versionName(publication);
          return `<div class="publish-row">${wordsLine(title, t.text(state === "published" ? "workbench.publishing.left-to" : "workbench.publishing.left-in", { version, project }))}${
            state === "published"
              ? winBtn(t.text("workbench.publishing.finish"), "resume", { attrs: { "data-version": publication.version.asset_uuid } })
              : winBtn(t.text("workbench.publishing.withdraw-again"), "withdraw-again", { attrs: { "data-version": publication.version.asset_uuid } })
          }</div>`;
        }).join("")}${items.length ? `<h3>${escapeHtml(t.text("workbench.publishing.this-time"))}</h3>` : ""}`
      : ""
  }${items.map((item, at) =>
    `<div class="publish-row"><button type="button" class="publish-name" data-publish="open" data-at="${at}" title="${escapeHtml(item.title)}">${wordsLine(item.title || t.text("workbench.index.untitled"), itemNote(item))}</button>${renderButton(
      { variant: "ghost", icon: "x", iconOnly: true, label: t.text("workbench.publishing.take-named", { title: item.title }), attrs: { "data-publish": "take", "data-at": String(at) } },
    )}</div>`,
  ).join("")}${
    m.finding
      ? `<div class="publish-find"><input class="mw-input" type="search" data-publish-find value="${escapeHtml(m.finding.query)}" placeholder="${escapeHtml(t.text("workbench.publishing.find"))}" aria-label="${escapeHtml(t.text("workbench.publishing.find"))}" autocomplete="off"><div data-publish-found></div></div>`
      : quietBtn(t.text("workbench.publishing.find-more"), "find", "search")
  }${
    items.length
      ? `<h3 id="publish-to">${escapeHtml(t.text("workbench.publishing.send-to"))}</h3><div role="group" aria-labelledby="publish-to">${
          m.look ? m.look.projects.map(projectRow).join("") : m.problem ? "" : renderSkeleton({ className: "publish-sk" }).repeat(3)
        }</div>${
          m.problem ? problemBlock
            : m.naming ? `<form data-publish-name><input class="mw-input" placeholder="${escapeHtml(t.text("workbench.publishing.project-name"))}" aria-label="${escapeHtml(t.text("workbench.publishing.project-name"))}" autocomplete="off"></form>`
            : quietBtn(t.text("workbench.publishing.new-project"), "name", "plus")
        }<p class="publish-note">${escapeHtml(t.text(m.look?.projects.length && m.look.projects.every((p) => isProjectSettled(m, p)) ? "workbench.publishing.all-have-it" : "workbench.publishing.read-only-there"))}</p><footer>${winBtn(label, "send", { variant: "primary", size: "md", disabled: !targets.length || !going.length || !canSend(m) })}</footer>`
      : problemBlock
  }`;
}

function renderSendingView(m: PublishModel): string {
  const t = globalThis.t, left = missingCount(m), running = m.step === "sending";
  const items = [...new Set(m.deliveries.map(({ item }) => item))];
  const landed = ({ item, project, version }: Delivery) => {
    const before = usesRef(m, item, project);
    return before && before.version.asset_uuid !== version?.asset_uuid ? t.text("workbench.publishing.there-still-uses", { version: versionName(before) }) : t.text("workbench.publishing.there");
  };
  return `<h2>${escapeHtml(t.text(running ? "workbench.publishing.sending" : left ? "workbench.publishing.missing-n" : "workbench.publishing.sent-all", { n: left }))}</h2>${items.map((item) => {
    const mine = m.deliveries.filter((one) => one.item === item), version = mine.find((one) => one.version)?.version;
    return `<h3>${escapeHtml(item.title)}${version ? `<small>${escapeHtml(versionHeading({ version }))}</small>` : ""}</h3>${mine.map((one) =>
      `<div class="publish-row" data-state="${one.state}">${one.state === "running" ? renderSpinner() : icon(one.state === "there" ? "check" : "circle-alert")}${wordsLine(
        one.project.title, one.state === "there" ? landed(one) : one.state === "refused" ? (one.reason ?? t.text("workbench.publishing.refused")) : "",
      )}${one.state === "missing" && !running ? winBtn(t.text("workbench.publishing.finish"), "deliver", { attrs: { "data-at": String(m.deliveries.indexOf(one)) } }) : ""}</div>`,
    ).join("")}`;
  }).join("")}${left && !running ? `<p class="publish-note">${escapeHtml(t.text("workbench.publishing.finish-sends"))}</p>` : ""}${
    running ? "" : `<footer>${winBtn(t.text("common.control.done"), "done")}</footer>`
  }`;
}

function drawFoundCandidates(root: HTMLElement, m: PublishModel): void {
  const place = root.querySelector<HTMLElement>("[data-publish-found]");
  if (!place) return;
  if (m.finding?.problem) {
    place.innerHTML = '<p class="publish-note" role="alert"></p>';
    return molisWorkRequest.show(place.querySelector("p")!, m.finding.problem, globalThis.t.text("workbench.publishing.could-not-read"));
  }
  if (!m.finding?.found) return place.replaceChildren();
  const found = m.finding.found.filter((one) => !m.host.toPublish.has(one));
  place.innerHTML = found.length
    ? found.map(({ kind, id, label, plugin_title }) =>
        `<button type="button" class="publish-row publish-candidate" data-publish="put" data-item="${escapeHtml(JSON.stringify({ kind, id, title: label }))}">${wordsLine(label, plugin_title)}</button>`).join("")
    : `<p class="publish-note">${escapeHtml(globalThis.t.text("workbench.publishing.find-none"))}</p>`;
}

interface PublishWindowActions {
  draw(): void;
  read(again?: boolean): Promise<void>;
  find(query: string): Promise<void>;
  send(): Promise<void>;
  check(): Promise<void>;
  resume(version: string): Promise<void>;
  withdrawAgain(version: string): Promise<void>;
  deliverOne(at: number): void;
}

function bindPublishWindowEvents(root: HTMLElement, m: PublishModel, a: PublishWindowActions): void {
  const { host } = m;
  root.addEventListener("click", (event) => {
    const target = (event.target as Element).closest<HTMLElement>("[data-publish]");
    if (!target) return;
    const at = Number(target.dataset.at);
    switch (target.dataset.publish) {
      case "open": { const item = host.toPublish.items()[at]!; host.close(); return void host.openObject({ kind: item.kind, id: item.id }); }
      case "take": return host.toPublish.take(host.toPublish.items()[at]!);
      case "put": m.finding = null; return host.toPublish.put(JSON.parse(target.dataset.item!) as ToPublishItem);
      case "find": m.finding = { query: "", found: null }; a.draw(); root.querySelector<HTMLInputElement>("[data-publish-find]")?.focus(); return;
      case "name": m.naming = { draft: host.toPublish.draft(), value: "", saving: false }; a.draw(); return root.querySelector<HTMLInputElement>("[data-publish-name] input")?.focus();
      case "again": m.problem = null; a.draw(); return void a.read(true);
      case "send": return void a.send();
      case "check": (target as HTMLButtonElement).disabled = true; m.drawn = ""; return void a.check();
      case "resume": case "withdraw-again":
        (target as HTMLButtonElement).disabled = true; m.drawn = "";
        return void (target.dataset.publish === "resume" ? a.resume : a.withdrawAgain)(target.dataset.version!);
      case "deliver": return a.deliverOne(at);
      case "done": return host.close();
    }
  });
  root.addEventListener("change", (event) => {
    const project = (event.target as HTMLInputElement).dataset.publishProject;
    if (project) host.toPublish.tick(project, (event.target as HTMLInputElement).checked);
  });
  root.addEventListener("input", (event) => {
    const input = event.target as HTMLInputElement;
    if (input.matches("[data-publish-find]")) void a.find(input.value);
    if (input.matches("[data-publish-name] input") && m.naming) m.naming.value = input.value;
  });
  root.addEventListener("submit", (event) => {
    const form = (event.target as HTMLElement).closest<HTMLFormElement>("[data-publish-name]");
    if (!form) return;
    event.preventDefault();
    const naming = m.naming, name = form.querySelector("input")!.value.trim();
    if (!name || !naming || naming.saving || naming.draft !== host.toPublish.draft()) return;
    naming.saving = true; m.drawn = ""; a.draw();
    molisWorkRequest<{ project: { project_id: string } }>("/api/settings/projects", { body: { display_name: name } }).then(
      ({ project }) => {
        if (m.naming !== naming || naming.draft !== host.toPublish.draft()) {
          const t = globalThis.t;
          return host.showToast(t.text("workbench.index.made-into-noun-title", { noun: t.text("common.action-field.project"), title: name }));
        }
        m.naming = null;
        if (host.toPublish.ticks()[project.project_id] === undefined) host.toPublish.tick(project.project_id, true);
        if (host.isOpen()) void a.read(true);
      },
      (error) => {
        if (m.naming === naming) { naming.saving = false; m.drawn = ""; a.draw(); }
        host.showToast(error, true);
      },
    );
  });
}

function drawPublishWindow(root: HTMLElement, m: PublishModel): void {
  const { host } = m, t = globalThis.t;
  if (!host.isOpen()) return;
  if (m.naming && m.naming.draft !== host.toPublish.draft()) m.naming = null;
  const html = m.step === "choosing" ? renderChoosingView(m)
    : m.step === "unknown" ? `<h2>${escapeHtml(t.text("workbench.publishing.no-answer"))}</h2><p class="publish-note">${escapeHtml(t.text("workbench.publishing.check-first"))}</p><footer>${winBtn(t.text("workbench.publishing.check"), "check", { variant: "primary", size: "md" })}</footer>`
    : renderSendingView(m);
  if (html === m.drawn) return drawFoundCandidates(root, m);
  const back = focusKeyOf(root, document.activeElement), scroll = root.scrollTop;
  root.innerHTML = m.drawn = html;
  root.scrollTop = scroll;
  const problemNote = root.querySelector<HTMLElement>("[data-publish-problem]");
  if (m.problem && m.step === "choosing" && problemNote) molisWorkRequest.show(problemNote, m.problem, t.text("workbench.publishing.could-not-read"));
  const name = root.querySelector<HTMLInputElement>("[data-publish-name] input");
  if (name && m.naming) { name.value = m.naming.value; name.disabled = m.naming.saving; }
  drawFoundCandidates(root, m);
  if (back) (root.querySelector<HTMLElement>(back) ?? root.querySelector<HTMLElement>("button, input"))?.focus({ preventScroll: true });
}

async function findPublishCandidates(root: HTMLElement, m: PublishModel, query: string): Promise<void> {
  if (!m.finding) return;
  const request = m.finding = { query, found: null };
  drawFoundCandidates(root, m);
  if (!query.trim()) return;
  await new Promise((resolve) => setTimeout(resolve, 160));
  if (m.finding !== request) return;
  const answer = await molisWorkRequest<SearchReferencesResponse>(m.host.route("/api/search/references"), { body: { kinds: m.host.kinds(), query, limit: 20 }, readOnly: true })
    .then(({ candidates }) => ({ found: candidates }), (problem: unknown) => ({ found: null, problem }));
  if (m.finding !== request) return;
  m.finding = { query, ...answer };
  drawFoundCandidates(root, m);
}

async function checkUnknownDeliveries(m: PublishModel, draw: () => void, finish: () => void): Promise<void> {
  try {
    for (const item of new Set(m.deliveries.filter(({ state }) => state === "unknown").map((one) => one.item))) {
      const { targets, changed } = await m.host.ask<{ targets: PushTargetView[]; changed: boolean | null }>("targets", { subject: { kind: item.kind, id: item.id } }, { look: true });
      const published = targets.filter(({ state }) => state === "published"), newest = published[0]?.publication.version.asset_uuid;
      for (const one of m.deliveries.filter((d) => d.item === item && d.state === "unknown")) {
        const target = published.find(({ partition_id, publication }) => partition_id === one.project.project_id && (publication.published_at >= m.startedAt || (changed === false && publication.version.asset_uuid === newest)));
        one.state = !target ? "refused" : target.settled ? "there" : "missing";
        one.version = target?.publication.version;
      }
    }
    finish();
  } catch (error) { m.host.showToast(error, true); draw(); }
}

/** The window the circle opens: what goes, which projects get all of it, and what came of it. It goes on when it is closed. */
export function mountPublishWindow(root: HTMLElement, host: PublishWindowHost) {
  const t = globalThis.t, { ask, toPublish } = host;
  const m: PublishModel = { host, step: "choosing", deliveries: [], hadAll: [], startedAt: "", look: null, asked: "", problem: null, unfinished: [], finding: null, naming: null, ready: false, drawn: "" };
  const reads = latestRead(), flown = new WeakSet<Delivery>();
  let syncing: Promise<boolean> | null = null;

  const draw = () => drawPublishWindow(root, m);
  const become = (next: PublishingFlow["state"]) => { m.step = next; host.flow({ state: m.step, missing: missingCount(m) }); draw(); };
  const sayMissing = (targets: PushPublishResult["targets"]) => { const n = targets.filter(({ error_code }) => error_code).length; if (n) host.showToast(t.text("workbench.publishing.missing-n", { n }), true); };
  const sync = () => {
    const next = host.changed().then(() => true, () => false);
    syncing = next;
    void next.finally(() => { if (syncing === next) syncing = null; });
    return next;
  };
  const settle = () => {
    const sent = m.deliveries.map(({ item }) => item).filter((item) => !m.deliveries.some((one) => one.item === item && one.state === "refused"));
    const done = [...sent, ...m.hadAll];
    const retry = m.deliveries.some(({ state, item }) => state === "refused" && toPublish.has(item));
    m.deliveries = []; m.hadAll = []; m.asked = "";
    become("choosing");
    toPublish.take(...done);
    if (!retry && toPublish.items().length) toPublish.chosenAgain();
  };
  const settleAfterSync = (round: Delivery[], refreshed: Promise<boolean>) => {
    const missingItems = round.filter((one) => one.state === "missing").map((one) => one.item);
    void refreshed.then((ok) => {
      if (!ok || host.isOpen() || m.step !== "sent" || m.deliveries !== round) return;
      const ready = missingItems.length ? missingItems.every((item) => stuckSent(m).some((one) => sameSubject(one.subject, item)))
        : round.some((one) => one.state === "refused" && toPublish.has(one.item));
      if (ready) settle();
    });
  };
  const finish = () => {
    const lost = m.deliveries.some(({ state }) => state === "unknown"), left = missingCount(m);
    const arrived = m.deliveries.filter((one) => one.state === "there" && !flown.has(one));
    arrived.forEach((one) => flown.add(one));
    if (arrived.length && root.isConnected) requestTransfer({ from: root, to: { kind: "project-switcher" }, count: arrived.length });
    become(lost ? "unknown" : "sent");
    const refreshed = lost ? null : sync();
    if (host.isOpen()) return;
    if (!lost) { if (left) settleAfterSync(m.deliveries, refreshed!); else settle(); }
    if (lost || left) host.showToast(lost ? t.text("workbench.publishing.no-answer") : t.text("workbench.publishing.missing-n", { n: left }), { action: { label: t.text("common.control.open"), onClick: () => host.reopen() } });
    else host.showToast(t.text("workbench.publishing.sent-all"));
  };
  const read = async (again = false) => {
    const items = goingItems(m), left = stuckSent(m);
    const key = previewKey(m);
    if (!again && key === m.asked) return;
    m.asked = key; m.ready = false; draw();
    const { signal, isCurrent } = reads.begin();
    try {
      const next = await ask<PushPreview>("preview", { subjects: items.map(({ kind, id }) => ({ kind, id })) }, { signal, look: true });
      if (!isCurrent()) return;
      const targets = await Promise.all(left.map(async ({ subject, latest }) =>
        (await ask<{ targets: PushTargetView[] }>("targets", { subject }, { signal, look: true })).targets.filter((target) => !target.settled).map((target) => ({ title: latest.version.snapshot.title, target }))));
      if (!isCurrent()) return;
      m.look = next; m.unfinished = targets.flat(); m.problem = null;
      if (previewKey(m) !== key) return void read();
      m.ready = true;
    } catch (error) { if (!isCurrent()) return; m.asked = ""; m.problem = error; }
    draw();
  };
  const send = async () => {
    const items = goingItems(m), projects = chosenProjects(m);
    if (!m.look || !items.length || !projects.length || m.step !== "choosing" || !canSend(m)) return;
    const turnsOn = projects.some((project) => project.turns_on.length);
    m.deliveries = items.flatMap((item) => projects.filter((project) => !hasCurrent(m, item, project)).map((project): Delivery => ({ item, project, state: "running" })));
    m.hadAll = items.filter((item) => !m.deliveries.some((one) => one.item === item));
    m.startedAt = new Date().toISOString();
    become("sending");
    for (const item of items) {
      const mine = m.deliveries.filter((one) => one.item === item);
      if (!mine.length) continue;
      try {
        const { publication, targets } = await ask<PushPublishResult>("publish", { subject: { kind: item.kind, id: item.id }, to_partition_ids: mine.map(({ project }) => project.project_id), ...(turnsOn ? { enable_plugin: true } : {}) });
        for (const one of mine) {
          const target = targets.find(({ partition_id }) => partition_id === one.project.project_id);
          one.version = publication.version;
          one.state = target && !target.error_code ? "there" : target?.reference_id ? "missing" : "refused";
        }
      } catch (error) {
        const unknown = stepOf(error) === "check_result";
        for (const one of mine) Object.assign(one, { state: unknown ? "unknown" : "refused", reason: unknown ? undefined : molisWorkRequest.text(error) });
      }
      draw();
    }
    finish();
  };

  bindPublishWindowEvents(root, m, {
    draw, read, find: (query) => findPublishCandidates(root, m, query), send, check: () => checkUnknownDeliveries(m, draw, finish),
    resume: async (version) => { await ask<{ targets: PushPublishResult["targets"] }>("resume", { version_uuid: version }).then(({ targets }) => sayMissing(targets), (e) => host.showToast(e, true)); await host.changed(); await read(true); },
    withdrawAgain: async (version) => { await ask<PushWithdrawResult>("withdraw", { version_uuid: version }).then(({ unfinished }) => unfinished.length && host.showToast(t.text("workbench.publishing.withdrawn-not-everywhere"), true), (e) => host.showToast(e, true)); await host.changed(); await read(true); },
    deliverOne: (at) => {
      const one = m.deliveries[at];
      if (m.step !== "sent" || one?.state !== "missing" || !one.version) return;
      // The host resumes the whole version. Keep its receipt until the result, also when the panel closes.
      const version_uuid = one.version.asset_uuid;
      const retry = m.deliveries.filter(other => other.state === "missing" && other.version?.asset_uuid === version_uuid);
      for (const target of retry) target.state = "running";
      become("sending");
      void ask<{ targets: PushPublishResult["targets"] }>("resume", { version_uuid })
        .then(({ targets }) => {
          for (const target of retry) {
            const answer = targets.find(({ partition_id }) => partition_id === target.project.project_id);
            target.state = answer && !answer.error_code ? "there" : "missing";
          }
          if (host.isOpen()) sayMissing(targets);
        }, (error) => {
          for (const target of retry) target.state = "missing";
          host.showToast(error, true);
        })
        .then(finish);
    },
  });

  return {
    draw() {
      if (m.step === "choosing" && !toPublish.items().length && !stuckSent(m).length && !m.finding && host.isOpen()) return host.close();
      draw();
      if (m.step === "choosing" && host.isOpen()) void read();
    },
    opened() {
      m.finding = null; draw();
      if (!root.contains(document.activeElement)) root.querySelector<HTMLElement>("button, input")?.focus({ preventScroll: true });
      if (m.step === "choosing") void read(true);
    },
    closed() {
      reads.abort(); m.asked = "";
      if (m.step !== "sent") return;
      if (m.deliveries.some(({ state }) => state === "missing")) settleAfterSync(m.deliveries, syncing ?? Promise.resolve(true));
      else settle();
    },
  };
}
export type PublishWindow = ReturnType<typeof mountPublishWindow>;
