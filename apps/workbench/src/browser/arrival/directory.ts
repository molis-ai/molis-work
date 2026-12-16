export const PERSONAL = "personal";
export const $ = <E extends HTMLElement = HTMLElement>(selector: string, scope: ParentNode = document) => scope.querySelector<E>(selector)!;
export const $$ = (selector: string, scope: ParentNode = document) => [...scope.querySelectorAll<HTMLElement>(selector)];
export const storage = {
  session: {
    get(key: string) {
      try {
        return sessionStorage.getItem(key);
      } catch {
        return null;
      }
    },
    set(key: string, value: string) {
      try {
        sessionStorage.setItem(key, value);
      } catch {
        /* per-viewer convenience only */
      }
    },
  },
  local: {
    get(key: string) {
      try {
        return localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    set(key: string, value: string) {
      try {
        localStorage.setItem(key, value);
      } catch {
        /* per-viewer convenience only */
      }
    },
  },
};
