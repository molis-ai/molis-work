import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type {
  PlacementConvertTarget,
  PlacementConvertTargetView,
  PlacementDescription,
  PlacementMoveResponse,
} from "@molis-ai/molis-work-contracts/services/placement";
import { enablePlugin, spacePlugins } from "../browser-utils.js";
import { placeOfObject, requestTransfer } from "./spatial-transfer.js";
import {
  choiceRow,
  domNode,
  dropGoneSpace,
  ghostButton,
  namedVerb,
  openPlacementDialog,
  titledNode,
  type PlacementCtx,
  type PlacementFollowUp,
} from "./placement-dialog-dom.js";
import { addTargetInput, bindToTarget } from "./placement-attach-dialogs.js";

export {
  addTargetInput,
  bindToTarget,
  domNode,
  ghostButton,
  namedVerb,
  openPlacementDialog,
  titledNode,
  type PlacementCtx,
  type PlacementFollowUp,
};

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
  const dialog = openPlacementDialog(
    env,
    readText("workbench.placement.use-title-project", { title: view!.title }),
    readText("workbench.placement.stays-place-project-only-gets-link", {
      place: view!.location ? view!.location.title : readText("workbench.placement.its-current-location"),
    }),
    [...rows, note],
    readText("workbench.placement.use-project-2"),
    async (data) => {
      const projectId = String(data.get("project") || "");
      if (!projectId) throw new Error(readText("workbench.placement.choose-one-first"));
      await api("link", { object: view!.object, project_id: projectId }).catch((error) =>
        dropGoneSpace(env, dialog, "project", error),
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
  const dialog = openPlacementDialog(
    env,
    mode === "move"
      ? readText("workbench.placement.move-title", { title: view.title })
      : readText("workbench.placement.copy-title", { title: view.title }),
    mode === "move"
      ? readText("workbench.placement.moving-only-changes-where-s-stored-s-same")
      : readText("workbench.placement.creates-new-separate-item-changing-one-later-won"),
    body,
    mode === "move" ? readText("workbench.placement.move-2") : readText("common.control.copy"),
    (data) => {
      const to = String(data.get("to") || "");
      if (!to) throw new Error(readText("workbench.placement.choose-one-first"));
      return carry(env, view, mode, to, undefined, dialog);
    },
  );
}

/** Moves or copies the object to a place already chosen, and says where it is now. `note` is what the asking plugin says instead of the usual line. */
export async function carry(env: PlacementCtx, view: PlacementDescription, mode: "move" | "copy", to: string, note?: string, dialog?: HTMLDialogElement) {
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
  ).catch((error) => dropGoneSpace(env, dialog, "to", error));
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
      if (chosen) await convert(chosen.to, signal);
    },
    readText("workbench.placement.couldn-t-convert"),
  );
}
