import type { FileEntry, FileEntriesPage } from "@molis-ai/molis-work-contracts/platform/actions";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type {
  PlacedObject,
  PlacementAttachKindView,
  PlacementConvertTarget,
  PlacementConvertTargetView,
  PlacementDescription,
  PlacementMoveResponse,
  PlacementOpen,
  PlacementSpaceView,
} from "@molis-ai/molis-work-contracts/services/placement";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { enablePlugin, spacePlugins } from "../browser-utils.js";
import { readSideFileSources } from "../side-tools/files/sources.js";
import type { PlacementHost } from "./ports.js";
import { placeOfObject, requestTransfer } from "./spatial-transfer.js";

export type PlacementFollowUp = { label: string; primary?: boolean; run(): void };
type Target = PlacementAttachKindView["targets"][number] & {
  project_id: string;
  kind: string;
  noun: string;
  open_view?: string;
};

export interface PlacementCtx {
  host: PlacementHost;
  t: PlacementHost["translate"];
  route: PlacementHost["route"];
  here(): string | null;
  title(): string;
  api<T = unknown>(path: string, body?: unknown, page?: string | null, signal?: AbortSignal): Promise<T>;
  spaces(): Promise<PlacementSpaceView[]>;
  clearSpaces(): void;
  desc(object: PlacedObject, fresh: boolean, page?: string, current?: () => boolean): Promise<PlacementDescription>;
  dirty(): void;
  draw(): void;
  open(open: PlacementOpen, title?: string): void;
  card(
    title: string,
    detail: unknown,
    actions: PlacementFollowUp[] | null,
    tone: string,
    onDismiss?: () => void,
  ): HTMLElement;
  pub(view: PlacementDescription): (() => void) | null;
  hasKind(kind: string): boolean;
  panel(): { el: HTMLElement | null; anchor: HTMLElement | null };
  openPanel(bar: HTMLElement, object: PlacedObject): Promise<void>;
  painted: WeakMap<HTMLElement, { signature: string; page: string | undefined }>;
  follow(view?: PlacementDescription | null): PlacementFollowUp[];
  use(view?: PlacementDescription): Promise<void>;
  move(view: PlacementDescription, mode: "move" | "copy"): Promise<void>;
  bind(view?: PlacementDescription): Promise<void>;
  addIn(targetId: string, targetKind: string): Promise<void>;
  create(
    station: string,
    kind: string,
    attachTo: { kind: string; id: string },
  ): Promise<{ kind: string; id: string; title: string; targetKind: string; targetId: string } | null>;
  mats(container?: ParentNode): void;
  rel(attempt?: number): Promise<void>;
}

export function domNode<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const value = document.createElement(tag);
  if (text !== undefined && text !== null) value.textContent = text;
  if (className) value.className = className;
  return value;
}

// A name that may be long: the row shortens it on screen only, and hovering shows it whole.
export function titledNode<K extends keyof HTMLElementTagNameMap>(tag: K, text: string) {
  const value = domNode(tag, text);
  value.title = text || "";
  return value;
}

export function ghostButton(text: string) {
  const value = domNode("button", text, "mw-btn mw-btn--ghost mw-btn--sm");
  value.type = "button";
  return value;
}

export function namedVerb(readText: PlacementHost["translate"], verb: string, title?: string) {
  return title ? readText("workbench.placement.verb-title", { verb, title }) : verb;
}

/**
 * Closing the dialog while `run` works aborts `signal`. Work that stops for it says no more. Work that goes on, or was done already, tells
 * how it went with its own card, or with an error card (`failed`) once the dialog can no longer say so.
 */
