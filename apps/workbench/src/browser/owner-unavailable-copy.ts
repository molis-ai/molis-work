/** The standalone recovery page carries its two copy labels without starting the shell or loading a language pack. */
document.addEventListener("click", event => {
  const button = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-copy-value]") : null;
  const id = button?.dataset.copyValue;
  if (!button || !id) return;
  const { copied, copyFailed } = document.body.dataset;
  void window.molisCopy?.(button, id, { done: copied, failed: copyFailed });
});
