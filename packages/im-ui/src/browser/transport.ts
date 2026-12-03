import { cloudDiscussion } from "./cloud.js";
import type { ApiError, BrowserStorage } from './types.js';
const localFailure = (word: string): ApiError => Object.assign(new Error(word), { word });

/** Same-origin HTTP transport shared by IM API calls and standalone language refreshes. */
export function imSameOriginRequest(path: string, init: RequestInit): Promise<Response> {
  return fetch(path, { credentials: 'same-origin', ...init });
}

/** HTTP, local-host bridge and connection lifecycle have no conversation state. */
export function createTransport(onUnauthorized: () => void) {
  const cloud=cloudDiscussion();
  const storage: BrowserStorage = {
    read<T>(key: string, fallback: T): T {
      try {
        return JSON.parse(localStorage.getItem(key) ?? 'null') as T ?? fallback;
      }
      catch {
        return fallback;
      }
    },
    write(key, value) {
      try {
        localStorage.setItem(key, JSON.stringify(value));
      }
      catch { /* Storage may be unavailable in a private browser. */ }
    },
  };
  async function api<T>(path: string, body?: unknown): Promise<T> {
    if(cloud.active())return cloud.call<T>(path,body===undefined?{}:{body});
    if (body && typeof body === "object" && "subjects" in body && Array.isArray(body.subjects) && body.subjects.length && window.molisDiscussionObjects) {
      try { return await window.molisDiscussionObjects.send<T>(path, body); }
      catch (cause) {
        const error = cause as ApiError;
        if (!error.status) error.uncertain = true;
        if (error.status === 401) onUnauthorized();
        throw error;
      }
    }
    let response: Response;
    try {
      response = await imSameOriginRequest('/im/api' + path, { method: body === undefined ? 'GET' : 'POST', headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    }
    catch {
      const error: ApiError = localFailure("im-ui.transport.unconfirmed");
      error.uncertain = true;
      throw error;
    }
    let value: T & {
      error?: string;
      code?: string;
    };
    try {
      value = await response.json();
    }
    catch {
      throw localFailure("im-ui.transport.unreadable");
    }
    if (!response.ok) {
      const error: ApiError = typeof value?.error === "string" && value.error
        ? new Error(value.error)
        : localFailure("im-ui.transport.try-again");
      error.code = typeof value?.code === "string" ? value.code : undefined;
      error.status = response.status;
      if (response.status === 401)
        onUnauthorized();
      throw error;
    }
    return value;
  }
  function connectProject(): Promise<void> {
    if(cloud.active())return Promise.resolve();
    return new Promise((resolve, reject) => {
      const requestId = crypto.randomUUID();
      const timer = setTimeout(() => { removeEventListener('message', done); reject(localFailure("im-ui.transport.workbench-unavailable")); }, 15000);
      const done = (event: MessageEvent) => {
        if (event.source !== parent || event.origin !== location.origin || event.data?.type !== 'molis:im-connected' || event.data.requestId !== requestId)
          return;
        clearTimeout(timer);
        removeEventListener('message', done);
        if (!event.data.error) { resolve(); return; }
        const error: ApiError = new Error(event.data.error);
        error.code = typeof event.data.code === "string" ? event.data.code : undefined;
        error.word = "im-ui.transport.workbench-unavailable";
        reject(error);
      };
      addEventListener('message', done);
      parent.postMessage({ type: 'molis:im-connect', requestId }, location.origin);
    });
  }
  function subscribe(path: string, callbacks: {
    update(): void;
    delivered(sent: { room: string; thread?: string; client: string }): void;
    revoked(): void;
    offline(): void;
  }): Pick<EventSource,"close"> {
    if(cloud.active())return cloud.subscribe(path,callbacks);
    const events = new EventSource('/im/api' + path + '/events');
    for (const type of ['ready', 'reset', 'change'])
      events.addEventListener(type, callbacks.update);
    events.onmessage = callbacks.update;
    events.onopen = callbacks.update;
    events.addEventListener('revoked', () => { events.close(); callbacks.revoked(); });
    events.onerror = callbacks.offline;
    return events;
  }
  return { api, storage, connectProject, subscribe, cloud };
}