export function openPlacementDialog(
  c: PlacementCtx,
  title: string,
  lede: string,
  body: HTMLElement[],
  confirm: string,
  run: (data: FormData, signal: AbortSignal) => void | Promise<void>,
  failed = c.t("workbench.placement.couldn-t-do-that-right-now"),
) {
  const lifetime = new AbortController();
  const { el: panel, anchor: lastPanelAnchor } = c.panel();
  const active =
    document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : null;
  const opener = active && !panel?.contains(active) ? active : lastPanelAnchor;
  const shell = domNode("dialog", undefined, "mw-dialog placement-dialog");
  const form = domNode("form", undefined, "placement-dialog-form");
  form.method = "dialog";
  const header = domNode("header", undefined, "placement-dialog-head");
  header.append(domNode("h2", title));
  if (lede) header.append(domNode("p", lede));
  const content = domNode("div", undefined, "placement-dialog-body");
  content.append(...body);
  const error = domNode("p", "", "placement-dialog-error");
  error.setAttribute("role", "alert");
  const footer = domNode("footer", undefined, "placement-dialog-foot");
  const cancel = domNode("button", c.t("common.control.cancel"), "mw-btn mw-btn--secondary");
  cancel.type = "button";
  cancel.onclick = () => shell.close();
  const ok = domNode("button", confirm, "mw-btn mw-btn--primary");
  ok.type = "submit";
  ok.dataset.placementConfirm = "";
  footer.append(cancel, ok);
  form.append(header, content, error, footer);
  shell.append(form);
  document.body.append(shell);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    ok.disabled = true;
    error.textContent = "";
    try {
      await run(new FormData(form), lifetime.signal);
      shell.close();
    } catch (failure) {
      if (!shell.open) {
        if (!isAbort(failure) && (failure as { code?: unknown } | null)?.code !== "actions.cancelled") c.card(failed, failure, [], "error");
        return;
      }
      molisWorkRequest.show(error, failure);
      ok.disabled = false;
    }
  });
  shell.addEventListener("close", () => {
    lifetime.abort();
    shell.remove();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  });
  shell.showModal();
  return shell;
}

// A place that went away while the dialog was open leaves the choices, so it cannot be picked again; the error still shows.
async function dropGoneSpace(c: PlacementCtx, name: string, error: unknown): Promise<never> {
  c.clearSpaces();
  try {
    const now = new Set((await c.spaces()).map((space) => space.project_id));
    const inputs = [
      ...document.querySelectorAll<HTMLInputElement>('dialog.placement-dialog input[name="' + name + '"]'),
    ];
    inputs.forEach((input) => {
      if (!now.has(input.value)) input.closest<HTMLElement>(".placement-choice")?.remove();
    });
    const left = inputs.filter((input) => input.isConnected);
    if (left.length && !left.some((input) => input.checked)) left[0].checked = true;
  } catch {
    /* Preserve original error even if stale-option cleanup fails. */
  }
  throw error;
}

function choiceRow(name: string, value: string, title: string, detail: string, checked: boolean) {
  const label = domNode("label", undefined, "placement-choice");
  const input = domNode("input");
  input.type = "radio";
  input.name = name;
  input.value = value;
  input.checked = !!checked;
  const text = domNode("span");
  text.append(titledNode("strong", title));
  if (detail) text.append(titledNode("small", detail));
  label.append(input, text);
  return label;
}

// A target takes an input one of two ways (specs/artifact-positioning 五.1, one entry): following the object as it changes, or
// a version fixed now in the 成果库. A version that is already in the 成果库 is fixed by nature.
function inputModeFieldset(readText: PlacementHost["translate"]) {
  const set = domNode("fieldset", undefined, "placement-linked-mode");
  set.append(
    domNode("legend", readText("workbench.placement.which-version-target-uses")),
    choiceRow(
      "mode",
      "live",
      readText("workbench.placement.follow-original"),
      readText("workbench.placement.target-sees-now"),
      true,
    ),
    choiceRow(
      "mode",
      "fixed",
      readText("workbench.placement.fix-version"),
      readText("workbench.placement.save-version-now-later-edits-original-don-t"),
      false,
    ),
  );
  return set;
}

