/** The same marker reaches the page through the packaged client and the built-in renderer. */
export default function showNotes(host: { root: { textContent: string } }) {
  host.root.textContent = "Probe notebook";
}
