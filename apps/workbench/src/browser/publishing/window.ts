import type { PushPreview, PushPreviewProject, PushPublishResult, PushPublished, PushTargetView, PushWithdrawResult } from "@molis-ai/molis-work-contracts/platform/push-publication";
import type { SearchReferenceCandidate, SearchReferencesResponse } from "@molis-ai/molis-work-contracts/services/search";
import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import { escapeHtml, icon, listArg, renderButton, renderCheckbox, renderSkeleton, renderSpinner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readClientPluginTitles } from "../../client-directory.js";
import type { PublishingFlow } from "./personal.js";
import { latestRead, type PublishingHost, type PublishingRequest } from "./ports.js";
import { sameSubject, type PublishSubject, type ToPublish, type ToPublishItem } from "./to-publish.js";
import { versionHeading, versionName } from "./words.js";
import { requestTransfer } from "../shell/spatial-transfer.js";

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

/** The window the circle opens: what goes, which projects get all of it, and what came of it. It goes on when it is closed. */
export function mountPublishWindow(root: HTMLElement, host: PublishWindowHost) {
  const t = globalThis.t,
    { ask, toPublish } = host;
  let step: PublishingFlow["state"] = "choosing",
    deliveries: Delivery[] = [],
    /** What was put aside for this round and every chosen project had already. */
    hadAll: readonly ToPublishItem[] = [],
    startedAt = "",
    look: PushPreview | null = null,
    reads = latestRead(),
    asked = "",
    problem: unknown = null,
    unfinished: Unfinished[] = [],
    finding: { query: string; found: readonly SearchReferenceCandidate[] | null; problem?: unknown; seq: number } | null = null,
    naming = false,
    /** What stands in the window: the same again is left alone, so a press under way is not lost with the button it is on. */
    drawn = "";

  /** Its plugin is on in the personal space, as the Host says it; until that is read, as the page's own directory does. */
  const can = ({ kind }: PublishSubject) => host.kinds().includes(kind) && (look?.kinds.includes(kind) ?? true);
  const going = () => toPublish.items().filter(can);
  /** What a publishing before this one left unfinished. */
  const stuck = () => (host.sent() ?? []).flatMap((one) => (one.unfinished && one.subject ? [{ ...one, subject: one.subject }] : []));
  const seen = (item: PublishSubject) => look?.items.findIndex((one) => sameSubject(one.subject, item)) ?? -1;
  const referenceOf = (item: PublishSubject, project: PushPreviewProject) => project.references?.[seen(item)] ?? null;
  const uses = (item: PublishSubject, project: PushPreviewProject) => {
    const reference = referenceOf(item, project);
    return reference && reference.state !== "withdrawn" ? reference : null;
  };
  /** The project already has what publishing this now would send. */
  const hasIt = (item: PublishSubject, project: PushPreviewProject) => {
    const one = look?.items[seen(item)];
    return Boolean(one && one.changed === false && one.newest && one.newest_in.includes(project.project_id) && uses(item, project));
  };
  const settled = (project: PushPreviewProject) => going().length > 0 && going().every((item) => hasIt(item, project));
  /** Ticked by the person, or not touched by them and using every one of these already (decision 72, spec §2.3). */
  const picked = (project: PushPreviewProject) =>
    !settled(project) && (toPublish.ticks()[project.project_id] ?? (going().length > 0 && going().every((item) => uses(item, project))));
  const chosen = () => look?.projects.filter(picked) ?? [];
  const missing = () => deliveries.filter(({ state }) => state === "missing" || state === "refused").length;

  /* ---- Reading ---- */
  const read = async (again = false) => {
    const items = going(),
      left = stuck(),
      key = JSON.stringify([items.map(({ kind, id }) => [kind, id]), left.map(({ latest }) => latest.version.asset_uuid)]);
    if (!again && key === asked) return;
    asked = key;
    const { signal, isCurrent } = reads.begin();
    try {
      const next = await ask<PushPreview>("preview", { subjects: items.map(({ kind, id }) => ({ kind, id })) }, { signal, look: true });
      if (!isCurrent()) return;
      const targets = await Promise.all(
        left.map(async ({ subject, latest }) =>
          (await ask<{ targets: PushTargetView[] }>("targets", { subject }, { signal, look: true })).targets
            .filter((target) => !target.settled)
            .map((target) => ({ title: latest.version.snapshot.title, target })),
        ),
      );
      if (!isCurrent()) return;
      look = next;
      unfinished = targets.flat();
      problem = null;
      // Which can go is known only now: what a project lacks is asked for those alone.
      if (going().length !== items.length) return void read();
    } catch (error) {
      if (!isCurrent()) return;
      asked = "";
      problem = error;
    }
    draw();
  };
  const find = async (query: string) => {
    if (!finding) return;
    const seq = (finding = { query, found: query.trim() ? finding.found : null, seq: finding.seq + 1 }).seq;
    if (!query.trim()) return drawFound();
    await new Promise((resolve) => setTimeout(resolve, 160));
    if (finding?.seq !== seq) return;
    const answer = await molisWorkRequest<SearchReferencesResponse>(host.route("/api/search/references"), {
      body: { kinds: host.kinds(), query, limit: 20 },
      readOnly: true,
    }).then(
      ({ candidates }) => ({ found: candidates }),
      (problem: unknown) => ({ found: null, problem }),
    );
    if (finding?.seq !== seq) return;
    finding = { query, seq, ...answer };
    drawFound();
  };

  /* ---- Sending ---- */
  const send = async () => {
    const items = going(),
      projects = chosen();
    if (!look || !items.length || !projects.length || step !== "choosing") return;
    const turnsOn = projects.some((project) => project.turns_on.length);
    deliveries = items.flatMap((item) => projects.filter((project) => !hasIt(item, project)).map((project): Delivery => ({ item, project, state: "running" })));
    hadAll = items.filter((item) => !deliveries.some((one) => one.item === item));
    startedAt = new Date().toISOString();
    become("sending");
    for (const item of items) {
      const mine = deliveries.filter((one) => one.item === item);
      if (!mine.length) continue;
      try {
        const { publication, targets } = await ask<PushPublishResult>("publish", {
          subject: { kind: item.kind, id: item.id },
          to_partition_ids: mine.map(({ project }) => project.project_id),
          ...(turnsOn ? { enable_plugin: true } : {}),
        });
        for (const one of mine) {
          const target = targets.find(({ partition_id }) => partition_id === one.project.project_id);
          one.version = publication.version;
          one.state = target && !target.error_code ? "there" : target?.reference_id ? "missing" : "refused";
        }
      } catch (error) {
        const unknown = (error as { code?: string }).code === UI_HOST_CLIENT_CODES.outcomeUnknown;
        for (const one of mine) Object.assign(one, { state: unknown ? "unknown" : "refused", reason: unknown ? undefined : molisWorkRequest.text(error) });
      }
      draw();
    }
    finish();
  };
  const flown = new WeakSet<Delivery>();
  let syncing: Promise<boolean> | null = null;
  const sync = () => {
    const next = host.changed().then(
      () => true,
      () => false,
    );
    syncing = next;
    void next.finally(() => {
      if (syncing === next) syncing = null;
    });
    return next;
  };
  const settleAfterSync = (round: Delivery[], refreshed: Promise<boolean>) => {
    const missingItems = round.filter((one) => one.state === "missing").map((one) => one.item);
    void refreshed.then((ok) => {
      if (!ok || host.isOpen() || step !== "sent" || deliveries !== round) return;
      const ready = missingItems.length
        ? missingItems.every((item) => stuck().some((one) => sameSubject(one.subject, item)))
        : round.some((one) => one.state === "refused" && toPublish.has(one.item));
      if (!ready) return;
      settle();
    });
  };
  const finish = () => {
    const lost = deliveries.some(({ state }) => state === "unknown"),
      left = missing(),
      arrived = deliveries.filter((one) => one.state === "there" && !flown.has(one));
    // What arrived in the projects flies from the window to where the spaces are switched (spatial transfer, T-12): only what the
    // Host confirmed there and has not flown yet (a later check finds more), never what was refused or is not known.
    arrived.forEach((one) => flown.add(one));
    if (arrived.length && root.isConnected) requestTransfer({ from: root, to: { kind: "project-switcher" }, count: arrived.length });
    become(lost ? "unknown" : "sent");
    const refreshed = lost ? null : sync();
    if (host.isOpen()) return;
    if (!lost) {
      if (left) settleAfterSync(deliveries, refreshed!);
      else settle();
    }
    if (lost || left)
      host.showToast(lost ? t.text("workbench.publishing.no-answer") : t.text("workbench.publishing.missing-n", { n: left }), {
        action: { label: t.text("workbench.publishing.look"), onClick: () => host.reopen() },
      });
    else host.showToast(t.text("workbench.publishing.sent-all"));
  };
  /** Looks at what was recorded; it sends nothing, so nothing can go twice. */
  const check = async () => {
    try {
      for (const item of new Set(deliveries.filter(({ state }) => state === "unknown").map((one) => one.item))) {
        const { targets, changed } = await ask<{ targets: PushTargetView[]; changed: boolean | null }>("targets", { subject: { kind: item.kind, id: item.id } }, { look: true });
        const published = targets.filter(({ state }) => state === "published"),
          newest = published[0]?.publication.version.asset_uuid;
        for (const one of deliveries.filter((delivery) => delivery.item === item && delivery.state === "unknown")) {
          const target = published.find(
            ({ partition_id, publication }) =>
              partition_id === one.project.project_id &&
              (publication.published_at >= startedAt || (changed === false && publication.version.asset_uuid === newest)),
          );
          one.state = !target ? "refused" : target.settled ? "there" : "missing";
          one.version = target?.publication.version;
        }
      }
      finish();
    } catch (error) {
      host.showToast(error, true);
      draw();
    }
  };
  /** Only this version, and only where it did not arrive; a later edit is not sent along. */
  const resume = async (version: string) => {
    await ask<{ targets: PushPublishResult["targets"] }>("resume", { version_uuid: version })
      .then(({ targets }) => sayMissing(targets))
      .catch((error) => host.showToast(error, true));
    await host.changed();
    await read(true);
  };
  const sayMissing = (targets: PushPublishResult["targets"]) => {
    const n = targets.filter(({ error_code }) => error_code).length;
    if (n) host.showToast(t.text("workbench.publishing.missing-n", { n }), true);
  };
  const withdrawAgain = async (version: string) => {
    await ask<PushWithdrawResult>("withdraw", { version_uuid: version })
      .then(({ unfinished }) => unfinished.length && host.showToast(t.text("workbench.publishing.withdrawn-not-everywhere"), true))
      .catch((error) => host.showToast(error, true));
    await host.changed();
    await read(true);
  };
  /** What went is no longer waiting. What was not recorded anywhere stays, to be published again, and so does what was put aside since. */
  const settle = () => {
    const sent = deliveries.map(({ item }) => item).filter((item) => !deliveries.some((one) => one.item === item && one.state === "refused"));
    const done = [...sent, ...hadAll];
    deliveries = [];
    hadAll = [];
    asked = "";
    become("choosing");
    toPublish.take(...done);
    if (toPublish.items().length) toPublish.chosenAgain();
  };
  const become = (next: PublishingFlow["state"]) => {
    step = next;
    host.flow({ state: step, missing: missing() });
    draw();
  };

  /* ---- Drawing ---- */
  const button = (label: string, act: string, more: Partial<Parameters<typeof renderButton>[0]> = {}) =>
    renderButton({ variant: "secondary", size: "sm", label, ...more, attrs: { "data-publish": act, ...more.attrs } });
  const quiet = (label: string, act: string, glyph: "plus" | "search") =>
    `<button type="button" class="publish-quiet" data-publish="${act}">${icon(glyph)}${escapeHtml(label)}</button>`;
  const line = (name: string, note: string, more = "") =>
    `<span class="publish-words"><span>${escapeHtml(name)}</span>${note ? `<small>${escapeHtml(note)}</small>` : ""}${more}</span>`;

  const itemNote = (item: ToPublishItem) => {
    if (!can(item)) return t.text("workbench.publishing.item-off");
    const one = look?.items[seen(item)];
    if (!one) return "";
    if (!one.newest) return t.text(host.sent()?.some((sent) => sent.subject && sameSubject(sent.subject, item)) ? "workbench.publishing.item-withdrawn" : "workbench.publishing.item-new");
    const version = versionName(one.newest);
    return one.changed === null ? t.text("workbench.publishing.item-last", { version }) : t.text(one.changed ? "workbench.publishing.item-changed" : "workbench.publishing.item-same", { version });
  };
  const projectNote = (project: PushPreviewProject) => {
    if (!project.references) return t.text("workbench.publishing.project-unreadable");
    const items = going(),
      using = items.flatMap((item) => uses(item, project) ?? []);
    if (settled(project)) return t.text(using.every(({ state }) => state === "current") ? "workbench.publishing.project-uses-this" : "workbench.publishing.project-has-this");
    if (!using.length) return "";
    if (items.length === 1) return t.text("workbench.publishing.project-uses", { version: versionName(using[0]!) });
    return using.length === items.length ? t.text("workbench.publishing.project-uses-all") : t.text("workbench.publishing.project-uses-some", { n: using.length, total: items.length });
  };
  const turnsOn = (project: PushPreviewProject) => {
    const titles = readClientPluginTitles(document);
    return project.turns_on.map((plugin) => titles[plugin] ?? plugin);
  };
  const projectRow = (project: PushPreviewProject) => {
    const done = settled(project),
      on = turnsOn(project);
    const also = on.length && !done ? `<small class="publish-also">${escapeHtml(t.text("workbench.publishing.also-turns-on", { plugins: listArg(on) }))}</small>` : "";
    return `<label class="publish-row publish-project"${done ? " data-done" : ""}>${renderCheckbox({ checked: done || picked(project), disabled: done, attrs: { "data-publish-project": project.project_id } })}${line(project.title, projectNote(project), also)}</label>`;
  };
  const choosing = () => {
    const items = toPublish.items(),
      targets = chosen();
    const label = targets.some((project) => project.turns_on.length)
      ? t.text("workbench.publishing.publish-turning-on")
      : going().length > 1
        ? t.text("workbench.publishing.publish-n", { n: going().length })
        : t.text("workbench.publishing.publish");
    const problemBlock = problem
      ? `<p class="publish-note" data-publish-problem role="alert"></p>${button(t.text("common.control.retry"), "again")}`
      : "";
    return `<h2>${escapeHtml(t.text("workbench.publishing.waiting"))}</h2>${
      unfinished.length
        ? `<h3>${escapeHtml(t.text("workbench.publishing.left-over"))}</h3>${unfinished
            .map(({ title, target: { publication, partition_id, state } }) => {
              const project = look?.projects.find(({ project_id }) => project_id === partition_id)?.title ?? t.text("workbench.publishing.project-gone"),
                version = versionName(publication);
              return `<div class="publish-row">${line(title, t.text(state === "published" ? "workbench.publishing.left-to" : "workbench.publishing.left-in", { version, project }))}${
                state === "published"
                  ? button(t.text("workbench.publishing.finish"), "resume", { attrs: { "data-version": publication.version.asset_uuid } })
                  : button(t.text("workbench.publishing.withdraw-again"), "withdraw-again", { attrs: { "data-version": publication.version.asset_uuid } })
              }</div>`;
            })
            .join("")}${items.length ? `<h3>${escapeHtml(t.text("workbench.publishing.this-time"))}</h3>` : ""}`
        : ""
    }${items
      .map(
        (item, at) =>
          `<div class="publish-row"><button type="button" class="publish-name" data-publish="open" data-at="${at}" title="${escapeHtml(item.title)}">${line(item.title || t.text("workbench.index.untitled"), itemNote(item))}</button>${renderButton(
            { variant: "ghost", icon: "x", iconOnly: true, label: t.text("workbench.publishing.take-named", { title: item.title }), attrs: { "data-publish": "take", "data-at": String(at) } },
          )}</div>`,
      )
      .join("")}${
      finding
        ? `<div class="publish-find"><input class="mw-input" type="search" data-publish-find value="${escapeHtml(finding.query)}" placeholder="${escapeHtml(t.text("workbench.publishing.find"))}" aria-label="${escapeHtml(t.text("workbench.publishing.find"))}" autocomplete="off"><div data-publish-found></div></div>`
        : quiet(t.text("workbench.publishing.find-more"), "find", "search")
    }${
      items.length
        ? `<h3 id="publish-to">${escapeHtml(t.text("workbench.publishing.send-to"))}</h3><div role="group" aria-labelledby="publish-to">${
            look ? look.projects.map(projectRow).join("") : problem ? "" : renderSkeleton({ className: "publish-sk" }).repeat(3)
          }</div>${
            problem
              ? problemBlock
              : naming
                ? `<form data-publish-name><input class="mw-input" placeholder="${escapeHtml(t.text("workbench.publishing.project-name"))}" aria-label="${escapeHtml(t.text("workbench.publishing.project-name"))}" autocomplete="off"></form>`
                : quiet(t.text("workbench.publishing.new-project"), "name", "plus")
          }<p class="publish-note">${escapeHtml(t.text(look?.projects.length && look.projects.every(settled) ? "workbench.publishing.all-have-it" : "workbench.publishing.read-only-there"))}</p><footer>${button(label, "send", { variant: "primary", size: "md", disabled: !targets.length || !going().length })}</footer>`
        : problemBlock
    }`;
  };
  const landed = ({ item, project, version }: Delivery) => {
    const before = uses(item, project);
    return before && before.version.asset_uuid !== version?.asset_uuid ? t.text("workbench.publishing.there-still-uses", { version: versionName(before) }) : t.text("workbench.publishing.there");
  };
  const sending = () => {
    const left = missing(),
      running = step === "sending";
    const items = [...new Set(deliveries.map(({ item }) => item))];
    return `<h2>${escapeHtml(t.text(running ? "workbench.publishing.sending" : left ? "workbench.publishing.missing-n" : "workbench.publishing.sent-all", { n: left }))}</h2>${items
      .map((item) => {
        const mine = deliveries.filter((one) => one.item === item),
          version = mine.find((one) => one.version)?.version;
        return `<h3>${escapeHtml(item.title)}${version ? `<small>${escapeHtml(versionHeading({ version }))}</small>` : ""}</h3>${mine
          .map(
            (one) =>
              `<div class="publish-row" data-state="${one.state}">${one.state === "running" ? renderSpinner() : icon(one.state === "there" ? "check" : "circle-alert")}${line(
                one.project.title,
                one.state === "there" ? landed(one) : one.state === "refused" ? (one.reason ?? t.text("workbench.publishing.refused")) : "",
              )}${one.state === "missing" && !running ? button(t.text("workbench.publishing.finish"), "deliver", { attrs: { "data-at": String(deliveries.indexOf(one)) } }) : ""}</div>`,
          )
          .join("")}`;
      })
      .join("")}${left && !running ? `<p class="publish-note">${escapeHtml(t.text("workbench.publishing.finish-sends"))}</p>` : ""}${
      running ? "" : `<footer>${button(t.text("common.control.done"), "done")}</footer>`
    }`;
  };
  const unknown = () =>
    `<h2>${escapeHtml(t.text("workbench.publishing.no-answer"))}</h2><p class="publish-note">${escapeHtml(t.text("workbench.publishing.check-first"))}</p><footer>${button(t.text("workbench.publishing.check"), "check", { variant: "primary", size: "md" })}</footer>`;

  const drawFound = () => {
    const place = root.querySelector<HTMLElement>("[data-publish-found]");
    if (!place) return;
    if (finding?.problem) {
      place.innerHTML = '<p class="publish-note" role="alert"></p>';
      return molisWorkRequest.show(place.querySelector("p")!, finding.problem, t.text("workbench.publishing.could-not-read"));
    }
    if (!finding?.found) return place.replaceChildren();
    const found = finding.found.filter((one) => !toPublish.has(one));
    place.innerHTML = found.length
      ? found
          .map(
            ({ kind, id, label, plugin_title }) =>
              `<button type="button" class="publish-row publish-candidate" data-publish="put" data-item="${escapeHtml(JSON.stringify({ kind, id, title: label }))}">${line(label, plugin_title)}</button>`,
          )
          .join("")
      : `<p class="publish-note">${escapeHtml(t.text("workbench.publishing.find-none"))}</p>`;
  };
  const focusKey = (node: Element | null) => {
    if (!(node instanceof HTMLElement) || !root.contains(node)) return "";
    const { publish, at, publishProject } = node.dataset;
    if (publishProject) return `[data-publish-project="${CSS.escape(publishProject)}"]`;
    if (publish) return `[data-publish="${publish}"]${at ? `[data-at="${at}"]` : ""}`;
    return node.matches("[data-publish-find]") ? "[data-publish-find]" : node.closest("[data-publish-name]") ? "[data-publish-name] input" : "";
  };
  const draw = () => {
    if (!host.isOpen()) return;
    const html = step === "choosing" ? choosing() : step === "unknown" ? unknown() : sending();
    if (html === drawn) return drawFound();
    const back = focusKey(document.activeElement),
      typed = root.querySelector<HTMLInputElement>("[data-publish-name] input")?.value,
      scroll = root.scrollTop;
    root.innerHTML = drawn = html;
    root.scrollTop = scroll;
    const problemNote = root.querySelector<HTMLElement>("[data-publish-problem]");
    if (problem && step === "choosing" && problemNote) molisWorkRequest.show(problemNote, problem, t.text("workbench.publishing.could-not-read"));
    const name = root.querySelector<HTMLInputElement>("[data-publish-name] input");
    if (name && typed) name.value = typed;
    drawFound();
    if (back) (root.querySelector<HTMLElement>(back) ?? root.querySelector<HTMLElement>("button, input"))?.focus({ preventScroll: true });
  };

  /* ---- Acting ---- */
  root.addEventListener("click", (event) => {
    const target = (event.target as Element).closest<HTMLElement>("[data-publish]");
    if (!target) return;
    const at = Number(target.dataset.at);
    switch (target.dataset.publish) {
      case "open": {
        const item = toPublish.items()[at]!;
        host.close();
        return void host.openObject({ kind: item.kind, id: item.id });
      }
      case "take":
        return toPublish.take(toPublish.items()[at]!);
      case "put":
        finding = null;
        return toPublish.put(JSON.parse(target.dataset.item!) as ToPublishItem);
      case "find":
        finding = { query: "", found: null, seq: 0 };
        draw();
        root.querySelector<HTMLInputElement>("[data-publish-find]")?.focus();
        return;
      case "name":
        naming = true;
        draw();
        return root.querySelector<HTMLInputElement>("[data-publish-name] input")?.focus();
      case "again":
        problem = null;
        draw();
        return void read(true);
      case "send":
        return void send();
      case "check":
        (target as HTMLButtonElement).disabled = true;
        drawn = "";
        return void check();
      case "resume":
      case "withdraw-again":
        (target as HTMLButtonElement).disabled = true;
        drawn = "";
        return void (target.dataset.publish === "resume" ? resume : withdrawAgain)(target.dataset.version!);
      case "deliver": {
        const round = deliveries,
          one = round[at]!;
        one.state = "running";
        draw();
        return void ask<{ targets: PushPublishResult["targets"] }>("resume", { version_uuid: one.version!.asset_uuid })
          .then(({ targets }) => {
            for (const other of round.filter(({ version }) => version?.asset_uuid === one.version!.asset_uuid)) {
              const answer = targets.find(({ partition_id }) => partition_id === other.project.project_id);
              if (answer) other.state = answer.error_code ? "missing" : "there";
            }
            sayMissing(targets);
          })
          .catch((error) => {
            one.state = "missing";
            host.showToast(error, true);
          })
          // Closed meanwhile, this round is over and the circle is at the next one.
          .then(() => (deliveries === round ? become("sent") : undefined))
          .then(() => void sync());
      }
      case "done":
        return host.close();
    }
  });
  root.addEventListener("change", (event) => {
    const project = (event.target as HTMLInputElement).dataset.publishProject;
    if (project) toPublish.tick(project, (event.target as HTMLInputElement).checked);
  });
  root.addEventListener("input", (event) => {
    if ((event.target as HTMLElement).matches("[data-publish-find]")) void find((event.target as HTMLInputElement).value);
  });
  root.addEventListener("submit", (event) => {
    const form = (event.target as HTMLElement).closest<HTMLFormElement>("[data-publish-name]");
    if (!form) return;
    event.preventDefault();
    const input = form.querySelector("input")!,
      name = input.value.trim();
    if (!name || input.disabled) return;
    input.disabled = true;
    molisWorkRequest<{ project: { project_id: string } }>("/api/settings/projects", { body: { display_name: name } }).then(
      ({ project }) => {
        naming = false;
        toPublish.tick(project.project_id, true);
        void read(true);
      },
      (error) => {
        input.disabled = false;
        host.showToast(error, true);
      },
    );
  });

  return {
    draw() {
      if (step === "choosing" && !toPublish.items().length && !stuck().length && !finding && host.isOpen()) return host.close();
      draw();
      if (step === "choosing" && host.isOpen()) void read();
    },
    opened() {
      finding = null;
      naming = false;
      draw();
      // The panel took the focus before there was anything in it to hold it.
      if (!root.contains(document.activeElement)) root.querySelector<HTMLElement>("button, input")?.focus({ preventScroll: true });
      if (step === "choosing") void read(true);
    },
    closed() {
      reads.abort();
      asked = "";
      if (step === "sent") {
        if (missing() && syncing) settleAfterSync(deliveries, syncing);
        else settle();
      }
    },
  };
}
export type PublishWindow = ReturnType<typeof mountPublishWindow>;
