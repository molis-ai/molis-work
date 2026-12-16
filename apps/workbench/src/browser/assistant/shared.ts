export const attr = (node: Element | null, key: string, value: string) => node?.setAttribute(key, value);
export const uuid = () => crypto.randomUUID();
export const emit = (event: Event) => document.dispatchEvent(event);
export const clip = (text: string, size: number) => text.length > size ? text.slice(0, size - 1) + "…" : text;
