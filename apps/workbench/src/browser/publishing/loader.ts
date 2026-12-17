import type { PublishingClient } from "./entry.js";

declare global {
  var molisWorkPublishing: PublishingClient | undefined;
}

let loading: Promise<PublishingClient> | null = null;
/** The publish window, where something went, and the page a project reads a version on: one program, fetched the first time any of them opens. */
export function loadPublishing(): Promise<PublishingClient> {
  return (loading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "/assets/molis-work-publishing.js";
    script.onload = () => resolve(globalThis.molisWorkPublishing!);
    script.onerror = () => {
      script.remove();
      loading = null;
      reject(new Error("Publishing program did not load"));
    };
    document.head.append(script);
  }));
}
