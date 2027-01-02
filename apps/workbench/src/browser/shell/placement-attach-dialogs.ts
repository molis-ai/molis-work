import type { FileEntry, FileEntriesPage } from "@molis-ai/molis-work-contracts/platform/actions";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type {
  PlacedObject,
  PlacementAttachKindView,
  PlacementDescription,
  PlacementSpaceView,
} from "@molis-ai/molis-work-contracts/services/placement";
import { readSideFileSources } from "../side-tools/files/sources.js";
import {
  choiceRow,
  domNode,
  ghostButton,
  inputModeFieldset,
  openPlacementDialog,
  titledNode,
  type PlacementCtx,
} from "./placement-dialog-dom.js";

type Target = PlacementAttachKindView["targets"][number] & {
  project_id: string;
  kind: string;
  noun: string;
  open_view?: string;
};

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

type AttachContinuation = { project_id: string; target_kind: string; cursor: string };

async function loadInitialAttachTargets(
  env: PlacementCtx,
  view: PlacementDescription,
  home: string | null,
  places: (string | null)[],
  signal: AbortSignal,
) {
  const { t: readText, api, card } = env;
  const found: Target[] = [];
  const continuations: AttachContinuation[] = [];
  const add = (projectId: string, kinds: PlacementAttachKindView[]) => {
    const added: Target[] = [];
    for (const kind of kinds) {
      if (kind.next_cursor != null)
        continuations.push({ project_id: projectId, target_kind: kind.kind, cursor: kind.next_cursor });
      for (const target of kind.targets)
        added.push({ ...target, kind: kind.kind, noun: kind.noun, open_view: kind.open_view, project_id: projectId });
    }
    for (const target of added) found.push(target);
    return added;
  };
  const load = async (projectId: string) => {
    const { kinds } = await api<{ kinds: PlacementAttachKindView[] }>(
      "attach-targets",
      { project_id: projectId, object: view.object },
      null,
      signal,
    );
    return signal.aborted ? [] : add(projectId, kinds);
  };
  const failed = new Map<string, unknown>();
  for (const projectId of places) {
    if (!projectId) continue;
    try {
      await load(projectId);
    } catch (error) {
      failed.set(projectId, error);
      if (projectId === home) break;
    }
  }
  if (!found.length && !continuations.length && failed.size) {
    card(
      readText("workbench.placement.couldn-t-read-targets"),
      failed.values().next().value,
      [{ label: readText("common.control.retry"), run: () => void bindToTarget(env, view) }],
      "error",
    );
    return null;
  }
  return { found, continuations, add, load, failed };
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
  const lifetime = new AbortController();
  const readNames = async () => (await api<{ spaces: PlacementSpaceView[] }>("spaces", undefined, null, lifetime.signal)).spaces;
  let spaces: PlacementSpaceView[] | undefined;
  try {
    spaces = await readNames();
  } catch {
    // A project list can fail even though its targets are readable. Offer a retry alongside them.
  }
  const nameOf = (projectId: string) => {
    const space = spaces?.find((entry) => entry.project_id === projectId);
    return !space
      ? ""
      : space.kind === "personal"
        ? readText("workbench.placement.personal-space")
        : readText("workbench.placement.project-name", { name: space.title });
  };
  const initial = await loadInitialAttachTargets(env, view!, home, places, lifetime.signal);
  if (!initial) return;
  const { found, continuations, add, load, failed } = initial;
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
  const several = places.length > 1,
    kinds = failed.size > 0 || new Set([...found.map((t) => t.kind), ...continuations.map((p) => p.target_kind)]).size > 1;
  const title = (target: Target) => kinds ? target.noun + " · " + target.title : target.title;
  const detail = (target: Target) => [
    several ? nameOf(target.project_id) : "",
    target.current ? readText("workbench.placement.already-linked") : "",
  ].filter(Boolean).join(" · ");
  const showNames: (() => void)[] = [];
  let defaultChoice: HTMLInputElement | undefined;
  const row = (target: Target) => {
    const first = found[0]!;
    const label = choiceRow("target", key(target), title(target), detail(target), target === first);
    if (target === first) {
      const input = label.querySelector("input")!;
      defaultChoice = input;
      const chose = () => { defaultChoice = undefined; };
      input.addEventListener("click", chose);
      input.addEventListener("change", chose);
    } else if (defaultChoice?.checked && title(target) === title(first) && detail(target) === detail(first)) {
      // The same label may arrive on a later page. Clear only an untouched default.
      defaultChoice.checked = false;
    }
    if (several && !spaces) showNames.push(() => {
      const text = label.querySelector("span")!;
      text.querySelector("small")?.remove();
      const line = detail(target);
      if (line) text.append(titledNode("small", line));
    });
    return label;
  };
  const more = ghostButton(readText("workbench.placement.load-more"));
  more.hidden = !continuations.length;
  more.onclick = async () => {
    if (more.disabled || !continuations.length) return;
    more.disabled = true;
    const page = continuations.shift()!;
    try {
      const result = await api<{ kinds: PlacementAttachKindView[] }>(
        "attach-targets",
        { ...page, object: view!.object },
        null,
        lifetime.signal,
      );
      if (!lifetime.signal.aborted) for (const target of add(page.project_id, result.kinds)) more.before(row(target));
    } catch (error) {
      continuations.unshift(page);
      if (!lifetime.signal.aborted) card(readText("workbench.placement.couldn-t-read-targets"), error, [], "error");
    } finally {
      more.disabled = false;
      more.hidden = !continuations.length;
    }
  };
  const body: HTMLElement[] = [...found.map(row), more, inputModeFieldset(readText)];
  const offerRetry = (message: string, reload: () => Promise<void>) => {
    const note = domNode("div", undefined, "placement-dialog-note");
    const retry = ghostButton(readText("common.control.retry"));
    note.setAttribute("role", "status");
    retry.setAttribute("aria-label", retry.textContent + " · " + message);
    note.append(domNode("span", message), retry);
    body.unshift(note);
    retry.onclick = async () => {
      if (retry.disabled) return;
      retry.disabled = true;
      try {
        await reload();
        if (!lifetime.signal.aborted) note.remove();
      } catch (error) {
        if (!lifetime.signal.aborted) card(message, error, [], "error");
      } finally {
        retry.disabled = false;
      }
    };
  };
  if (several && !spaces) {
    offerRetry(readText("workbench.placement.location-unavailable"), async () => {
      spaces = await readNames();
      if (!lifetime.signal.aborted) for (const show of showNames) show();
    });
  }
  if (failed.size) {
    offerRetry(readText("workbench.placement.targets-unread"), async () => {
      for (const project of failed.keys()) {
        try {
          const added = await load(project);
          if (lifetime.signal.aborted) return;
          for (const target of added) more.before(row(target));
          failed.delete(project);
        } catch (error) {
          if (lifetime.signal.aborted) return;
          failed.set(project, error);
        }
      }
      more.hidden = !continuations.length;
      if (failed.size) throw failed.values().next().value;
    });
  }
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
    body,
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
