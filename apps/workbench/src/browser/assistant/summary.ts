import { ARTIFACT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { AssistantWorkObject, AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import type { createSideKit } from "./side-kit.js";
import { el } from "./stage.js";
import type { ReadText, Host, Session, View, Api } from "./types.js";

interface Options {
  pickable: (node: HTMLElement, object: AssistantWorkObject, title: string) => HTMLElement;
  api: Api;
  adoptView: (id: string, view: View) => boolean;
  confirmMemoryRemoval: (title: string, body: string, confirmLabel: string) => Promise<boolean>;
  host: Host;
  reload: () => Promise<void>;
  session: Session;
  setPanel: (open: boolean) => void;
  kit: ReturnType<typeof createSideKit>;
  blocks: Record<string, HTMLElement>;
  readText: ReadText;
}

export function createSummary({
  pickable, api, adoptView, confirmMemoryRemoval, host, reload, session, setPanel, kit, blocks, readText,
}: Options) {
  /* 产出: what it made, a fixed version kept in the 成果库 (固定成果) apart from objects their owners keep changing (工作文件); each card opens it or takes it back. */
  const renderResults = (work: AssistantWork | null) => {
    const node = blocks.results;
    if (!node) return;
    const results = work && session.view!.objects ? session.view!.objects.filter((o) => o.relation === "result") : [];
    const undoable = work && session.view!.undoable ? session.view!.undoable : [];
    const jobs = work && session.view!.jobs ? session.view!.jobs : [];
    const unsettled = work && session.view!.unsettled ? session.view!.unsettled : [];
    const kept = work && session.view!.memory_changes ? session.view!.memory_changes : [];
    const signature = JSON.stringify([work && work!.work_id, results.map((o) => [o.subject.id, o.state, o.title, o.current_revision]), undoable.map((u) => [u.undo_id, u.state, u.detail]),
      jobs.map((j) => [j.node_id, j.state]), unsettled.map((u) => [u.change_id, u.state, u.detail]), kept.map((m) => [m.change_id, m.state, m.undoable, m.text])]);
    if (node.dataset.signature === signature) return;
    node.dataset.signature = signature;
    // A memory kept, replaced or undone in this work changes what the memory settings show: tell them to read again.
    const memorySignature = JSON.stringify([work && work!.work_id, kept.map((m) => [m.change_id, m.state])]);
    if (node.dataset.memorySignature && node.dataset.memorySignature !== memorySignature && JSON.parse(node.dataset.memorySignature)[0] === (work && work!.work_id))
      document.dispatchEvent(new CustomEvent("molis-work:memory-changed", { detail: { work_id: work!.work_id } }));
    node.dataset.memorySignature = memorySignature;
    kit.keepFocus(node.parentElement!, () => {
      const UNDO = { available: "workbench.assistant-island.can-be-undone", undone: "workbench.assistant-island.undone", failed: "workbench.assistant-island.could-not-undo" };
      const made = results.map((o) => pickable(kit.objectCard(o, "done"), o, kit.objectTitle(o))), fixed = made.filter((_, i) => results[i].subject.kind === ARTIFACT_SUBJECT_KIND);
      const changes = undoable.slice().reverse().map((change) => kit.card({ icon: change.state === "undone" ? "undo" : "edit", tone: change.state === "failed" ? "blocked" : "",
        title: change.title, sub: change.detail ? readText("workbench.assistant-island.change-named", { label: readText(UNDO[change.state] ? UNDO[change.state] : "common.text.unavailable"), detail: change.detail }) : readText(UNDO[change.state] ? UNDO[change.state] : "common.text.unavailable"), subTone: change.state === "failed" ? "blocked" : "", done: change.state === "undone",
        actions: change.state !== "undone" ? [kit.sideAct(readText("workbench.assistant-island.undo"), change.title, async () => {
          const next = await api("/works/" + encodeURIComponent(work!.work_id) + "/undo/" + encodeURIComponent(change.undo_id), "POST", {});
          // Taken back: the owner's page rereads, as it did when the change was made.
          const taken = (next.undoable || []).find((one) => one.undo_id === change.undo_id);
          if (taken && taken.state === "undone" && taken.capability_id) window.dispatchEvent(new CustomEvent("molis:assistant-effect", { detail: { work_id: work!.work_id, capability_id: taken.capability_id } }));
          adoptView(work!.work_id, next);
        }, false, "secondary", "undo")] : [] }));
      const JOB = { running: "workbench.assistant-island.progress", completed: "workbench.assistant-island.done", failed: "workbench.assistant-island.not-finished", unknown: "workbench.assistant-island.no-longer-followed-check-where-runs" };
      const background = jobs.map((job) => kit.card({ icon: kit.spinner(job.state === "running" ? "running" : job.state === "completed" ? "round-ended" : job.state === "failed" ? "failed" : "verify"),
        tone: job.state === "completed" ? "done" : job.state === "failed" ? "blocked" : "", title: job.title, sub: readText(JOB[job.state] ? JOB[job.state] : "common.text.unavailable"),
        actions: job.state === "running" ? [kit.sideAct(readText("workbench.assistant-job.stop-following"), job.title, async () => {
          const next = await api("/works/" + encodeURIComponent(work!.work_id) + "/control", "POST", { kind: "stop-following", node_id: job.node_id });
          adoptView(work!.work_id, next);
        })] : [] }));
      /* A change still with its owner when the round stopped: what it finally did, never re-sent. */
      const SETTLED = { pending: "workbench.assistant-island.waiting-its-result-will-not-be-sent-again", completed: "workbench.assistant-island.finished-after-stop", failed: "workbench.assistant-island.failed-after-stop", "not-run": "workbench.assistant-island.had-not-started-nothing-done" };
      const stopped = unsettled.map((change) => kit.card({ icon: kit.spinner(({pending:"waiting",completed:"done",failed:"failed","not-run":"stopped"})[change.state] || "verify"), title: change.title, sub: change.detail ? readText("workbench.assistant-island.change-named", { label: readText(SETTLED[change.state] ? SETTLED[change.state] : "common.text.unavailable"), detail: change.detail }) : readText(SETTLED[change.state] ? SETTLED[change.state] : "common.text.unavailable") }));
      /* Memory the work kept (asked for, or kept on its own): the memory service owns it; this is where it can be taken back. */
      // The memory service names more kinds than these; one this panel does not know reads as plainly kept.
      const KEPT: Record<string, string> = { kept: "", auto_kept: "workbench.assistant-island.kept-its-own", replaced: "workbench.assistant-island.replaced-older-one", auto_replaced: "workbench.assistant-island.replaced-older-one-its-own", merged: "workbench.assistant-island.merged-older-one", edited: "workbench.assistant-island.edited",
        auto_disabled: "workbench.assistant-island.switched-off-its-own", disabled: "workbench.assistant-island.switched-off-assistant-asked" };
      // What undoing did depends on the kind: a memory kept on its own is deleted (its words go with it), a replacement
      // goes back to the earlier version, a memory switched off is on again. The last two keep the words they undid.
      const UNDONE: Record<string, string> = { auto_replaced: "workbench.assistant-island.undone-back-earlier-one", replaced: "workbench.assistant-island.undone-back-earlier-one", auto_disabled: "workbench.assistant-island.undone-switched-again", disabled: "workbench.assistant-island.undone-switched-again" };
      const remembered = kept.map((change) => {
        const undone = change.state === "undone";
        const actions = [];
        if (change.undoable && !undone) actions.push(kit.sideAct(readText("workbench.assistant-island.undo"), change.text, async () => {
          if ((change.kind === "auto_kept" || change.kind === "kept") && !await confirmMemoryRemoval(readText("workbench.settings-memory.delete-memory"),
            globalThis.t.text("workbench.settings-memory.nothing-will-use-text-anywhere-once-deleted-its", { text: change.text }), readText("workbench.settings-memory.delete"))) return;
          await molisWorkRequest(host.route("/api/memory/changes/"+encodeURIComponent(change.change_id)+"/undo"),{method:"POST",fallback:readText("workbench.assistant-island.could-not-undo")});
          await reload();
        }, false, "secondary", "undo"));
        if (!undone) actions.push(kit.sideAct(readText("workbench.assistant-island.see-settings"), change.text, async () => {
          // Project memory opens the project's settings cover by path; global memory opens the global memory section.
          const scoped = change.scope === "project" ? change.project_id || (session.project && session.project.id) : "";
          const href = scoped ? "/projects/" + encodeURIComponent(scoped) + "/settings/memory" : "/settings/memory";
          const handled = scoped
            ? !document.dispatchEvent(new CustomEvent("molis-work:open-settings-path", { detail: { href: new URL(href, location.origin).href }, cancelable: true }))
            : !document.dispatchEvent(new CustomEvent("molis-work:open-settings-section", { detail: { section: "memory" }, cancelable: true }));
          if (handled) setPanel(false);
          else location.assign(href);
        }, true));
        const scope = kit.proc.memoryScope(change.scope);
        if (undone && (!UNDONE[change.kind] || !change.text)) return kit.card({ icon: "sparkles", title: readText("workbench.assistant-island.undone-deleted-memory"), done: true, sub: scope, actions });
        return kit.card({ icon: "sparkles", tone: undone ? "" : "suggest", title: change.text, done: undone,
          sub: [scope, undone ? readText(UNDONE[change.kind]) : KEPT[change.kind] ? readText(KEPT[change.kind]) : ""].filter(Boolean).join(" · "), actions });
      });
      // Three groups of one kind (VUX-08): what it made, what it changed and how each stands, what still runs elsewhere; a failure shows folded.
      const list = (block: string, ...parts: [string, HTMLElement[]][]) => { const box = el("div", "assistant-group-list"); parts.forEach(([label, cards]) => cards.length && box.append(kit.group(label, kit.stack(cards, work!.work_id + ":" + block + ":" + label)))); return box.children.length ? box : null; };
      const failed = [...undoable, ...unsettled].filter((one) => one.state === "failed").length, canUndo = undoable.filter((one) => one.state === "available").length, running = jobs.filter((job) => job.state === "running").length, missed = jobs.filter((job) => job.state === "failed").length;
      kit.paintBlock(node, readText("workbench.assistant-island.output"), "package", list("results", [readText("workbench.assistant-island.saved-versions"), fixed], [readText("workbench.assistant-island.working-files"), made.filter((card) => !fixed.includes(card))]), String(made.length));
      kit.paintBlock(blocks.changes, readText("workbench.assistant-island.changes"), "edit", list("changes", ["", changes], [readText("workbench.assistant-island.still-running-when-stopped"), stopped], [readText("workbench.assistant-island.kept-memory"), remembered]), failed ? failed + " " + readText("workbench.assistant-island.failed") : canUndo ? canUndo + " " + readText("workbench.assistant-island.can-be-undone-2") : String(changes.length + stopped.length + remembered.length), failed > 0);
      kit.paintBlock(blocks.background, readText("workbench.side-panel-tab.background-tasks"), "clock", list("background", ["", background]), missed ? missed + " " + readText("workbench.assistant-island.did-not-finish") : running ? running + " " + readText("workbench.assistant-island.running") : String(jobs.length), missed > 0);
    });
  };

  return { renderResults };
}
