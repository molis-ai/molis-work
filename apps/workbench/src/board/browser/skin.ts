try {
  if (sessionStorage.getItem("mw-board-skin") === "workbench") delete document.body.dataset.uiSkin;
} catch {
  /* The catalog keeps its default skin. */
}
