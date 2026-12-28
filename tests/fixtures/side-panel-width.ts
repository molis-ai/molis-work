/** Give the side panel a user-selected width. The default follows the tools, so a fixed window alone no longer
 * puts the document or conversation in the narrow layout under test. */
export const widenSidePanel = `(() => {
  const divider = document.querySelector('.side-panel-divider');
  if (!divider?.checkVisibility()) throw Error('Expected an open side column');
  const width = () => Number(divider.getAttribute('aria-valuenow'));
  while (width() < 300) {
    const before = width();
    divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', cancelable: true }));
    if (!(width() > before)) throw Error('The side divider did not widen its column at ' + before);
  }
  return width();
})()`;
