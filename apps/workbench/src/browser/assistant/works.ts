import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import type { createHead } from "./head.js";
import type { createInfo } from "./info.js";
import type { Host, Session, Api, Problem } from "./types.js";

interface Options {
  api: Api;
  host: Host;
  island: HTMLElement;
  input: HTMLTextAreaElement;
  remember: () => void;
  removed(id: string): void;
  release(id: string): void;
  session: Session;
  reload: () => Promise<void>;
  poll: () => void;
  streaming: () => boolean;
  paintList: () => void;
  paintAim: (sync?: boolean) => void;
  info: ReturnType<typeof createInfo>;
  heading: ReturnType<typeof createHead>;
}

export function createWorks({
  api, host, island, input, remember, removed, release, session, reload, poll, streaming, paintList, paintAim, info, heading,
}: Options) {
  // Reads asked while one is in flight share it: the start, the panel opening, coming back to the page and a change the Home said
  // ask for the same list. A caller after a change of its own (fresh) waits for one read that starts after it, shared by every such caller.
  // Shared only for the same address: on the chooser the route follows the selected project, and another project's list is another read.
  let failure: unknown;
  let worksRead: Promise<void> | null = null, worksAt = "", worksAgain: Promise<void> | null = null, worksGeneration = 0;
  const loadWorks = (fresh?: boolean): Promise<void> => {
    const at = host.route("/api/assistant/works");
    if (!worksRead || at !== worksAt) {
      worksAt = at; worksAgain = null;
      const read = worksRead = readWorks(at, ++worksGeneration).finally(() => { if (worksRead === read) worksRead = null; });
      return read;
    }
    if (!fresh) return worksRead;
    if (!worksAgain) {
      const generation = worksGeneration;
      worksAgain = worksRead.then(() => {
        if (generation !== worksGeneration) return;
        worksAgain = null;
        return loadWorks();
      });
    }
    return worksAgain;
  };
  const readWorks = async (at: string, generation: number) => {
    const current = session.curId, found = new Map<string, AssistantWork>();
    try {
      let cursor: string | null = null;
      do {
        const page: { items: AssistantWork[]; next_cursor: string | null } = await api("/works", "GET", undefined, cursor ? at + "?cursor=" + encodeURIComponent(cursor) : at);
        if (generation !== worksGeneration || at !== worksAt || !island.isConnected) return;
        for (const work of page.items) found.set(work.work_id, work);
        cursor = page.next_cursor;
      } while (cursor);
      if (generation !== worksGeneration || at !== worksAt || at !== host.route("/api/assistant/works") || !island.isConnected) return;
    } catch (error) {
      if (generation !== worksGeneration || at !== host.route("/api/assistant/works") || !island.isConnected) return;
      failure = error;
      if ([401, 403].includes((error as Problem).status ?? 0)) {
        for (const work of session.works) if (work.work_id !== session.curId) release(work.work_id);
        session.works = [];
        if (session.curId) removed(session.curId);
        heading.paintEmpty();
      }
      paintList();
      return;
    }
    failure = undefined;
    // A first receipt can open a work while this older listing is in flight.
    if (session.curId && session.curId !== current && !found.has(session.curId)) {
      void loadWorks(true);
      return;
    }
    const drafts = new Map(session.works.map((work) => [work.work_id, { draft: work.draft, draft_revision: work.draft_revision }]));
    const states = (list: AssistantWork[]) => list.map((work) => work.work_id + ":" + work.state).join(" "), was = states(session.works);
    // A save can finish and the editor can switch while the list is in flight.
    session.works = [...found.values()].map((work) => {
      const draft = drafts.get(work.work_id);
      return draft && (work.work_id === session.curId || draft.draft_revision >= work.draft_revision)
        ? { ...work, ...draft } : work;
    });
    for (const id of drafts.keys()) if (id !== session.curId && !found.has(id)) release(id);
    // A work began, ended or came to wait: the line and the task panel paint from the page's one attention read, asked again now.
    if (was && was !== states(session.works)) document.dispatchEvent(new CustomEvent("molis-work:attention-refresh"));
    if (session.curId && !found.has(session.curId)) { removed(session.curId); return; }
    // An event in front takes the conversation about it once there is one (said elsewhere), unless words are being written here.
    const about = !session.curId && session.curEvent && !String(input.value || "").trim() ? heading.aboutEvent(heading.eventOf()!.subject) : null;
    if (about) { session.curId = about.work_id; remember(); queueMicrotask(() => { if (session.curId === about.work_id && !session.view) reload().then(poll); }); }
    const currentWork = session.curId ? session.works.find((work) => work.work_id === session.curId) : null;
    if (!streaming() && currentWork && session.view && session.view.work.work_id === session.curId && (currentWork.revision !== session.view.work.revision || currentWork.state !== session.view.work.state || currentWork.updated_at !== session.view.work.updated_at)) {
      queueMicrotask(() => { if (session.curId === currentWork.work_id) void reload().then(poll); });
    }
    paintList(); paintAim(); info.paintSum(); heading.drawHead();
  };

  return { loadWorks, problem: () => failure };
}
