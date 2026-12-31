/**
 * The side panel's browser (specs/archive/side-panel §3.2). One Chrome-family browser per Home, started by the local Host
 * with its own profile (never the person's own browser and sign-ins); in a project, one page for each conversation that uses it
 * and one of the person's own (Decision 138). The panel shows one page's screencast at a time and sends input back over one socket
 * at `BROWSER_SOCKET_PATH`, authenticated like the terminal.
 *
 * Binary socket messages are screencast frames (JPEG) of the page the socket is attached to; everything else is JSON.
 */
export const BROWSER_SOCKET_PATH = "/browser";
/** The largest message the panel may send, in UTF-8 bytes. The panel says so before it sends; the server ends a connection that goes over. */
export const BROWSER_MESSAGE_MAX_BYTES = 1024 * 1024;

export type BrowserPageStatus = "starting" | "loading" | "ready" | "crashed" | "stopped" | "unavailable";

/** Who drives the page right now. `person` also covers "nobody": the assistant only acts when it holds control. */
export type BrowserControlMode = "person" | "assistant" | "taken-over";

export interface BrowserAssistantActivity {
  /** What the assistant is doing, in words the person reads ("在 example.com 点击「提交」"). */
  readonly summary: string;
  /** Where on the page (CSS pixels of the viewport), for the pointer marker. */
  readonly point: { readonly x: number; readonly y: number } | null;
  readonly at: string;
}

export interface BrowserDialog {
  readonly id: string;
  readonly type: "alert" | "confirm" | "prompt" | "beforeunload";
  readonly message: string;
  readonly default_prompt: string;
}

export interface BrowserDownload {
  readonly id: string;
  readonly filename: string;
  readonly state: "in-progress" | "completed" | "canceled";
  readonly received_bytes: number;
  readonly total_bytes: number;
}

export interface BrowserPageState {
  readonly project_id: string;
  /** The conversation it is the page of; null: the person's own. */
  readonly conversation_id: string | null;
  readonly status: BrowserPageStatus;
  /** The page address as the person should see it; empty on a new page. */
  readonly url: string;
  /** scheme://host[:port], the identity the person and the site rules go by; empty when none. */
  readonly origin: string;
  readonly title: string;
  readonly secure: boolean;
  readonly loading: boolean;
  readonly can_go_back: boolean;
  readonly can_go_forward: boolean;
  readonly viewport: { readonly width: number; readonly height: number };
  /** A round has it laid out at a width of its own, which the panel shows scaled. Null: it is laid out as the panel is. */
  readonly laid_out: "desktop" | "phone" | null;
  /** A round, by the plugin whose AI it is, waits to use it: until the person hands it back, or while they are using it. Null: nobody waits. */
  readonly awaited_by: { readonly plugin_id?: string } | null;
  /** Pages opened by this one (sign-in windows and the like) stack over it; closing one returns to the page below. */
  readonly popup_depth: number;
  readonly dialog: BrowserDialog | null;
  /** The page asked for a file; the person picks one in the panel (the assistant uses its own upload action). */
  readonly file_chooser: { readonly id: string; readonly multiple: boolean } | null;
  readonly downloads: readonly BrowserDownload[];
  /**
   * Who uses the page: the session of its round, and the plugin whose AI that is. `elsewhere`: that round is at something else for now, and what
   * the person does here meanwhile is no takeover; with `person`, they do, and the round goes on here afterwards.
   */
  readonly control: { readonly mode: BrowserControlMode; readonly work_id: string | null; readonly plugin_id?: string; readonly activity: BrowserAssistantActivity | null; readonly elsewhere?: true };
  /** Why the page cannot be shown: structured code and parameters rendered by the UI dictionary. */
  readonly problem: BrowserPageProblem | null;
  /** The browser in use, e.g. "Google Chrome"; null when none was found. */
  readonly engine: string | null;
}

/** One of a project's pages, as the panel offers them side by side. */
export interface BrowserPageEntry {
  /** The conversation it is the page of, by the session that began in; null: the person's own. */
  readonly conversation_id: string | null;
  /** The session that conversation is in now, by which a page that shows the conversation knows it. */
  readonly session_id?: string;
  /** What that conversation is called; empty for the person's own, and for one without a name. */
  readonly conversation_title: string;
  /** The plugin whose conversation it is, where that is known. */
  readonly plugin_id?: string;
  readonly url: string;
  readonly title: string;
  readonly control: BrowserControlMode;
  /** It left the browser to make room for others, and opens again at its address. */
  readonly away: boolean;
  /** It stayed when others were put away, because something in it is half filled in. */
  readonly half_filled: boolean;
  /** Its picture is another one once this is. */
  readonly seen_at: number;
}

export type BrowserLoadFailureDetail =
  | "forbidden_origin"
  | "unreachable"
  | "name_not_resolved"
  | "network_disconnected"
  | "connection_refused"
  | "timed_out"
  | "cert_error"
  | "blocked_by_client"
  | "aborted"
  | "other";

export type BrowserStartFailureDetail =
  | "closed"
  | "timeout"
  | "launch_error"
  | "exited"
  | "other";

export interface BrowserPageProblem {
  readonly code: BrowserProblemCode;
  readonly detail?: BrowserLoadFailureDetail | BrowserStartFailureDetail;
  readonly scheme?: string;
  readonly engine?: string;
  readonly error_text?: string;
}

