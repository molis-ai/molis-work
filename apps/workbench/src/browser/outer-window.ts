/**
 * The workbench's own window, from any page of the platform's inside it: a side view is a document of its own. What is drawn over the side view out there,
 * such as a toast with a plugin's own words, lies over whatever is drawn in here, a dialog too. `x` and `y`: where this page's corner stands out there.
 */
export function outerWindow(): { readonly page: Document; readonly x: number; readonly y: number } {
  let view: Window = window, x = 0, y = 0;
  while (view.parent !== view && view.frameElement) {
    const frame = view.frameElement, box = frame.getBoundingClientRect();
    x += box.left + frame.clientLeft; y += box.top + frame.clientTop; view = view.parent;
  }
  return { page: view.document, x, y };
}