// Both following an object and fixing its current version flow through the generic placement_relation attach contract.
async function takeAsInput(
  c: PlacementCtx,
  projectId: string,
  targetKind: string,
  targetId: string,
  object: PlacedObject,
  fixed: boolean,
) {
  const base = "/projects/" + encodeURIComponent(projectId),
    ask = <T>(path: string, body: unknown) =>
      molisWorkRequest<T>(base + path, { body, fallback: c.t("workbench.placement.input-was-not-recorded") });
  // A file of the project's folders is read first: followed, the target keeps what was read so it can tell later that the original changed; fixed, that exact snapshot is bound.
  const seen =
    object.kind === "workspace_file"
      ? (
          await ask<{ read_revision: string }>("/api/materials/read", {
            ref: { subject: { kind: object.kind, id: object.id }, pin: { mode: "current", read_revision: "size:0" } },
            mode: "head",
          })
        ).read_revision
      : "";
  if (!fixed && object.kind !== "artifact") {
    await c.api("attach", {
      object,
      project_id: projectId,
      target: { kind: targetKind, id: targetId },
      ...(seen ? { read_revision: seen } : {}),
    });
    return;
  }
  if (object.kind === "workspace_file") {
    const at = object.id.indexOf(":");
    if (!/^[0-9a-f]{64}$/.test(seen)) throw new Error(c.t("workbench.placement.long-pin"));
    const { ref } = await ask<{ ref: unknown }>("/api/materials/capture", {
      workspace_id: object.id.slice(0, at),
      path: object.id.slice(at + 1).split("/"),
      fingerprint: seen,
    });
    await c.api("attach", {
      object,
      project_id: projectId,
      target: { kind: targetKind, id: targetId },
      mode: "fixed",
      material_ref: ref,
    });
    return;
  }
  await c.api("attach", { object, project_id: projectId, target: { kind: targetKind, id: targetId }, mode: "fixed" });
}

// 「加输入…」 on an attach target: anything this project lists among its files, chosen here and taken one of the two ways.
export async function addTargetInput(env: PlacementCtx, targetId: string, targetKind: string) {
  const { t: readText, host, here, dirty: invalidate, card } = env;
  const read = <T = Awaited<ReturnType<Parameters<typeof readSideFileSources>[0]>>>(path: string) =>
    molisWorkRequest<T>(host.route(path), { fallback: readText("workbench.placement.couldn-t-read-project-s-items") });
  const rows: HTMLElement[] = [];
  let selected = false;
  try {
    const { sources, pages } = await readSideFileSources(read);
    for (const source of sources) {
      const held = pages.get(source.id)!;
      const group = domNode("section");
      const append = (entries: FileEntry[]) => {
        for (const entry of entries) {
          if (!entry.subject) continue;
          group.append(choiceRow("object", JSON.stringify(entry.subject), entry.title, source.title, !selected));
          selected = true;
        }
      };
      append(held.items);
      const more = () => {
        if (!held.next && held.error === null) return;
        const reason = domNode("p", "");
        if (held.error)
          molisWorkRequest.show(
            reason,
            held.error.cause,
            readText("workbench.placement.couldn-t-read-project-s-items"),
          );
        const button = domNode(
          "button",
          source.title +
            " · " +
            readText(held.error === null ? "workbench.side-panel-files.load-more" : "common.control.retry"),
          "mw-btn mw-btn--secondary",
        );
        button.type = "button";
        button.onclick = async () => {
          if (button.disabled) return;
          button.disabled = true;
          try {
            const { page } = await read<{ page: FileEntriesPage }>(
              "/api/side/files/entries?source=" +
                encodeURIComponent(source.id) +
                (held.next ? "&cursor=" + encodeURIComponent(held.next) : ""),
            );
            if (!group.isConnected) return;
            append(page.entries);
            held.next = page.next_cursor;
            held.error = null;
          } catch (error) {
            held.error = { cause: error };
          }
          reason.remove();
          button.remove();
          more();
        };
        if (held.error) group.append(reason);
        group.append(button);
      };
      more();
      if (group.childElementCount) rows.push(group);
    }
  } catch (error) {
    card(readText("workbench.placement.couldn-t-read-project-s-items"), error, [], "error");
    return;
  }
  if (!rows.length) {
    card(
      readText("workbench.placement.nothing-here-can-be-used-input-yet"),
      readText("workbench.placement.create-one-first-import-into-results"),
      [],
      "error",
    );
    return;
  }
  openPlacementDialog(
    env,
    readText("workbench.placement.add-input-target"),
    readText("workbench.placement.versions-results-already-fixed-anything-else-can-follow"),
    [...rows, inputModeFieldset(readText)],
    readText("workbench.placement.add"),
    async (data) => {
      const subject = JSON.parse(String(data.get("object") || "null"));
      if (!subject) throw new Error(readText("workbench.placement.choose-one-first"));
      await takeAsInput(
        env,
        here()!,
        targetKind,
        targetId,
        { ...subject, project_id: here()! },
        data.get("mode") === "fixed",
      );
      invalidate();
      card(
        readText("workbench.placement.added-to-inputs"),
        data.get("mode") === "fixed" || subject.kind === "artifact"
          ? readText("workbench.placement.uses-this-version")
          : readText("workbench.placement.follows-original"),
        [],
        "done",
      );
    },
  );
}

