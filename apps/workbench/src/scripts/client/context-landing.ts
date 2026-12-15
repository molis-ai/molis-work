/**
 * Where a thing in hand would land on the left (specs/context-program §3.4, §21.8 steps 2 and 5). A fragment of the factory
 * script in context-actions.ts, joined after the bus: it shares that closure (bus, bar, post, ownPane, visible, ...).
 *
 * - The page that owns the object open on the left reports its landing (`molis:surface-landing`): cursor, selection or the
 *   end, with the version its positions belong to. One landing is kept; `null` clears it only when the same page sent it.
 * - A surface's focus is marked with where its element is: inside the right panel `side` (and which cell), inside the
 *   Assistant `assistant`, else `main`, the left. A place or cell the surface reports of itself never counts, including in a split pane (anti-corruption §10.28 on #712 and #720). Only a thing in hand that is not on the left
 *   carries the landing, so an `attach.` candidate (「插入到光标处」) is offered for exactly that.
 * - Choosing an `attach.` candidate prepares its input and hands it to the landing's owner, which previews it at the
 *   landing; confirming there runs it through the Host (`run`, bound to this landing and this choice: the page cannot
 *   send another), never by the page writing on its own. Nobody taking it means the landing went away: the row says so.
 */
export const CONTEXT_LANDING_SCRIPT = String.raw`  const landing = {
    value: null,
    element: null,
    // Where a surface is comes from its element alone: a place or cell it reports of itself is replaced.
    place(element) {
      const cell = element && element.closest("[data-side-panel] [data-side-body]");
      return { place: cell ? "side" : element && element.closest("[data-assistant-island]") ? "assistant" : "main", side_tab: cell?.dataset.sideBody };
    },
    // A live editor may have moved to the side since it reported its landing.
    available() { return this.value && visible(this.element) && !this.element.closest("[data-side-panel]"); },
    with(focus) { return focus.place && focus.place !== "main" && this.available() ? { landing: this.value } : {}; },
    // A way to put the thing here, hovered or focused on the bar or in its menu, shows where it would go: the page flashes its
    // landing once each time one comes into hand.
    hinted: [],
    hint(keys, plan) {
      const now = plan ? keys.filter((key) => plan.candidates.some((item) => item.key === key && item.origin === "attach")) : [], element = this.element;
      if (now.some((key) => !this.hinted.includes(key)) && this.available()) {
        element.dispatchEvent(new CustomEvent("molis:surface-landing-flash"));
      }
      this.hinted = now;
    },
    choose(focus, candidate) {
      const at = this.value, element = this.element;
      const send = (path, where, control) => post(path, { pane_id: ownPane, focus, landing: where, key: candidate.key, request_id: newRequestId() }, control?.signal, control?.page_id);
      const gone = () => bar.error(new Error(globalThis.t.text("workbench.context-landing.what-open-left-has-changed-choose-where-put")));
      if (!this.available()) { bar.error(new Error(globalThis.t.text("workbench.context-landing.there-no-place-left-put"))); return; }
      send("/api/contextual/prepare", at).then((offer) => {
        const chosen = { plugin_id: at.plugin_id, context_id: focus.context_id, key: candidate.key, offer_id: candidate.offer_id, apply: candidate.apply,
          intent: candidate.intent, title: candidate.title, object: at.object, landing: at }, run = (control) => send("/api/contextual/attach", at, control);
        if (this.element !== element || this.value !== at || !this.available()) { gone(); return; }
        const event = new CustomEvent("molis:assistant-context-action-chosen", { cancelable: true, detail: { ...chosen, _surface: element, prepare: async () => offer, run } });
        window.dispatchEvent(event);
        if (event.detail.handled) void event.detail.handled.then(taken => { if (!taken) gone(); });
        else if (!event.defaultPrevented) gone();
      }).catch((error) => bar.error(error));
    },
  };
  document.addEventListener("molis:surface-landing", (event) => {
    const element = event.target instanceof Element ? event.target : null;
    if (element?.closest("[data-side-panel]")) return;
    const { screen, ...value } = event.detail && typeof event.detail === "object" ? event.detail : {};
    const paneId = element?.closest?.("[data-tab-pane]")?.dataset.tabPane || value.pane_id || ownPane;
    if (value.object) { landing.value = { ...value, pane_id: paneId }; landing.element = element; }
    else if (!landing.element || landing.element === element) { landing.value = null; landing.element = null; }
  });
  document.addEventListener("molis:surface-focus", (event) => {
    const element = event.target instanceof Element ? event.target : null;
    const focus = event.detail && typeof event.detail === "object" ? { ...event.detail, ...landing.place(element) } : null;
    const paneId = element?.closest?.("[data-tab-pane]")?.dataset.tabPane || ownPane;
    bus.report({ pane: paneId, element, frame: null }, focus);
  });`;
