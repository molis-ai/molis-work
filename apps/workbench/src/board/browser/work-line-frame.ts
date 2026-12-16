/** The 事项线 frame's program (board/work-line-page.ts): its specimens answer a press in place, and the line and the task panel are laid out by the product's own code. */
import { installWorkLineGallery } from "./work-line-gallery.js";
import { installWorkLineLayout } from "../../browser/work-line-layout.js";

const board = document.querySelector<HTMLElement>("[data-wl-board]");
if (board) {
  installWorkLineGallery(board);
  installWorkLineLayout(board);
}
