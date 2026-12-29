// All four same-origin specimens use the board's preview choice, including frames opened lazily.
const boardHost = window.frameElement?.closest(".mw-catalog-page");
if (boardHost) {
  const sync = () => {
    const scope = boardHost.getAttribute("data-ui-skin");
    if (scope) document.body.dataset.uiSkin = scope;
    else delete document.body.dataset.uiSkin;
  };
  sync();
  const changes = new MutationObserver(sync);
  changes.observe(boardHost, { attributes: true, attributeFilter: ["data-ui-skin"] });
  window.addEventListener("pagehide", event => { if (!event.persisted) changes.disconnect(); });
} else {
  try {
    if (sessionStorage.getItem("mw-board-skin") === "workbench") delete document.body.dataset.uiSkin;
  } catch {
    /* The catalog keeps its default skin. */
  }
}
