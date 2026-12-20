import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { EditorView } from "prosemirror-view";
import type { UiSideContext, UiPageMessages } from "@molis-ai/molis-work-contracts/platform/ui";
import type { CommentCommandResult } from "./comment-browser-types.js";
import { PAGES_PLUGIN_ID } from "./contract.js";
import { focusComment, commentBlock } from "./editor-comments.js";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { firstCharacters } from "./browser/dom.js";
interface CommentEditorState {
  messages: UiPageMessages;
  readonly selected: { id: string; version: number }|null;
  readonly editor: {view: EditorView}|null;
  readonly unshowable: boolean; readonly dirty: boolean;
  workbench: HTMLElement; persistCurrent(): Promise<unknown>; showFailure(error: unknown): void; translate(value: string): string;
}
interface CommentCommand {
  context?: UiSideContext; command?: {request_id: string; kind: string; mark_id: string; index: number; version: number; note: string};
}
interface CommentAnswer {
  type: "molis:side-context-result"; object_id: string; request_id: string; text?: string; version?: number; found?: boolean; opened?: boolean; saved?: boolean; error?: string;
  callId?: string; recovery?: string | null;
  notes?: CommentCommandResult["notes"];
}
/** The editor owns notes and anchors. The side view only requests operations on the currently bound document. */
export function bindComments(state: CommentEditorState): (markId: string|null) => Promise<void> {
  const { workbench, persistCurrent, showFailure }=state;
  const commentOpen = async (markId: string|null) => {
    if (!state.selected || !state.editor || state.unshowable) return;
    const id = state.selected.id;
    try {
      if (state.dirty) await persistCurrent();
      if (state.selected?.id !== id) return;
      const excerpts: string[] = [];
      if (markId) state.editor.view.state.doc.descendants(node => { if (node.isText && node.marks.some(mark => mark.type.name === 'comment' && mark.attrs.id === markId)) excerpts.push(node.text ?? ""); });
      const detail = { tab: `plugin:${PAGES_PLUGIN_ID}/comments`, target: { open_id: crypto.randomUUID(), page_id: id, mark_id: markId || null, excerpt: excerpts.join('') } };
      state.messages.send({ type: 'molis:side-open', ...detail });
    } catch (error) { showFailure(error); }
  };
  workbench.querySelector('[data-pages-comments-open]')?.addEventListener('click', () => { void commentOpen(null); });
  const commentsCommand = async (message: CommentCommand) => {
    const context = message.context, command = message.command;
    if (!state.selected || !state.editor || state.unshowable || context?.plugin_id !== '94020ba8-1177-4976-a21a-f2ee58b702e2' || context.object_ref?.id !== state.selected.id || !command?.request_id) return;
    const answer: CommentAnswer = { type: 'molis:side-context-result', object_id: state.selected.id, request_id: command.request_id };
    try {
      if (command.kind === 'draft') {
        answer.text = state.editor.view.state.doc.textBetween(0, state.editor.view.state.doc.content.size, '\n\n');
        answer.version = state.selected.version;
      } else if (command.kind === 'notes') {
        const notes: NonNullable<CommentAnswer["notes"]> = [];
        state.editor.view.state.doc.forEach((node, _pos, index) => {
          if (String(node.attrs.note || '').trim()) notes.push({
            blockId: node.attrs.id, index, text: firstCharacters(node.textContent, 100), note: String(node.attrs.note),
          });
        });
        answer.notes = notes; answer.version = state.selected.version;
      } else if (command.kind === 'focus-mark') {
        answer.found = focusComment(state.editor, command.mark_id);
        if(!answer.found) throw new Error(uiText.text('pages.comments.detached'));
      } else if (command.kind === 'discuss-note') {
        if (state.dirty || state.selected.version !== command.version) throw new Error(uiText.text('pages.comments.doc-changed'));
        const markId = commentBlock(state.editor, command.index);
        if (!markId) throw new Error(uiText.text('pages.comments.pick-text'));
        await commentOpen(markId);answer.opened = true;
      } else if (command.kind === 'save-note') {
        if (state.dirty || state.selected.version !== command.version) throw new Error(uiText.text('pages.comments.doc-changed'));
        const node = state.editor.view.state.doc.maybeChild(command.index);
        if (!node || !('note' in node.attrs) || typeof command.note !== 'string') throw new Error(uiText.text('pages.error.request'));
        let pos = 0; for (let i=0;i<command.index;i++) pos += state.editor.view.state.doc.child(i).nodeSize;
        state.editor.view.dispatch(state.editor.view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, note: command.note.trim() }));
        await persistCurrent(); answer.saved = true;
      } else return;
    } catch (error) {
      // The side view receives only display words, the diagnostic ID and the named action.
      answer.error = molisWorkRequest.text(error, uiText.text("pages.error.request"));
      const id = (error as { callId?: unknown } | null)?.callId;
      if (typeof id === "string") answer.callId = id;
      answer.recovery = stepOf(error);
    }
    state.messages.send({ ...answer });
  };
  state.messages.listen(message => {
    if (message.type === 'molis:side-context-command') void commentsCommand(message as CommentCommand);
  });
  return commentOpen;
}