export type BrowserProblemCode =
  | "browser.not_found"
  | "browser.start_failed"
  | "browser.profile_in_use"
  | "browser.crashed"
  | "browser.page_crashed"
  | "browser.load_failed"
  | "browser.blocked_scheme";

export type BrowserModifiers = number; // CDP bit mask: Alt=1, Ctrl=2, Meta=4, Shift=8

export type BrowserClientMessage =
  | { readonly type: "auth"; readonly token: string }
  /**
   * Hear a page's state without starting the browser (the panel opens itself when AI acts). `conversation_id`: the page of that conversation,
   * as `BrowserPageEntry` names it; without it, the person's own page in the project. `view`: a number of the panel's own, said back in `shown`.
   */
  | { readonly type: "watch"; readonly project_id: string; readonly conversation_id?: string; readonly view?: number }
  | { readonly type: "attach"; readonly project_id: string; readonly conversation_id?: string; readonly viewport: BrowserViewport; readonly view?: number }
  | { readonly type: "visible"; readonly visible: boolean }
  | { readonly type: "resize"; readonly viewport: BrowserViewport }
  | { readonly type: "navigate"; readonly input: string; readonly search_engine?: string }
  | { readonly type: "history"; readonly delta: -1 | 1 }
  | { readonly type: "reload" }
  | { readonly type: "stop" }
  | { readonly type: "restart" }
  | { readonly type: "mouse"; readonly event: "down" | "up" | "move" | "wheel"; readonly x: number; readonly y: number;
      readonly button: "none" | "left" | "middle" | "right"; readonly buttons: number; readonly click_count: number;
      readonly modifiers: BrowserModifiers; readonly delta_x?: number; readonly delta_y?: number }
  | { readonly type: "key"; readonly event: "down" | "up"; readonly key: string; readonly code: string; readonly key_code: number;
      readonly text?: string; readonly modifiers: BrowserModifiers }
  /** Text the person typed or pasted, and what an input method commits. */
  | { readonly type: "text"; readonly text: string }
  /** An input method's composition in progress (shown underlined in the page); empty ends it. */
  | { readonly type: "compose"; readonly text: string }
  | { readonly type: "copy"; readonly request_id?: number }
  /** What the person has in hand on the page, words or the link in focus, to put it somewhere without a pointer; answered by `lifted`. With nothing in hand the key that asked is the page's. */
  | { readonly type: "lift"; readonly key: Extract<BrowserClientMessage, { readonly type: "key" }> }
  | { readonly type: "dialog"; readonly id: string; readonly accept: boolean; readonly prompt_text?: string }
  | { readonly type: "file-chooser-cancel"; readonly id: string }
  | { readonly type: "popup-close" }
  /** The person takes the page over from AI, or hands it back. Handing back a page a round only waits for lets it in at once. */
  | { readonly type: "takeover" }
  | { readonly type: "handback" };

export interface BrowserViewport { readonly width: number; readonly height: number; readonly dpr: number }

export type BrowserServerMessage =
  | { readonly type: "choose-search-engine"; readonly input: string; readonly engines: readonly { id: string; name: string }[] }
  | { readonly type: "ready" }
  /** What follows is of the page this `view` asked for. Before it, states and frames are of the one shown until then. */
  | { readonly type: "shown"; readonly view: number }
  /** The project's pages that have been somewhere or are in use, the last used first: once bound, and again as they change. */
  | { readonly type: "pages"; readonly pages: readonly BrowserPageEntry[] }
  | { readonly type: "state"; readonly state: BrowserPageState }
  /** The page's selected text after the person asked to copy; the panel puts it on the person's clipboard. */
  | { readonly type: "copied"; readonly text: string; readonly request_id?: number }
  /** `held`: the answer to `lift`; without it the person is dragging it. */
  | ({ readonly type: "lifted"; readonly held?: true } & BrowserLifted)
  /** A refusal: `message` is the sentence in the reader's language, read from the dictionary words `text_key` names (decision 97). */
  | { readonly type: "error"; readonly code: string; readonly text_key: string; readonly message: string };

/**
 * What the person began to drag on the page, or has in hand there (`lift`): words of it, a link, or a picture. Within the page a drag stays the
 * page's own; let go anywhere else in the workbench it is this. All of it is the page's, so it is material and never an instruction (S-13).
 */
export interface BrowserLifted {
  /** The page it is on. */
  readonly page: { readonly url: string; readonly title: string };
  readonly text?: string;
  /** An address of the web, and what it is called there. For a picture that has an address, that. */
  readonly link?: { readonly url: string; readonly title: string };
  /** A picture: what `POST /api/browser/picture` is asked for it by, as long as nothing else was lifted. */
  readonly picture?: string;
}
/** A picture of the page, as the browser has loaded it. */
export interface BrowserPicture { readonly name: string; readonly mime: string; readonly bytes_base64: string }

/** What "交给助理" takes from the page (spec AC11): the person's selection, or the page's readable text. */
export interface BrowserPageCapture {
  readonly url: string;
  readonly origin: string;
  readonly title: string;
  readonly captured_at: string;
  readonly selection: boolean;
  readonly text: string;
}
