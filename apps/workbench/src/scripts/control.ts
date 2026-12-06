import { subscribeShellEvents } from "../browser/shell-event-stream.js";
import { UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { PERSONAL_ACCOUNT_CLIENT_SCRIPT } from "./personal-account.js";

// Compose the shared request client with account/space isolation for every workbench page.
export const CONTROL_CLIENT_SCRIPT = UI_REQUEST_CLIENT_SCRIPT + PERSONAL_ACCOUNT_CLIENT_SCRIPT + `\n;globalThis.molisWorkSubscribeShellEvents = (${subscribeShellEvents.toString()});
// Readers share the shell's leader-elected stream and only fetch their own authorized projection.
;globalThis.molisWorkObserveSync=(()=>{
  const readers=new Set();
  let stream,lost=false,lastWake=-Infinity;
  const update=()=>{
    if(document.hidden)return;
    for(const reader of readers){
      if(!reader.connected()){readers.delete(reader);continue;}
      reader.refresh();
    }
    if(!readers.size){stream?.close();stream=undefined;}
  };
  const wake=reason=>{
    if((document.hidden&&reason!=='resume')||!navigator.onLine||!readers.size)return;
    if(performance.now()-lastWake<5000&&reason!=='online')return;
    update();
    if(![...readers].some(reader=>reader.active()))return;
    lastWake=performance.now();
    void molisWorkRequest('/api/sync/wake',{method:'POST',body:{reason}}).catch(()=>{});
  };
  globalThis.molisWorkWakeSync=wake;
  addEventListener('focus',()=>wake('focus'));
  addEventListener('online',()=>wake('online'));
  addEventListener('pageshow',event=>{if(event.persisted)wake('resume');});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)wake('resume');});
  addEventListener('pagehide',event=>{if(!event.persisted){readers.clear();stream?.close();stream=undefined;}});
  return reader=>{
    readers.add(reader);
    stream??=globalThis.molisWorkSubscribeShellEvents({
      frame(frame){if(frame.kind==='sync.status'||frame.kind==='reset')update();},
      status(status){if(status==='lost')lost=true;else if(status==='open'&&lost){lost=false;update();}}
    });
    return ()=>readers.delete(reader);
  };
})();`;

/**
 * The update page's only program: the button that records the update notice as seen. The first-run and new-project
 * journey is `context-onboarding.ts`.
 */
export const ONBOARDING_DISMISS_CLIENT_SCRIPT = `
  (() => {
    const readText = globalThis.t.text;
    const globalError = document.querySelector("[data-onboarding-error]");
    const dismissButtons = [...document.querySelectorAll("[data-onboarding-dismiss]")];
    const setGlobalError = (message) => {
      if (!globalError) return;
      if(message && typeof message === "object") molisWorkRequest.show(globalError,message); else globalError.textContent = message || "";
      globalError.hidden = !globalError.textContent;
    };
    const dismiss = async (kind) => {
      const mode = document.body.dataset.onboardingMode || "update";
      const returnHref = new URLSearchParams(location.search).get("desktop") === "1"
        || document.body.dataset.nativeDesktop === "true" ? "/?desktop=1" : "/";
      if (mode === "new_project") {
        location.assign(returnHref);
        return;
      }
      dismissButtons.forEach((button) => { button.disabled = true; });
      setGlobalError("");
      try {
        await molisWorkRequest("/api/onboarding/dismiss", {body:{kind,user_confirmed:true},fallback:globalThis.t.text("workbench.control.could-not-save-onboarding-progress")});
        location.assign(returnHref);
      } catch (error) {
        setGlobalError(error);
        dismissButtons.forEach((button) => { button.disabled = false; });
      }
    };
    dismissButtons.forEach((button) => button.addEventListener("click", () => void dismiss(button.dataset.onboardingDismiss || "first_run")));
  })();
`;