export async function useInProject(env: PlacementCtx, view?: PlacementDescription) {
  const { t: readText, here, api, spaces: loadSpaces, dirty: invalidate, draw: repaint, card } = env;
  let all;
  try {
    all = await loadSpaces();
  } catch (error) {
    card(readText("workbench.placement.couldn-t-do-that-right-now"), error, [], "error");
    return;
  }
  const used = new Set(
    view!.associations
      .filter(
        (link): link is typeof link & { target: Extract<typeof link.target, { kind: "project" }> } =>
          link.type === "used_in",
      )
      .map((link) => link.target.project_id),
  );
  const projects = all.filter((space) => space.kind === "project" && space.project_id !== view!.object.project_id);
  if (!projects.length) {
    card(
      readText("workbench.placement.no-project-yet"),
      readText("workbench.placement.once-have-project-can-use"),
      [],
      "error",
    );
    return;
  }
  const preferred = projects.find((space) => space.project_id === here()) || projects[0];
  const rows = projects.map((space) =>
    choiceRow(
      "project",
      space.project_id,
      readText("workbench.placement.project-name", { name: space.title }),
      used.has(space.project_id)
        ? readText("workbench.placement.already-used-project")
        : space.project_id === here()
          ? readText("workbench.placement.re-project")
          : "",
      space.project_id === preferred.project_id,
    ),
  );
  const note = domNode(
    "p",
    readText("workbench.placement.using-project-only-adds-link-project-home-lists-2"),
    "placement-dialog-note",
  );
  openPlacementDialog(
    env,
    readText("workbench.placement.use-title-project", { title: view!.title }),
    readText("workbench.placement.stays-place-project-only-gets-link", {
      place: view!.location ? view!.location.title : readText("workbench.placement.its-current-location"),
    }),
    [...rows, note],
    readText("workbench.placement.use-project-2"),
    async (data) => {
      const projectId = String(data.get("project") || "");
      await api("link", { object: view!.object, project_id: projectId }).catch((error) =>
        dropGoneSpace(env, "project", error),
      );
      invalidate();
      repaint();
      const space = projects.find((entry) => entry.project_id === projectId);
      if (projectId !== here()) requestTransfer({ to: { kind: "project-switcher" } });
      card(
        readText("workbench.placement.used-project-project", { project: space ? space.title : "" }),
        readText("workbench.placement.title-stays-place", {
          title: view!.title,
          place: view!.location ? view!.location.title : "",
        }) +
          " · " +
          readText("workbench.placement.open-linked-materials-project-home"),
        projectId === here()
          ? []
          : [
              {
                label: readText("workbench.placement.go-project-2"),
                primary: true,
                run: () => location.assign("/projects/" + encodeURIComponent(projectId) + "/"),
              },
            ],
        "done",
      );
    },
  );
}

