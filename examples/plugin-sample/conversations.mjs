import { agentConversationWords, createAgentConversationSource, createSubtaskConversation, createSubtaskQuestions } from "@molis-ai/molis-work-plugin-sdk/subtask-conversation";
import { renderInteractionQuestion, t } from "@molis-ai/molis-work-plugin-sdk/ui";

const action = name => ({ capability_id: "com.example.notes." + name });
const APPROVALS = "approvals";
/** Where a conversation stands (`agent.sessions.list`), in the plugin's own words. */
const STATES = {
  idle: "notes.helper.state.idle", running: "notes.helper.state.running", waiting: "notes.helper.state.waiting", "waiting-person": "notes.helper.state.waiting-person",
  ended: "notes.helper.state.ended", "needs-check": "notes.helper.state.needs-check",
};

/**
 * The helper's conversations on the plugin's page: the list, and the one that is open. The platform keeps them, runs them and says where each stands;
 * the plugin keeps nothing of them. One is there whoever began it: the person here, or an AI that handed the helper some work.
 */
export function mountConversations(host, root) {
  const { scope } = host;
  root.innerHTML = `<h2>${t("notes.helper.conversations")}</h2>
    <form data-ask><label class="mw-field">${t("notes.helper.request")} <input class="mw-input" name="request" required></label>
      <button class="mw-btn mw-btn--primary">${t("notes.helper.ask")}</button>
      <button type="button" class="mw-btn mw-btn--secondary" data-talk>${t("notes.helper.talk")}</button></form>
    <p role="status" data-said></p><ul data-conversations></ul><section data-conversation hidden></section>`;
  const form = root.querySelector("form"), said = root.querySelector("[data-said]"), list = root.querySelector("[data-conversations]"), place = root.querySelector("[data-conversation]");

  // The platform's words, its question card and its reading of a conversation: only the ports are the page's.
  const words = agentConversationWords();
  const questions = createSubtaskQuestions({ drafts: host.drafts, text: words.text, interaction: (card, options) => host.interaction(card, options), render: question => renderInteractionQuestion(question.view) });
  // What a round, or a part it handed out, wants to change waits for the person's yes. The platform draws that card over the place kept here; the page never sees the answer.
  const approvals = root => {
    const gone = new AbortController(), show = () => { void host.reviews.show(root, { runIds: [], runSession: shown, limit: 0 }, { signal: gone.signal })
      .catch(error => { if (!gone.signal.aborted) molisWorkRequest.show(said, error); }); };
    show();
    return { update: show, destroy: () => gone.abort() };
  };
  const conversation = createSubtaskConversation(place, {
    labels: words.frame, onBack() {}, onClose: () => open(null),
    mountDetail: (root, view, detail, submit) => detail.id === APPROVALS ? approvals(root) : questions.mount(root, view, detail, submit),
    source: createAgentConversationSource({ host, drafts: host.drafts, labels: words.labels, text: words.text,
      // The person goes on in their own words, or begins: the platform takes them out of `original_input` and knows them for theirs.
      start: (session_id, { request_id, text }, _latest, signal) => molisWorkRequest(host.pluginRoute("/helper/say"), { body: { session_id, original_input: { input_id: request_id, text } }, signal }),
      async details(session_id, round, asks) {
        const asked = round.awaiting_input.length ? (await host.invokeAction(action("helper.questions"), { questions: round.awaiting_input })).questions : [];
        return [...questions.remember(session_id, JSON.stringify(round.ref), asked), ...(asks.approval ? [{ id: APPROVALS, content: { text: "" } }] : [])];
      } }),
  });
  scope.own(() => conversation.destroy());

  let shown = null, titles = new Map(), reading = 0, selection = 0;
  // The tab a conversation was opened in carries its name.
  const named = () => { if (titles.has(shown)) host.recordSelected(shown, titles.get(shown)); };
  function open(session_id) {
    selection++;
    shown = session_id;
    place.hidden = !session_id;
    if (!session_id) return conversation.close();
    void conversation.open(session_id);
    place.scrollIntoView({ block: "nearest" });
    named();
  }

  async function load(signal) {
    const current = ++reading;
    try {
      const { sessions, incomplete } = await host.invokeAction({ capability_id: "agent.sessions.list" }, ["prologue"]);
      scope.assertCurrent(signal);
      if (current !== reading) return;
      const visible = sessions.filter(one => !one.archived);
      list.replaceChildren(...visible.map(one => {
        const item = document.createElement("li"), button = document.createElement("button");
        button.type = "button";
        button.className = "mw-btn mw-btn--ghost";
        button.dataset.conversationId = one.session_id;
        // One that cannot be read is said to be there, never left out.
        button.textContent = t.text("notes.helper.row", { title: one.title, state: t.text(STATES[one.state] ?? "notes.helper.state.unreadable") });
        button.onclick = () => open(one.session_id);
        item.append(button);
        return item;
      }));
      titles = new Map(sessions.map(one => [one.session_id, one.title]));
      named();
      said.textContent = incomplete ? t.text("notes.helper.incomplete") : visible.length ? "" : t.text("notes.helper.none");
    } catch (error) {
      if (current === reading && scope.alive && !signal.aborted) molisWorkRequest.show(said, error);
    }
  }

  form.onsubmit = async event => {
    event.preventDefault();
    const button = form.querySelector("button");
    if (button.disabled) return;
    button.disabled = true;
    const field = form.elements.request, request = field.value, chosen = ++selection;
    try {
      const { id } = await host.invokeAction(action("helper.run"), { request_id: crypto.randomUUID(), request });
      const work = await host.invokeAction(action("helper.read"), { id });
      scope.assertCurrent();
      if (field.value === request) form.reset();
      if (chosen === selection && work.open) open(work.open.id);
      await load(scope.signal);
    } catch (error) {
      if (scope.alive) molisWorkRequest.show(said, error);
    } finally {
      if (scope.alive) button.disabled = false;
    }
  };

  root.querySelector("[data-talk]").onclick = async event => {
    const button = event.currentTarget, chosen = ++selection;
    button.disabled = true;
    try {
      const { session_id } = await host.invokeAction({ capability_id: "agent.session.create" }, ["prologue", { title: t.text("notes.helper.talk-title"), role_id: "helper" }]);
      scope.assertCurrent();
      if (chosen === selection) open(session_id);
      await load(scope.signal);
    } catch (error) {
      if (scope.alive) molisWorkRequest.show(said, error);
    } finally {
      if (scope.alive) button.disabled = false;
    }
  };

  // The platform opens a conversation here by its id: from what it told the person, or from the work another AI handed over.
  host.root.addEventListener("molis-work:select-item", event => {
    const id = event.detail?.itemId;
    if (!id || id.startsWith("note-")) return;
    event.preventDefault();
    open(id);
  }, { signal: scope.signal });
  scope.whenVisible(signal => {
    void load(signal);
    if (shown) void conversation.open(shown);
    // Told when one of them changes, also by somebody else.
    return host.onRefresh(event => load(event.signal));
  });
}
