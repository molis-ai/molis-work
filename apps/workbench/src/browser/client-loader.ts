/** One in-flight or loaded client per caller. A failed fetch leaves the next attempt free to retry. */
export function createClientLoader<T>(src: string, client: () => T, failure: string): () => Promise<T> {
  let loading: Promise<T> | undefined;
  return () => loading ??= new Promise<T>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.onload = () => resolve(client());
    script.onerror = () => {
      script.remove();
      loading = undefined;
      reject(new Error(failure));
    };
    document.head.append(script);
  });
}