export async function moveOrCopy(env: PlacementCtx, view: PlacementDescription, mode: "move" | "copy") {
  const {
    t: readText,
    spaces: loadSpaces,
    card,
  } = env;
  let all;
  try {
    all = await loadSpaces();
  } catch (error) {
    card(readText("workbench.placement.couldn-t-do-that-right-now"), error, [], "error");
    return;
  }
  const current = view.location ? view.location.project_id : view.object.project_id;
  const targets = all.filter((space) => space.project_id !== current);
  if (!targets.length) {
    card(
      readText("workbench.placement.no-other-location"),
      readText("workbench.placement.create-project-first-then-move-copy"),
      [],
      "error",
    );
    return;
  }
  const links = view.associations.length;
  const rows = targets.map((space, index) =>
    choiceRow(
      "to",
      space.project_id,
      space.kind === "personal"
        ? readText("workbench.placement.personal-space")
        : readText("workbench.placement.project-name", { name: space.title }),
      mode === "copy"
        ? readText("workbench.placement.new-copy-will-say-copied-place", {
            place: view.location ? view.location.title : "",
          })
        : space.kind === "personal"
          ? readText("workbench.placement.after-moves-personal-space-assistants-runtimes-workflows-origina")
          : readText("workbench.placement.after-moves-project-that-project-s-assistants-runtimes"),
      index === 0,
    ),
  );
  const body: HTMLElement[] = [...rows];
  if (mode === "move" && view.associations_partial) body.push(domNode("p", readText("workbench.placement.links-unread"), "placement-dialog-note"));
  if (mode === "move" && links)
    body.push(
      domNode(
        "p",
        readText("workbench.placement.has-count-count-they-all-stay-after-move", { count: links }),
        "placement-dialog-note",
      ),
    );
  openPlacementDialog(
    env,
    mode === "move"
      ? readText("workbench.placement.move-title", { title: view.title })
      : readText("workbench.placement.copy-title", { title: view.title }),
    mode === "move"
      ? readText("workbench.placement.moving-only-changes-where-s-stored-s-same")
      : readText("workbench.placement.creates-new-separate-item-changing-one-later-won"),
    body,
    mode === "move" ? readText("workbench.placement.move-2") : readText("common.control.copy"),
    (data) => carry(env, view, mode, String(data.get("to") || "")),
  );
}

/** Moves or copies the object to a place already chosen, and says where it is now. `note` is what the asking plugin says instead of the usual line. */
export async function carry(env: PlacementCtx, view: PlacementDescription, mode: "move" | "copy", to: string, note?: string) {
  const { t: readText, host, here, api, dirty: invalidate, draw: repaint, open: openObject, card } = env;
  if (mode === "move") {
    const flushing = { mode, object: view.object, settle: [] };
    window.dispatchEvent(new CustomEvent("molis:placement-flush", { detail: flushing }));
    await Promise.all(flushing.settle);
  }
  const result = await api<PlacementMoveResponse>(
    mode,
    mode === "move"
      ? { object: view.object, to_project_id: to }
      : { object: view.object, to_project_id: to, request_id: crypto.randomUUID() },
  ).catch((error) => dropGoneSpace(env, "to", error));
  invalidate();
  const where = result.location ? result.location.title : "";
  window.dispatchEvent(
    new CustomEvent("molis:placement-changed", { detail: { mode, from: view.object, to: result.object } }),
  );
  const went = placeOfObject(result.open ?? result.location ?? result.object, here());
  if (went) requestTransfer({ to: went });
  if (mode === "move" && view.open && host.closeItem && result.object.project_id !== here())
    host.closeItem(view.open.surface, view.open.id);
  card(
    note
      ? readText("workbench.placement.saved-place", { place: where })
      : mode === "move"
        ? readText("workbench.placement.moved-place", { place: where })
        : readText("workbench.placement.copied-place", { place: where }),
    namedVerb(readText, "", view.title).trim() +
      " · " +
      (note ||
        (mode === "move"
          ? readText("workbench.placement.s-no-longer-listed-old-location-all-links")
          : readText("workbench.placement.copied-place-2", { place: view.location ? view.location.title : "" }))),
    result.open
      ? [
          {
            label: readText("workbench.placement.open-new-location"),
            primary: true,
            run: () => openObject(result.open!, view.title),
          },
        ]
      : [],
    "done",
  );
  repaint();
}

/**
 * Keeps an object the person just made in the personal space. Its plugin may be off there (a new Home has almost none on), so the person
 * is asked to turn it on first; saying no leaves the object where it was made.
 */
