import { ASSISTANT_MANNERS, faceOfName, isAssistantName, type AssistantColor, type AssistantIdentity, type AssistantManner, type AssistantPicture, type AssistantShape } from "@molis-ai/molis-work-contracts/services/assistant-identity";
import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml as esc, format, renderButton, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderAssistantFace } from "../../assistant-face.js";
import { MANNER_WORD, renderLookPicker } from "../../settings-names.js";
import { MEET_STYLES } from "../../styles/meet.js";
import { keepAbout, NotKept } from "../about-you.js";
import { openAssistantIdentity, squarePicture } from "../assistant-identity.js";
import { createFigure } from "./figure.js";
import { mirrorGiant, sayLine } from "./line.js";
import { EASE, still } from "./still.js";

const ACTS = ["name", "form", "voice", "you", "about", "keep", "end"] as const;
type Act = (typeof ACTS)[number];
/** What of the introduction is kept: a sentence of its own each, resting on the person's words. None: nothing took it apart, and it stands as they wrote it. */
interface Noted { readonly text: string; readonly said: string }

export interface MeetingOptions {
  /** What the account calls the person, to press Enter on. */
  readonly accountName?: string;
  /** Names that already mean somebody else when the person writes `@`. */
  readonly taken?: readonly string[];
  /** Come back to from what follows it: where it ended, not its beginning. */
  readonly atEnd?: boolean;
  /** Out by the way they came in; the first act has nowhere else to go back to. */
  back(): void;
  /** Over, or passed over. `figure` stands where the Assistant last did, for the page to take up. */
  done(identity: AssistantIdentity, figure: HTMLElement | null): void;
}

