/**
 * Where Coding's composer keeps each part. Since one input (specs/unified-input-voice §10.3–10.4, O2–O3) Coding draws no box of
 * its own: a session on show is the receiver of the workbench bar's one input, so these selectors are the bar's and every script
 * built from them runs in the TOP document (the workbench, `owner`/`browser`), never in the Coding frame. The box, send, stop and
 * pause are the composer's; what Coding stands over the box carries its id (`codingControl`); what sets the next round is a ＋ command,
 * found by its `/word`. The model, its effort and switching a live round are rows of 「本轮设置」 in the Coding FRAME (screen-polish §6.7,
 * POLISH-28): `CODING_MODEL` and its neighbours below, chosen with `codingSetting`.
 */
export const CODING_COMPOSER = "[data-assistant-island] [data-assistant-composer]";
export const CODING_BOX = `${CODING_COMPOSER} .mw-composer__input`;
export const CODING_SEND = `${CODING_COMPOSER} [data-composer-send]`;
export const CODING_STOP = `${CODING_COMPOSER} [data-composer-stop]`;
export const CODING_PAUSE = `${CODING_COMPOSER} [data-composer-pause]`;
/** The composer's status line (what a send is doing, why it waits, what failed). */
export const CODING_COMPOSER_STATUS = `${CODING_COMPOSER} .mw-composer__status`;
/** True (top document) once a Coding session on show has taken the bar: before that the box is the Assistant's. */
export const CODING_TAKEN = "(document.querySelector('[data-assistant-island]')?.dataset.receiver === 'page' && globalThis.molisBarReceivers?.front()?.options.entry === 'session')";
/** True (top document) once the bar is Coding's and its box and ＋ button take input (the session's first read landed). */
export const CODING_OPEN = `(${CODING_TAKEN} && !document.querySelector(${JSON.stringify(CODING_BOX)}).disabled && !document.querySelector(${JSON.stringify(`${CODING_COMPOSER} [data-composer-add]`)}).disabled)`;
/** True (top document) once the send button is enabled and the composer's rest ↔ rows settle animation has finished. */
export const CODING_SEND_READY = `(!document.querySelector(${JSON.stringify(CODING_SEND)})?.disabled && !document.querySelector(${JSON.stringify(`${CODING_COMPOSER} .mw-composer__box`)})?.hasAttribute('data-settling') && !(document.querySelector(${JSON.stringify(`${CODING_COMPOSER} .mw-composer__end`)})?.getAnimations().some(a => a.playState === 'running')))`;

/** What Coding stands over the box: the folder (`folder`, before a conversation has begun) and whether the round only looks (`look-only`). */
export const codingControl = (id: "folder" | "look-only") => `${CODING_COMPOSER} [data-composer-control="${id}"]`;
/** True (top document) once the switch says that the round only looks. */
export const CODING_ONLY_LOOKS = `document.querySelector(${JSON.stringify(codingControl("look-only"))})?.getAttribute('aria-pressed') === 'true'`;
/** A script (top document) that presses the switch when it stands the other way. */
export const codingLookOnly = (on: boolean) => `(()=>{if((${CODING_ONLY_LOOKS})!==${on})document.querySelector(${JSON.stringify(codingControl("look-only"))}).click();})()`;

/** A script (top document) that waits for ＋ to be enabled (if the session's first read is still landing), opens it and presses `/slash` (`materials`, `character`, `actions`…). */
export const codingAdd = (slash: string) => `(async()=>{const deadline=Date.now()+12000;
  for(;;){
    const shell=document.querySelector(${JSON.stringify(CODING_COMPOSER)}),add=shell?.querySelector('[data-composer-add]');
    if(shell&&add&&!add.disabled){
      if(!shell.querySelector('[data-compose-menu]:not([hidden]) [data-composer-command]'))add.click();
      const row=[...shell.querySelectorAll('[data-composer-command]')].find(node=>node.querySelector('kbd, .mw-menu__shortcut')?.textContent.trim()===${JSON.stringify("/" + slash)}||node.textContent.includes(${JSON.stringify("/" + slash)}));
      if(row){row.click();return;}
    }
    if(Date.now()>=deadline)throw Error('no ＋ command /${slash}');
    await new Promise(resolve=>setTimeout(resolve,25));
  }})()`;

/** A script (top document) that chooses how the next words reach the running round: opens the ▾ menu and picks `mode`. */
export const codingDeliver = (mode: "next-boundary" | "interrupt" | "after-run") => `(()=>{const shell=document.querySelector(${JSON.stringify(CODING_COMPOSER)});
  shell.querySelector('[data-compose-menu-toggle]').click();const item=shell.querySelector('[data-composer-delivery=${JSON.stringify(mode)}]');
  if(!item||item.disabled)throw Error('delivery ${mode} not offered');item.click();})()`;

/** A script (top document) that writes into the box the way typing does: the value, then the input event the composer listens to. */
export const codingType = (text: string) => `(()=>{const node=document.querySelector(${JSON.stringify(CODING_BOX)});node.value=${JSON.stringify(text)};
  node.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:${JSON.stringify(text.slice(-1))}}));})()`;

/** 「本轮设置」's rows (FRAME document): the model's choice, its effort, and the button that switches a live round. */
export const CODING_MODEL = "[data-coding-workbench] [data-coding-round-model] [data-coding-model]";
export const CODING_EFFORT = "[data-coding-workbench] [data-coding-round-model] [data-coding-effort]";
export const CODING_MODEL_SWITCH = "[data-coding-workbench] [data-coding-round-model] [data-coding-model-switch]";
/** True (FRAME document) once the model's choice is drawn with what the catalog lists. */
export const CODING_MODELS_LISTED = `(document.querySelector(${JSON.stringify(CODING_MODEL)})?.options.length >= 1)`;
/** A script (FRAME document) that chooses in one of 「本轮设置」's selects as the person does: the value, then the change the page hears. */
export const codingSetting = (selector: string, value: string) => `(()=>{const node=document.querySelector(${JSON.stringify(selector)});node.value=${JSON.stringify(value)};node.dispatchEvent(new Event('change',{bubbles:true}));})()`;

/** The id of the conversation on show (FRAME document); "" on the front page. */
export const CODING_ON_SHOW = `(JSON.parse(document.querySelector('[data-coding-workbench]')?.getAttribute('data-assistant-context') || '{}').object?.id ?? '')`;
/** A script (FRAME document) that puts a conversation on show as its tab does when it is chosen; with none, the front page. */
export const codingSelect = (id = "") => `document.querySelector('[data-coding-workbench]').dispatchEvent(new CustomEvent('molis-work:select-item',{detail:{itemId:${JSON.stringify(id)}}}))`;
