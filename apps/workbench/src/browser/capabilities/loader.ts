declare global {
  var molisWorkLoadCapabilities: () => Promise<void>;
}
globalThis.molisWorkLoadCapabilities ??= (() => {
  let loading: Promise<void> | undefined;
  return () =>
    (loading ||= new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/assets/molis-work-capabilities.js";
      script.onload = () => resolve();
      script.onerror = () => {
        loading = undefined;
        script.remove();
        reject(new Error(globalThis.t.text("workbench.settings-directory.try-again-moment")));
      };
      document.head.append(script);
    }));
})();

export {};
