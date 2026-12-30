/** One in-flight or loaded client per caller. A failed fetch or init leaves the next attempt free to retry. */
export function createClientLoader<T>(src: string, client: () => T, _failure?: string): () => Promise<T> {
  let loading: Promise<T> | undefined;
  const loadError = () => new Error(globalThis.t?.text("common.error.unavailable") ?? "");
  return () => loading ??= new Promise<T>((resolve, reject) => {
    const script = document.createElement("script");
    const fail = () => {
      script.remove();
      loading = undefined;
      reject(loadError());
    };
    script.src = src;
    script.onload = () => {
      try {
        const loaded = client();
        if (loaded == null) {
          fail();
          return;
        }
        resolve(loaded);
      } catch {
        fail();
      }
    };
    script.onerror = fail;
    document.head.append(script);
  });
}
