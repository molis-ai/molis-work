// STATE_RING_CLIENT_SCRIPT mounts bare SVGs in these documents. Its observer draws
// the initial state and subsequent updates before paint, including in reduced motion.
export function ringDrawing() {
  return { attribute: "", content: "" };
}
