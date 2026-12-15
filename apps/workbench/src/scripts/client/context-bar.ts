/**
 * What draws the ranked actions: the context toolbar (the design system's page program) in this document, or, when what is in
 * hand sits in a side view, the same toolbar in the view's own document, driven by a message. It reads the plan the bus hands it and
 * never decides what is in hand. A fragment of the factory script in context-actions.ts: the pieces share its closure (host, readText, bus,
 * choose, makeToolbar, ...) and are joined there.
 *
 * The bus meets only `bar`: `render` / `idle` / `pending` / `error` / `judgeFailed`, and the state it reads (`plan`, `shown`,
 * `published`, `pinned()`, `interacting()`, `clearWhenLeft`). The toolbar is shown once a selection has been steady for 350ms (the bus
 * asks at once, but nothing flickers while the person is still dragging), and a context that is only the person writing (`editing`) is
 * not shown by itself: ⌘. summons it.
 */
export const CONTEXT_BAR_SCRIPT = String.raw`  const toolbar = makeToolbar({
    translate: readText, inset: { top: 54, bottom: 100 }, width: () => (host.width ? host.width() : innerWidth),
    choose: (key) => choose(key), assistant: () => bringToAssistant(),
    dismiss: () => bar.dismissAll(), hold: () => { bar.leave(); landing.hint(toolbar.pointed(), bar.plan); }, settled: () => bar.leave(),
  });
  const basisOf = (out, rulesOnly) => {
    const judgment = out.judgment, fallback = out.receipt.fallback;
    return { state: rulesOnly ? "running" : fallback === "unconfigured" ? "unavailable" : fallback === "timeout" ? "interrupted" : fallback === "failed" ? "failed" : "ready",
      text: rulesOnly ? globalThis.t.text("workbench.context-bar.rules-judging") : fallback === "timeout" ? globalThis.t.text("workbench.context-bar.judgment-timed-out-rules") : fallback === "failed" ? globalThis.t.text("workbench.context-bar.judgment-failed-rules")
        : judgment && judgment.basis === "jev" ? "Jev" : globalThis.t.text("workbench.context-bar.rule"),
      title: judgment ? (judgment.model || "Jev") + " · " + Math.round(judgment.latency_ms) + "ms"
        : fallback === "unconfigured" ? globalThis.t.text("workbench.context-bar.no-judgment-model-ordered-shape-selection-only") : globalThis.t.text("workbench.context-bar.rule-order-shape-selection-not-its-meaning") };
  };
  // The plan as plain data for the toolbar: no function in it, so it crosses to a side view as it is.
  const groupTitles = {
    understand: "workbench.context-bar.group-understand",
    question: "workbench.context-bar.group-question",
    expand: "workbench.context-bar.group-expand",
    organize: "workbench.context-bar.group-organize",
    relate: "workbench.context-bar.group-relate",
    rewrite: "workbench.context-bar.group-rewrite",
    combine: "workbench.context-bar.group-combine",
    capture: "workbench.context-bar.group-capture",
    advance: "workbench.context-bar.group-advance",
    whole: "workbench.context-bar.group-whole",
  };
  const viewOf = (out, rulesOnly, mine) => {
    const plan = out.plan, byKey = new Map(plan.candidates.map((item) => [item.key, item]));
    // Another plugin's action says whose it is.
    const other = (item) => (item.source.provider_id !== mine ? item.provider_title : "");
    const entry = (item) => ({ key: item.key, label: item.title, disabled: !item.available, note: item.available ? other(item) : item.reason || globalThis.t.text("workbench.context-bar.unavailable") });
    return { context_id: plan.context_id, assistant: true, basis: basisOf(out, rulesOnly),
      actions: plan.primary.map((key) => { const item = byKey.get(key); return { key, label: item.title, hint: item.hint, emphasis: plan.emphasis === key, badge: other(item) }; }),
      more: [...plan.more.map((group) => ({ title: Object.hasOwn(groupTitles, group.intent) ? globalThis.t.text(groupTitles[group.intent]) : (group.title || group.intent || ""), items: group.keys.map((key) => entry(byKey.get(key))) })),
        { title: globalThis.t.text("workbench.context-bar.all-actions-independent-suggestions"), items: plan.candidates.map(entry) }] };
  };
  const bar = {
    shown: null,
    plan: null,
    // The last plan; it outlives the toolbar being put away, for the starters and for choosing after Esc.
    published: null,
    clearWhenLeft: false,
    announced: "",
    view: null,
    frame: null,
    summoned: "",
    timer: 0,
    paneHold: { interacting: false, pinned: [] },
    pinned() { return this.frame ? this.paneHold.pinned : toolbar.pinned(); },
    interacting() { return this.frame ? this.paneHold.interacting : Boolean(toolbar.busy()); },
    // The pointer or focus left the toolbar: what was meant to clear when they did, clears.
    leave() { if (this.clearWhenLeft && !this.interacting()) bus.set(null, null); },
    // Esc: these actions are not wanted for this passage, nor is a plan still on its way for it (a judgment coming back later
    // would bring the toolbar up again).
    dismissAll() { (this.plan ? this.plan.primary : []).forEach((key) => { bus.dismiss(key); bus.signal(key, "ignored"); }); bus.hush(); this.idle(); },
    // The side view draws its own toolbar from what it is sent.
    tell(frame, message) { frame.contentWindow.postMessage({ type: "workbench-context-view", ...message }, location.origin); },
    idle() {
      clearTimeout(this.timer);
      const frame = this.frame;
      this.plan = this.shown = this.view = this.frame = null; this.summoned = ""; this.paneHold = { interacting: false, pinned: [] };
      toolbar.hide();
      if (frame && frame.contentWindow) this.tell(frame, { op: "idle" });
    },
    // A new context: what was shown belongs to the one before.
    pending(focus) { if (this.shown && this.shown.context_id !== focus.context_id) this.idle(); },
    error(error) { host.showToast(error.message || globalThis.t.text("workbench.context-bar.can-t-do-that-right-now-try-again"), true); },
    // The owner moved what it reported (a scroll): the toolbar follows without asking anything again.
    reanchor() { if (!this.frame) toolbar.place(); },
    // The judgment did not come: the basis note says so (the rules' actions stay).
    judgeFailed() { if (this.view) { this.view.basis = { state: "failed", text: globalThis.t.text("workbench.context-bar.judgment-failed-rules"), title: "" }; this.push(); } },
    // The work records keep each set of actions shown, in order, once per passage and order (ui.candidates); taking one or putting them
    // away goes to the Host as a signal, so it is the exit's record of that call.
    record() {
      const shown = this.shown, records = host.records, key = shown ? shown.context_id + "\n" + shown.primary.join("\n") : "";
      if (!records || !shown || key === this.recorded) return;
      this.recorded = key;
      records.record({ fact: "ui.candidates", stage: "presented", work: { work_ref: "ui:context:" + shown.context_id.slice(0, 200) },
        subjects: shown.primary.slice(0, 16).map((item) => records.subject("context_action", item)), detail: { list: "context", count: shown.primary.length } });
    },
    push(summon) {
      if (!this.view) return;
      const frame = bus.source && bus.source.frame;
      if (frame) { this.frame = frame; this.tell(frame, { op: "render", view: this.view, summon }); this.record(); return; }
      this.frame = null;
      const rect = rectOf(() => bus.focus || {});
      // Under the Assistant's panel or the side panel (a phone's panels cover the page), the passage cannot be seen: its toolbar
      // waits until the cover goes, rather than floating over what the person reads now.
      const at = rect(), hit = at && document.elementFromPoint((at.left + at.right) / 2, (at.top + at.bottom) / 2);
      const cover = hit && hit.closest(COVERS);
      this.covered = Boolean(cover && !(bus.source && bus.source.element && cover.contains(bus.source.element)));
      if (this.covered) { toolbar.hide(); return; }
      toolbar.show({ ...this.view, touch: coarse(), anchor: { rect, placement: ((bus.focus || {}).screen || {}).placement } });
      this.record();
    },
    render(out, focus, rulesOnly) {
      const plan = out.plan;
      if (!plan.candidates.some((item) => item.available)) { this.idle(); return; }
      this.plan = plan; this.published = plan; this.shown = { context_id: plan.context_id, primary: [...plan.primary] };
      this.view = viewOf(out, rulesOnly, focus.plugin_id);
      const titles = plan.primary.map((key) => (plan.candidates.find((item) => item.key === key) || {}).title).filter(Boolean);
      const words = titles.length ? globalThis.t.text("workbench.context-bar.can", { actions: globalThis.listArg(titles) }) : "";
      if (!rulesOnly && words && words !== this.announced) { this.announced = words; window.molisAnnounce?.(words); }
      clearTimeout(this.timer);
      // Writing shows nothing by itself; a selection shows once it has been steady for a moment.
      if (focus.activity === "editing" && this.summoned !== plan.context_id) return;
      const seq = bus.seq, wait = Math.max(0, 350 - (Date.now() - bus.at));
      if (wait) this.timer = setTimeout(() => { if (seq === bus.seq) this.push(); }, wait); else this.push();
    },
    // ⌘. while writing: bring the toolbar up for the caret (a side view asks for it by message, then takes the focus itself).
    summon(fromPane) {
      if (!this.view || !bus.focus || bus.focus.activity !== "editing" || (!fromPane && !toolbar.hidden())) return false;
      this.summoned = this.view.context_id; this.push(true); if (!fromPane) toolbar.focus();
      return true;
    },
  };
  document.addEventListener("keydown", (event) => { if ((event.metaKey || event.ctrlKey) && event.key === "." && bar.summon()) event.preventDefault(); });
  // A cover opening hides the toolbar under it; closing it brings back the one it hid.
  const COVERS = "[data-assistant-panel], [data-side-panel]";
  const uncover = new MutationObserver(() => { if (bar.view && !bar.frame && (bar.covered || !toolbar.hidden())) bar.push(); });
  document.querySelectorAll(COVERS).forEach((node) => uncover.observe(node, { attributes: true, attributeFilter: ["hidden"] }));`;