const say = (key: string, values?: Record<string, string>) => t.text(key, values);
const BY_MANNER = {
  you: { direct: "workbench.meet.you-direct", gentle: "workbench.meet.you-gentle", lively: "workbench.meet.you-lively" },
  about: { direct: "workbench.meet.about-direct", gentle: "workbench.meet.about-gentle", lively: "workbench.meet.about-lively" },
  keep: { direct: "workbench.meet.keep-direct", gentle: "workbench.meet.keep-gentle", lively: "workbench.meet.keep-lively" },
} as const satisfies Record<"you" | "about" | "keep", Record<AssistantManner, string>>;
const SUGGESTED = ["workbench.meet.suggested-1", "workbench.meet.suggested-2", "workbench.meet.suggested-3", "workbench.meet.suggested-4"] as const;
const today = () => { const now = new Date(); return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-"); };

/**
 * The first meeting (117-6, decision 157): seven acts on one plain ground. The caret at the end of the opening is the Assistant. It is given a
 * name, stands up, learns how to talk, then asks who the person is. Nothing here waits for an animation, every act can be passed over, and what
 * each act settled is kept as it is left, so a closed window goes on from the first act without an answer.
 */
export async function open(options: MeetingOptions): Promise<{ close(): void }> {
  const client = openAssistantIdentity(), kept = await client.read(), ime = createImeGuard();
  let me: AssistantIdentity = kept, intro = "", noted: readonly Noted[] | null = null, dropped = new Set<number>(), asked: AbortController | undefined;
  // Met before, it begins again; closed on the way, it goes on from the first act without an answer.
  let saved = kept, drawn = Boolean(kept.met_on), pictures = 0, picturing = 0, moving = false, ending = false;
  let act: Act = options.atEnd && (kept.name || kept.call) ? "end" : !kept.face || kept.met_on ? "name" : kept.call ? "about" : "voice", refused: unknown, closed = false, typing = 0, suggested = "";
  // `standing`: what the act asks for is there, and not still what the act before did. `calling`: written, and gone back from. `queued`: the introduction as it was sent to be kept.
  let standing = false, calling: string | undefined, queued = "";
  const timers = new Set<number>();
  const later = (run: () => void, after: number) => { const id = window.setTimeout(() => { timers.delete(id); if (!closed) run(); }, still() ? 0 : after); timers.add(id); };
  const hush = () => { timers.forEach(clearTimeout); timers.clear(); clearInterval(typing); suggested = ""; };

  const stage = document.createElement("div"); stage.className = "meet"; stage.setAttribute("role", "dialog"); stage.setAttribute("aria-modal", "true"); stage.setAttribute("aria-label", say("workbench.meet.title"));
  const style = document.createElement("style"); style.textContent = MEET_STYLES;
  const inner = document.createElement("div"); inner.className = "meet-inner";
  const figure = createFigure(stage);
  inner.innerHTML = `<button type="button" class="meet-skip" data-meet="skip">${t("workbench.meet.skip")}</button><div class="meet-picker"></div>
    <div class="meet-lower"><p class="meet-says" role="status"></p><div class="meet-slot"></div><p class="meet-refused" role="alert" hidden></p></div>${
    renderButton({ variant: "primary", size: "lg", label: " ", className: "meet-go", attrs: { "data-meet": "next", "aria-keyshortcuts": "Enter" } })}`;
  inner.prepend(figure.element); stage.append(style, inner); document.body.append(stage);
  const part = <E extends HTMLElement = HTMLElement>(name: string) => inner.querySelector<E>(".meet-" + name)!;
  const says = part("says"), slot = part("slot"), picker = part("picker"), go = part<HTMLButtonElement>("go");
  // The whole page under it, so that what is drawn there meanwhile is out of reach too.
  const beneath = [...document.body.children].filter((node): node is HTMLElement => node instanceof HTMLElement && node !== stage && !node.inert);
  beneath.forEach(node => { node.inert = true; });

  /**
   * What is still to be kept, in the order the person settled it, without holding them up. A refused one is said here and stays first: it is
   * tried again with whatever comes next, and the meeting does not end on it unless the person, told of it, passes over it.
   */
  let unkept: (() => Promise<void>)[] = [];
  let keeping: Promise<void> | undefined;
  const keepAll = () => keeping ??= (async () => {
    refused = undefined;
    while (unkept.length && !refused) {
      const first = unkept[0]!, over = () => { unkept = unkept.filter(one => one !== first); };
      try { await first(); over(); }
      catch (failure) { refused = failure; if (failure instanceof NotKept) over(); }
    }
    notice();
  })().finally(() => { keeping = undefined; });
  const nameFits = () => !standing || act !== "name" && act !== "you" || isAssistantName(field("#meet-name, #meet-call"));
  /** What holds the meeting here: the name they are writing, or what could not be kept. */
  const notice = () => {
    const place = part("refused"), fits = nameFits(); place.hidden = fits && !refused;
    // Each is kept once however often it is sent, so where the outcome is unknown there is nothing to go and check: Enter sends it again.
    if (!place.hidden) place.textContent = !fits ? say("workbench.names.too-long") : refused instanceof NotKept ? refused.message
      : (refused as { recovery?: string }).recovery === "check_result" ? say("workbench.meet.try-again") : molisWorkRequest.text(refused);
  };
  const toKeep = (run: () => Promise<void>) => { unkept.push(run); void keepAll(); };
  const keep = (part: Partial<AssistantIdentity>) => { me = { ...me, ...part }; toKeep(async () => { saved = await client.save(part); }); };

  /* ── What stands in each act ── */
  const giant = (id: string, value: string, label: string) => `<div class="meet-giant" data-giant><span class="meet-letters" aria-hidden="true"></span><input id="${id}" data-mw-plain-input autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(value)}" aria-label="${esc(label)}"></div>`;
  const under = (inside: string) => `<div class="meet-under">${inside}</div>`;
  const rows = (): readonly Noted[] => noted ?? [{ text: intro, said: intro }];
  const SLOT: Record<Act, () => string> = {
    name: () => giant("meet-name", me.name, say("workbench.names.name")) + under(`<button type="button" data-meet="suggest">${t("workbench.meet.suggest")}</button><span class="meet-taken" role="status" hidden>${t("workbench.meet.taken")}</span>`),
    form: () => `<div class="meet-giant is-small"><span class="meet-letters">${esc(me.name || say("common.assistant.name"))}</span></div>`,
    voice: () => `<div class="meet-voices" role="radiogroup" aria-label="${t("workbench.names.manner")}">${ASSISTANT_MANNERS.map(one => `<button type="button" role="radio" data-meet="manner:${one}" aria-checked="${me.manner === one}"><small>${t(MANNER_WORD[one][0])}</small><span>${t(MANNER_WORD[one][1])}</span></button>`).join("")}</div>`,
    you: () => giant("meet-call", calling ?? (me.call || (options.accountName ?? "")), say("workbench.names.call-label")) + (options.accountName ? under(`<span>${t("workbench.meet.account-name", { name: options.accountName })}</span>`) : ""),
    about: () => `<textarea class="meet-about" id="meet-about" data-mw-plain-input data-fit rows="1" aria-label="${t("workbench.meet.about-label")}" placeholder="${t("workbench.meet.about-hint")}">${esc(intro)}</textarea>`,
    keep: () => `<div class="meet-noted">${rows().map((one, index) => `<button type="button" data-meet="drop:${index}" aria-pressed="${!dropped.has(index)}" style="--at:${index}">${esc(one.text)}</button>`).join("")}</div>${
      under(`<span>${asked ? t("workbench.meet.taking-apart") : noted ? t("workbench.meet.drop-hint") : t("workbench.meet.as-written")}</span>`)}`,
    end: () => {
      // The day they first met, also when it is gone through again.
      const now = today(), met = me.met_on ?? now;
      return `<div class="meet-credits">${([me.name && [t("workbench.meet.i-am"), esc(me.name)], me.call && [t("workbench.meet.you-are"), esc(me.call)],
        [t("workbench.meet.met-on"), format.date(met, met.slice(0, 4) === now.slice(0, 4) ? "month-day" : "date")]].filter(Boolean) as [string, string][])
        .map(([small, large], index) => `<div style="--at:${index}"><small>${small}</small><span>${large}</span></div>`).join("")}</div>`;
    },
  };
  const field = (selector: string) => slot.querySelector<HTMLInputElement & HTMLTextAreaElement>(selector)?.value.trim() ?? "";
  const GO: Record<Act, () => string> = {
    name: () => field("#meet-name") ? say("workbench.meet.go-name", { name: field("#meet-name") }) : say("workbench.meet.go-no-name"), form: () => say("workbench.meet.go-form"), voice: () => say("workbench.meet.go-voice"),
    you: () => field("#meet-call") ? say("workbench.meet.go-call") : say("workbench.meet.go-no-call"), about: () => field("#meet-about") ? say("workbench.meet.go-about") : say("workbench.meet.go-no-about"),
    keep: () => asked ? say("workbench.meet.go-as-written") : say("workbench.meet.go-keep"), end: () => say("workbench.meet.go-end"),
  };
  const label = () => { go.querySelector("[data-slot=button-label]")!.textContent = GO[act](); };
  const LINES: Record<Act, () => string[]> = {
    name: () => [say("workbench.meet.hello"), say("workbench.meet.just-here"), say("workbench.meet.ask-name")], form: () => [me.name ? say("workbench.meet.has-shape") : say("workbench.meet.shape-first")],
    voice: () => [say("workbench.meet.ask-voice")], you: () => [say(BY_MANNER.you[me.manner])], about: () => [say(BY_MANNER.about[me.manner], { name: me.call })], keep: () => [say(BY_MANNER.keep[me.manner])], end: () => [],
  };
  const speak = (lines: readonly string[]) => {
    if (still()) { if (lines.length) sayLine(says, lines.at(-1)!); return; }
    let after = 0;
    for (const one of lines) { later(() => sayLine(says, one), after); after += 620 + [...one].length * 62; }
  };

  /* ── From one act to the next ── */
  const put = () => {
    standing = true; slot.innerHTML = SLOT[act](); slot.classList.remove("is-leaving"); label();
    const input = slot.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea"), wide = slot.querySelector<HTMLElement>("[data-giant]");
    if (input) { input.focus({ preventScroll: true }); input.setSelectionRange(input.value.length, input.value.length); }
    else if (act === "voice") slot.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
    else go.focus({ preventScroll: true });
    if (wide) mirrorGiant(wide, true);
    if (act === "name") noticeTaken();
    notice();
  };
  function play(next: Act, { again = false } = {}) {
    const from = act; hush(); act = next; stage.dataset.act = next; stage.classList.remove("is-quiet", "is-crossing");
    picker.inert = next !== "form"; picker.classList.toggle("is-open", next === "form"); picker.innerHTML = next === "form" ? renderLookPicker(me) : "";
    if (next === "name") {
      figure.gone(); put(); says.replaceChildren();
      // At first there is only the caret, blinking; then it speaks.
      if (!again) { stage.classList.add("is-quiet"); later(() => stage.classList.remove("is-quiet"), 1700); }
      later(() => speak(again ? LINES.name().slice(-1) : LINES.name()), again ? 0 : 900);
      return;
    }
    if (next === "form" && from === "name" && !again) {
      const wide = slot.querySelector<HTMLElement>("[data-giant]"), caret = wide?.querySelector<HTMLElement>(".meet-caret") ?? null;
      slot.querySelector("input")!.disabled = true;
      // Out of sight, and out of reach with it.
      const under = slot.querySelector<HTMLElement>(".meet-under"); if (under) { under.classList.add("is-gone"); under.inert = true; }
      wide?.classList.add("is-set");
      says.querySelectorAll(".meet-line").forEach(line => line.classList.add("is-going")); stage.classList.add("is-crossing"); label(); go.focus({ preventScroll: true });
      if (!still()) { standing = false; later(() => { standing = true; }, 230); }
      later(() => figure.born(caret, me.face!, later), 520);
      later(() => wide?.classList.add("is-small"), 600);
      later(() => { stage.classList.remove("is-crossing"); speak(LINES.form()); }, 2300);
      return;
    }
    if (me.face) { figure.dress(me.face, me.picture); figure.turnInto(me.face.shape); figure.settle(); }
    figure.element.dataset.manner = me.manner;
    // What the act before asked for takes no more words while it goes.
    if (still()) put(); else { standing = false; slot.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea").forEach(one => { one.readOnly = true; }); slot.classList.add("is-leaving"); later(put, 230); }
    speak(LINES[next]()); later(glance, 420);
    if (next === "end") { says.replaceChildren(); figure.bow(); }
  }
  const glance = () => { const box = slot.getBoundingClientRect(); figure.lookAt(box.left + box.width / 2, box.top + box.height / 2); };

  /** The introduction taken apart by the model. The person need not wait: pressing on keeps it as they wrote it. */
  function takeApart() {
    noted = null; dropped = new Set(); asked?.abort();
    const mine = asked = new AbortController(), of = intro;
    void molisWorkRequest<{ items: Noted[] | null }>("/api/assistant/introduction", { body: { text: of }, signal: mine.signal }).then(({ items }) => {
      if (asked !== mine || !items?.length) return;
      // What they took away while it stood whole is taken away in parts too.
      noted = items; dropped = new Set(dropped.has(0) ? items.keys() : []);
    }, () => { /* It stands as written. */ })
      .finally(() => { if (asked !== mine) return; asked = undefined; if (act === "keep" && !closed) put(); });
  }
  /** `notes`: of the introduction they may still change. `ofThem`: every one there was. */
  let notes: (() => Promise<void>)[] = [];
  const ofThem = new Set<() => Promise<void>>();
  const keepIntroduction = () => {
    if (!intro || intro === queued) return;
    const whole = noted === null; asked?.abort(); asked = undefined;
    notes = rows().filter((_, index) => !dropped.has(index)).map(({ text, said }) => { const operation = crypto.randomUUID(); return async () => { await keepAbout(text, said, whole, operation); }; });
    queued = intro; notes.forEach(one => { ofThem.add(one); toKeep(one); });
  };
  /** What was sent before and could not be kept yet is not what they say now. */
  const takeBack = () => { unkept = unkept.filter(one => !notes.includes(one)); queued = ""; };
  /** What stands in the field is what they say of themselves; changed, what was made of it before is not. */
  const tell = () => {
    const said = act === "about" && standing ? field("#meet-about") : intro;
    if (said !== intro) { intro = said; noted = null; dropped = new Set(); takeBack(); }
    return said;
  };
  async function next() {
    if (moving || !standing) return; moving = true;
    try { await onward(); } finally { moving = false; }
  }
  async function onward() {
    if (suggested) suggest(suggested);
    tell();
    if (refused && !(refused instanceof NotKept)) { await keepAll(); if (refused) return; }
    if (!nameFits()) return notice();
    if (act === "name") {
      const name = field("#meet-name");
      // Its look comes from its first name. One they chose, or have known it by, stays with it under another.
      keep(me.face && (drawn || me.name === name) ? { name } : { name, face: faceOfName(name), picture: null });
      return play("form");
    }
    // A picture still being kept comes behind this one.
    if (act === "form") { keep({ face: me.face, ...(picturing ? {} : { picture: me.picture }) }); return play("voice"); }
    if (act === "voice") { keep({ manner: me.manner }); return play("you"); }
    if (act === "you") { keep({ call: field("#meet-call") }); calling = undefined; return play("about"); }
    if (act === "about") {
      const said = intro;
      // Nothing said, or sent when they wanted to pass over.
      if (!said || said === queued) return finish();
      if (!noted) takeApart();
      return play("keep");
    }
    if (act === "keep") {
      keepIntroduction();
      // Agreed to: what they say after this stands beside it.
      intro = queued = ""; noted = null; notes = [];
      return finish();
    }
    await leave();
  }
  const finish = () => { if (me.name || me.call) return play("end"); void leave(); };
  const previous = () => {
    if (act === "name") { close(); return options.back(); }
    tell(); if (act === "you" && standing) calling = field("#meet-call");
    asked?.abort(); asked = undefined;
    play(act === "end" ? "about" : ACTS[ACTS.indexOf(act) - 1]!, { again: true });
  };
  /** The day they met, once, behind what is still to be kept. */
  const day = () => { if (me.met_on) return; const met_on = today(); me = { ...me, met_on }; unkept.push(async () => { saved = await client.save({ met_on }); }); };
  /** Ends once all is kept. What is refused holds it here, said; `anyway`, it ends with what was kept. */
  async function leave(anyway = false) {
    if (ending) return; ending = true; go.disabled = true;
    day(); void keepAll();
    await keeping; go.disabled = false; ending = false;
    if (closed || refused && !anyway) return;
    close(); options.done(saved, saved.face ? standIn() : null);
  }
  /** Its face where the figure stood, for the page beneath to move to its own place. */
  function standIn() {
    const box = lastBox, face = document.createElement("div");
    face.className = "meet-stand-in"; face.innerHTML = renderAssistantFace(saved); Object.assign(face.style, { position: "fixed", left: box.left + "px", top: box.top + "px", width: box.width + "px", height: box.height + "px" });
    return face;
  }
  let lastBox = figure.element.getBoundingClientRect();
  /** Passed over: what was settled so far stays, what they wrote of themselves too, and the day is kept, so it is not begun again by itself. */
  const skip = () => {
    // What they wrote is tried once before it can be passed over with the rest.
    const said = tell(), anew = Boolean(said) && said !== queued, told = Boolean(refused) && !anew;
    hush(); stage.classList.remove("is-crossing"); if (!standing) put(); keepIntroduction();
    // What cannot be kept of them holds nothing else back: the names, and the day.
    if (told) day();
    if (told) unkept = [...unkept.filter(one => !ofThem.has(one)), ...unkept.filter(one => ofThem.has(one))];
    // Still here, it was refused: Enter tries again, and is not this button pressed once more.
    void leave(told).then(() => { if (!closed) (slot.querySelector<HTMLElement>("input:enabled, textarea") ?? go).focus({ preventScroll: true }); });
  };

  function noticeTaken() { const note = slot.querySelector<HTMLElement>(".meet-taken"), name = field("#meet-name").toLocaleLowerCase(); if (note) note.hidden = !name || !options.taken?.some(one => one.toLocaleLowerCase() === name); }
  /** It types one itself; pressed again, another. `whole`: the one it is typing, there at once because they have gone on. */
  function suggest(whole?: string) {
    const input = slot.querySelector<HTMLInputElement>("#meet-name")!, names = SUGGESTED.map(key => say(key)), name = whole ?? names[(names.indexOf(suggested || input.value) + 1) % names.length]!;
    const set = (value: string) => { input.value = value; input.setSelectionRange(value.length, value.length); typed(input); };
    clearInterval(typing); suggested = ""; input.focus({ preventScroll: true });
    if (whole || still()) return set(name);
    let shown = 0; set(""); suggested = name;
    typing = window.setInterval(() => { shown++; set([...name].slice(0, shown).join("")); if (shown >= [...name].length) { clearInterval(typing); suggested = ""; } }, 130);
  }
  /** Typing ends whatever it was still saying. */
  function typed(input: HTMLInputElement | HTMLTextAreaElement) {
    if (timers.size) { hush(); stage.classList.remove("is-quiet"); if (act === "name" && !says.textContent) sayLine(says, LINES.name().at(-1)!); }
    const wide = input.closest<HTMLElement>("[data-giant]"); if (wide) mirrorGiant(wide, false);
    if (act === "name") noticeTaken();
    notice();
    if (act === "about" && /[。.!?！？，,]$/u.test(input.value)) figure.nod();
    label(); glance();
  }
  function choose(what: string, value: string) {
    if (what === "manner") {
      me = { ...me, manner: value as AssistantManner }; figure.element.dataset.manner = value;
      slot.querySelectorAll("[role=radio]").forEach(one => one.setAttribute("aria-checked", String(one.getAttribute("data-meet") === "manner:" + value))); figure.nod();
    } else {
      const face = me.face!, now = what === "shape" ? { ...face, shape: value as AssistantShape } : { ...face, color: value as AssistantColor };
      drawn = true; pictures++; picturing = 0; me = { ...me, face: now, picture: null }; figure.dress(now, null); figure.turnInto(now.shape);
      const at = picker.querySelector<HTMLElement>(`[data-look="${what}:${value}"]`) && `[data-look="${what}:${value}"]`; picker.innerHTML = renderLookPicker(me); if (at) picker.querySelector<HTMLElement>(at)!.focus({ preventScroll: true });
    }
  }
  async function takePicture(file: File) {
    let picture: AssistantPicture;
    const mine = picturing = ++pictures, place = part("refused");
    try { picture = await squarePicture(file); } catch (failure) { if (mine === pictures) picturing = 0; place.hidden = false; place.textContent = molisWorkRequest.text(failure); return; }
    if (closed || mine !== pictures) return;
    // Kept as one step of the row, so that going on at once does not leave it behind; a shape chosen since takes its place.
    toKeep(async () => {
      if (mine !== pictures) return;
      await client.keepPicture(picture); saved = await client.save({ face: me.face, picture: picture.sha256 });
      if (closed || mine !== pictures) return;
      picturing = 0; drawn = true; me = { ...me, picture: picture.sha256 }; figure.dress(me.face!, me.picture); if (act === "form") picker.innerHTML = renderLookPicker(me);
    });
  }

  /* ── The person's hands ── */
  stage.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLElement>("[data-meet], [data-look]"); if (!button) return;
    const [what, value = ""] = (button.dataset.meet ?? button.dataset.look!).split(":") as [string, string?];
    if (what === "next") void next(); else if (what === "skip") skip(); else if (what === "suggest") suggest();
    else if (what === "drop") { if (!standing) return; const index = Number(value); if (dropped.has(index)) dropped.delete(index); else dropped.add(index); takeBack(); button.setAttribute("aria-pressed", String(!dropped.has(index))); }
    else choose(what, value);
  });
  stage.addEventListener("input", event => { if (event.target instanceof HTMLInputElement && event.target.type !== "file" || event.target instanceof HTMLTextAreaElement) { clearInterval(typing); suggested = ""; typed(event.target); } });
  stage.addEventListener("change", event => { const file = event.target instanceof HTMLInputElement && event.target.type === "file" ? event.target.files?.[0] : undefined; if (file) void takePicture(file); });
  stage.addEventListener("compositionend", event => ime.ended(event.timeStamp));
  stage.addEventListener("pointermove", event => { if (!still() && ["form", "voice", "keep", "end"].includes(act)) figure.lookAt(event.clientX, event.clientY); });
  const caretMoved = () => { const wide = document.activeElement?.closest<HTMLElement>(".meet [data-giant]"); if (wide) mirrorGiant(wide, true); };
  document.addEventListener("selectionchange", caretMoved);
  stage.addEventListener("keydown", event => {
    if (ime.isActive(event) || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as Element, turn = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key], radio = target.closest<HTMLElement>("[role=radio]");
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); return previous(); }
    // Enter goes on from anywhere but a control that does something of its own, once for each press.
    if (event.key === "Enter" && event.repeat) return event.preventDefault();
    if (event.key === "Enter" && !event.shiftKey && !target.closest(".meet-skip, .meet-under button, .meet-noted button, input[type=file], [role=radio][aria-checked=false]")) { event.preventDefault(); event.stopPropagation(); return void next(); }
    if (radio && turn) {
      event.preventDefault();
      const row = [...radio.closest("[role=radiogroup]")!.querySelectorAll<HTMLElement>("[role=radio]")], to = row[(row.indexOf(radio) + turn + row.length) % row.length]!;
      const [what, value] = (to.dataset.meet ?? to.dataset.look!).split(":") as [string, string]; choose(what, value); (to.isConnected ? to : null)?.focus({ preventScroll: true });
    }
  });

  function close() {
    if (closed) return;
    lastBox = figure.element.getBoundingClientRect(); hush(); closed = true; asked?.abort();
    document.removeEventListener("selectionchange", caretMoved); beneath.forEach(node => { node.inert = false; });
    if (still()) return stage.remove();
    stage.style.pointerEvents = "none"; stage.inert = true;
    stage.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 520, easing: EASE, fill: "forwards" }).onfinish = () => stage.remove();
  }

  if (act === "name") play("name"); else { figure.element.hidden = false; play(act, { again: true }); }
  return { close };
}