export async function keepPersonally(env: PlacementCtx, view: PlacementDescription, note?: string) {
  const { t: readText } = env, plugin = view.plugin!;
  const keep = () => carry(env, view, "move", PERSONAL_SPACE_PROJECT_ID, note);
  if ((await spacePlugins(PERSONAL_SPACE_PROJECT_ID))?.plugins.includes(plugin.plugin_id) !== false) return keep();
  let state: "asking" | "keeping" | "kept" = "asking";
  const notKept = readText("workbench.placement.not-kept-personally", { title: view.title });
  const dialog = openPlacementDialog(
    env,
    readText("workbench.placement.keep-personally-title", { name: plugin.title }),
    readText("workbench.placement.keep-personally-lead", { name: plugin.title, title: view.title }),
    [],
    readText("workbench.placement.keep-personally-ok"),
    async () => {
      state = "keeping";
      try {
        await enablePlugin(PERSONAL_SPACE_PROJECT_ID, plugin.plugin_id);
        await keep();
        state = "kept";
      } catch (error) {
        state = "asking";
        throw error;
      }
    },
    notKept,
  );
  dialog.addEventListener("close", () => {
    if (state === "asking") env.card(notKept, readText("workbench.placement.not-kept-personally-note", { place: view.location ? view.location.title : "" }), [], "done");
  });
}

/** What the source becomes, chosen among what takes it here; `except` leaves out what the asking page has its own button for. Cancel stops it. */
export async function chooseConversion(
  env: PlacementCtx,
  except: readonly string[],
  convert: (to: PlacementConvertTarget, signal: AbortSignal) => Promise<void>,
) {
  const { t: readText, api, card } = env;
  const { targets } = await api<{ targets: PlacementConvertTargetView[] }>("convert-targets", {});
  const offered = targets.filter((target) => !except.includes(target.id));
  if (!offered.length) {
    card(readText("workbench.placement.nothing-takes-it"), "", [], "error");
    return;
  }
  openPlacementDialog(
    env,
    readText("workbench.placement.choose-conversion"),
    readText("workbench.placement.original-stays-new-item-records-where-came"),
    offered.map((target, i) => choiceRow("target", target.kind + ":" + target.id, target.title, "", i === 0)),
    readText("workbench.placement.convert"),
    async (data, signal) => {
      const chosen = offered.find((target) => target.kind + ":" + target.id === data.get("target"));
      if (chosen) await convert(chosen.kind === "attach" ? { attach_kind: chosen.id } : { station: chosen.id }, signal);
    },
    readText("workbench.placement.couldn-t-convert"),
  );
}

// The target opens where its owner shows what is attached to it (the list part's open_view), in its own project.
async function openBoundTarget(env: PlacementCtx, target: Target) {
  try {
    const next = await env.desc({ kind: target.kind, id: target.id, project_id: target.project_id }, false),
      open = next?.open;
    if (!open) return;
    if (target.project_id === env.here()) {
      env.host.openItem(open.surface, open.id, target.title);
      if (target.open_view) env.host.openItemView?.(open.surface, target.open_view);
      return;
    }
    const u = new URL("/projects/" + encodeURIComponent(target.project_id) + "/", location.origin),
      q = u.searchParams;
    q.set("openPlugin", open.surface);
    q.set("openItem", open.id);
    q.set("openTitle", target.title);
    if (target.open_view) q.set("openView", target.open_view);
    location.assign(u.pathname + u.search);
  } catch {
    /* no-op */
  }
}

