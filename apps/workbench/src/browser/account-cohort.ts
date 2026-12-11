import { accountEventStream } from './account-event-stream.js';
import { accountTransition } from './account-transition.js';
export interface AccountPreparation {id: string; ownerPageId: string; intent: 'switch' | 'logout'; ready: boolean}

/** Host supplies the participant set and existing lease. This channel only prepares this page and reports its acknowledgement. */
export function accountCohort(prepare: (signal: AbortSignal, intent: AccountPreparation['intent']) => Promise<boolean>, revoked: () => void, failure: (error: unknown) => void) {
  const pageId: string = crypto.randomUUID();
  const transition = accountTransition();
  let current: AccountPreparation | null = null, preparing: string | null = null, revision = 0;
  let cancellation: Promise<void> | null = null;
  let preparationAbort: AbortController | null = null;
  // The preparation whose own wait (its saves, then its person answering the page's dialog) is running here.
  let ownWait: string | null = null;
  let waiting: {id: string; resolve(value: string): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> | undefined} | null = null;
  const request = (action: string, id?: string, intent?: string) => molisWorkRequest<AccountPreparation | {preparation: null}>(
    '/api/personal/prepare?' + new URLSearchParams({action,page:pageId,...(id?{id}:{}),...(intent?{intent}:{})}), {method:'POST',body:{}});
  // The 30 seconds are for the other windows to answer (the Host's participant set); see observe for this page's own wait.
  const unanswered = (reject: (error: Error) => void) => setTimeout(() => {reject(new Error(globalThis.t.text('workbench.personal-account.window-not-responding')));void cancel().catch(failure);},30000);
  const rejectWaiting = () => {
    if (waiting) {clearTimeout(waiting.timer); waiting.reject(new Error(globalThis.t.text('workbench.personal-account.cancelled'))); waiting = null;}
  };
  const resume = () => {
    preparationAbort?.abort(); preparationAbort = null;
    current = null; preparing = null; revision++; rejectWaiting(); transition.resume();
  };
  const cancel = (): Promise<void> => {
    if (cancellation) return cancellation;
    const id = current?.id; rejectWaiting();
    cancellation = (async () => {
      if(id) await request('cancel',id);
      // A failed request cannot prove that the Host cancelled its OAuth attempt.
      if (!id || current?.id === id) resume();
    })().finally(() => {cancellation = null;});
    return cancellation;
  };
  const observe = (value: AccountPreparation | null | undefined) => {
    if (!value) {if (value === null && current) resume(); return;}
    if (current?.id !== value.id) preparationAbort?.abort();
    revision++;
    current = value;
    if (value.ready && waiting?.id === value.id) {clearTimeout(waiting.timer); waiting.resolve(value.id); waiting = null;}
    if (preparing === value.id) return;
    preparing = value.id;
    const controller = preparationAbort = new AbortController();
    void (async () => {
      try {
        ownWait = value.id;
        const ready = await prepare(controller.signal, value.intent).finally(() => {if (ownWait === value.id) ownWait = null;});
        if (!ready) {if (current?.id === value.id)await cancel();return;}
        if (controller.signal.aborted || current?.id !== value.id) return;
        // This page's own wait (its views' saves up to the deadline, then its person reading the dialog) is no other window failing
        // to answer: the 30 seconds wait for it (begin starts none while it runs) and start again once it is done.
        if (waiting?.id === value.id) {clearTimeout(waiting.timer); waiting.timer = unanswered(waiting.reject);}
        const acknowledgedRevision = revision;
        const answer = await request('ack',value.id);
        if (current?.id === value.id && revision === acknowledgedRevision && 'id' in answer) observe(answer);
      } catch(error) {if (controller.signal.aborted || current?.id !== value.id)return;try {await cancel();} catch { /* The failure below keeps the preparation visibly unsuccessful. */ } failure(error);}
    })();
  };
  const events = accountEventStream(pageId, value => {
    if (value.type === 'cancelled') { resume(); return; }
    observe(value.preparation);
  }, () => { if (current) void cancel().catch(failure); }, () => { resume(); revoked(); });
  let registrationRequested = false;
  const connect = (binding?: string) => events.connect(binding);
  const detach = transition.changed(() => { if (current) void cancel().catch(failure); });
  return {pageId,connect,observe,cancel,
    registerStatus(query: URLSearchParams) {
      // The Host can register this document before its status reply (and SSE binding) reaches the browser.
      registrationRequested = true;
      query.set('page', pageId);
    },
    get revision() { return revision; },
    async begin(intent: 'switch' | 'logout'): Promise<string | null> {
      if(cancellation)await cancellation;
      connect();
      const startedRevision = revision;
      const answer = await request('start',undefined,intent).catch(error => {if (revision === startedRevision) throw error;return null;});
      if (!answer || revision !== startedRevision && (!('id' in answer) || current?.id !== answer.id)) return null;
      if (!('id' in answer)) throw new Error(globalThis.t.text('workbench.personal-account.preparation-incomplete'));
      if (current?.id !== answer.id) observe(answer);
      if (current?.id === answer.id && current.ready) return answer.id;
      return new Promise<string>((resolve,reject) => { waiting = {id:answer.id,resolve,reject,timer:ownWait === answer.id ? undefined : unanswered(reject)}; });
    },
    close() {
      preparationAbort?.abort(); preparationAbort = null;
      events.close();detach();
      if (!registrationRequested) return;
      void molisWorkRequest('/api/personal/prepare?' + new URLSearchParams({action:'leave',page:pageId}),{method:'POST',body:{},keepalive:true})
        .catch(() => { /* An unconfirmed departure remains a missing participant and cancels a later preparation. */ });
    },
  };
}