/* ---- 「挂到…」: bind an object to a target its owner declares (placement_relation, M3), or create straight onto one ---- */
export async function bindToTarget(env: PlacementCtx, view?: PlacementDescription) {
  const { t: readText, here, api, dirty: invalidate, draw: repaint, card } = env;
  const home = view!.object.project_id || here();
  const places = [
    home,
    ...view!.associations
      .filter(
        (link): link is typeof link & { target: Extract<typeof link.target, { kind: "project" }> } =>
          link.type === "used_in",
      )
      .map((link) => link.target.project_id),
    here(),
  ].filter((id, index, all) => id && all.indexOf(id) === index);
  let spaces: PlacementSpaceView[] = [];
  try {
    spaces = (await api<{ spaces: PlacementSpaceView[] }>("spaces")).spaces || [];
  } catch {
    spaces = [];
  }
  const nameOf = (projectId: string) => {
    const space = spaces.find((entry) => entry.project_id === projectId);
    return !space
      ? ""
      : space.kind === "personal"
        ? readText("workbench.placement.personal-space")
        : readText("workbench.placement.project-name", { name: space.title });
  };
  const found: Target[] = [],
    continuations: { project_id: string; target_kind: string; cursor: string }[] = [],
    lifetime = new AbortController();
  const add = (projectId: string, kinds: PlacementAttachKindView[]) => {
    const added = [];
    for (const kind of kinds) {
      if (kind.next_cursor != null)
        continuations.push({ project_id: projectId, target_kind: kind.kind, cursor: kind.next_cursor });
      for (const target of kind.targets)
        added.push({ ...target, kind: kind.kind, noun: kind.noun, open_view: kind.open_view, project_id: projectId });
    }
    for (const target of added) found.push(target);
    return added;
  };
  for (const projectId of places) {
    try {
      add(
        projectId!,
        (
          await api<{ kinds: PlacementAttachKindView[] }>(
            "attach-targets",
            { project_id: projectId, object: view!.object },
            null,
            lifetime.signal,
          )
        ).kinds,
      );
    } catch (error) {
      if (projectId === home) {
        card(readText("workbench.placement.couldn-t-read-targets"), error, [], "error");
        return;
      }
    }
  }
  if (!found.length && !continuations.length) {
    card(
      readText("workbench.placement.nothing-to-attach-yet"),
      readText("workbench.placement.create-target-first-then-link"),
      [],
      "error",
    );
    return;
  }
  const key = (target: Target) => [target.project_id, target.kind, target.id].join("|");
  const bound = new Set(
    view!.associations
      .filter(
        (link): link is typeof link & { target: Extract<typeof link.target, { kind: "attached" }> } =>
          link.type === "attached",
      )
      .map((link) => [link.target.project_id, link.target.object.kind, link.target.object.id].join("|")),
  );
  const several = places.length > 1,
    kinds = new Set([...found.map((t) => t.kind), ...continuations.map((p) => p.target_kind)]).size > 1;
  const row = (target: Target) =>
    choiceRow(
      "target",
      key(target),
      kinds ? target.noun + " · " + target.title : target.title,
      [
        several ? nameOf(target.project_id) : "",
        bound.has(key(target)) ? readText("workbench.placement.already-linked") : "",
      ]
        .filter(Boolean)
        .join(" · "),
      target === found[0],
    );
  const more = ghostButton(readText("workbench.placement.load-more"));
  more.hidden = !continuations.length;
  more.onclick = async () => {
    more.disabled = true;
    const page = continuations.shift()!;
    try {
      const result = await api<{ kinds: PlacementAttachKindView[] }>(
        "attach-targets",
        { ...page, object: view!.object },
        null,
        lifetime.signal,
      );
      for (const target of add(page.project_id, result.kinds)) more.before(row(target));
    } catch (error) {
      continuations.unshift(page);
      if (!lifetime.signal.aborted) card(readText("workbench.placement.couldn-t-read-targets"), error, [], "error");
    } finally {
      more.disabled = false;
      more.hidden = !continuations.length;
    }
  };
  const where =
    home === PERSONAL_SPACE_PROJECT_ID
      ? readText("workbench.placement.personal-space")
      : readText("workbench.placement.project");
  const chooser = openPlacementDialog(
    env,
    readText("workbench.placement.link-title-to", { title: view!.title }),
    readText("workbench.placement.listed-as-input-stays-place", {
      place: view!.location ? view!.location.title : where,
    }),
    [...found.map(row), more, inputModeFieldset(readText)],
    readText("workbench.placement.link"),
    async (data) => {
      const target = found.find((entry) => key(entry) === String(data.get("target") || ""));
      if (!target) throw new Error(readText("workbench.placement.choose-one-first"));
      await takeAsInput(env, target.project_id, target.kind, target.id, view!.object, data.get("mode") === "fixed");
      invalidate();
      repaint();
      card(
        readText("workbench.placement.linked-to-target", { noun: target.noun, target: target.title }),
        readText("workbench.placement.open-from-inputs"),
        [
          {
            label: readText("workbench.placement.open-target", { noun: target.noun }),
            primary: true,
            run: () => void openBoundTarget(env, target),
          },
        ],
        "done",
      );
    },
  );
  chooser.addEventListener("close", () => lifetime.abort(), { once: true });
}
