import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { EditorView } from "prosemirror-view";
import type { UiPageMessages, UiSideContext } from "@molis-ai/molis-work-contracts/platform/ui";
import type { CommentCommandResult } from "./comment-side-client.js";
import { PAGES_PLUGIN_ID } from "./contract.js";
import type { PagesRecord } from "./contract.js";
import { commentBlock, focusComment } from "./editor-ui.js";
import { pagesRangeText } from "./focus.js";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { firstCharacters } from "./browser/dom.js";

interface CommentEditorState {
  messages: UiPageMessages;
  readonly selected: Pick<PagesRecord, 'id' | 'version' | 'body'> | null;
  readonly editor: {view: EditorView}|null;
  readonly unshowable: boolean; readonly dirty: boolean;
  workbench: HTMLElement; persistCurrent(): Promise<unknown>; showFailure(error: unknown): void; translate(value: string): string;
}
interface CommentCommand {
  context?: UiSideContext; command?: {request_id: string; kind: string; mark_id: string; blockId: string; index: number; version: number; note: string; draftBlocks?: string[]};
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
      if (state.selected?.id !== id || state.unshowable || !state.editor) return;
      const excerpts: string[] = [];
      if (markId) state.editor.view.state.doc.descendants(node => { if (node.isText && node.marks.some(mark => mark.type.name === 'comment' && mark.attrs.id === markId)) excerpts.push(node.text ?? ""); });
      const detail = { tab: `plugin:${PAGES_PLUGIN_ID}/comments`, target: { open_id: crypto.randomUUID(), page_id: id, mark_id: markId || null, excerpt: excerpts.join('') } };
      state.messages.send({ type: 'molis:side-open', ...detail });
    } catch (error) { if (state.selected?.id === id) showFailure(error); }
  };
  workbench.querySelector('[data-pages-comments-open]')?.addEventListener('click', () => { void commentOpen(null); });
  const commentsCommand = async (message: CommentCommand) => {
    const context = message.context, command = message.command;
    if (!state.selected || !state.editor || state.unshowable || context?.plugin_id !== PAGES_PLUGIN_ID || context.object_ref?.kind !== 'pages_document' || context.object_ref.id !== state.selected.id || !command?.request_id) return;
    const answer: CommentAnswer = { type: 'molis:side-context-result', object_id: state.selected.id, request_id: command.request_id };
    try {
      if (command.kind === 'draft') {
        const { doc } = state.editor.view.state;
        answer.text = pagesRangeText(doc, 0, doc.content.size, '\n\n');
        answer.version = state.selected.version;
      } else if (command.kind === 'notes') {
        const notes: NonNullable<CommentAnswer["notes"]> = [];
        const drafts = new Set(command.draftBlocks);
        state.editor.view.state.doc.forEach((node, _pos, index) => {
          const note = String(node.attrs.note || '');
          if (note.trim() || drafts.has(node.attrs.id)) notes.push({
            blockId: node.attrs.id, index, text: firstCharacters(node.textContent, 100), note,
          });
        });
        answer.notes = notes; answer.version = state.selected.version;
      } else if (command.kind === 'focus-mark') {
        answer.found = focusComment(state.editor, command.mark_id);
        if(!answer.found) throw new Error(uiText.text('pages.comments.detached'));
      } else if (command.kind === 'discuss-note' || command.kind === 'save-note') {
        const { view } = state.editor;
        const node = view.state.doc.maybeChild(command.index);
        if (state.dirty || state.selected.version !== command.version || !node || !command.blockId || node.attrs.id !== command.blockId) {
          throw new Error(uiText.text('pages.comments.doc-changed'));
        }
        if (command.kind === 'discuss-note') {
          const markId = commentBlock(state.editor, command.index);
          if (!markId) throw new Error(uiText.text(view.editable ? 'pages.comments.pick-text' : 'pages.realtime.read-only'));
          await commentOpen(markId);
          answer.opened = true;
        } else {
          if (!view.editable) throw new Error(uiText.text('pages.realtime.read-only'));
          if (!('note' in node.attrs) || typeof command.note !== 'string') throw new Error(uiText.text('pages.error.request'));
          const note = command.note.trim();
          const pos = view.state.doc.resolve(0).posAtIndex(command.index);
          view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, note }));
          await persistCurrent();
          // A room can become read-only during a save. Confirm the stored block, even if a concurrent edit moved it.
          if (state.selected?.id !== answer.object_id || !state.selected.body.content?.some(block => {
            const attrs = (block as { attrs?: { id?: string; note?: string } } | null)?.attrs;
            return attrs?.id === command.blockId && (attrs.note ?? '') === note;
          })) throw new Error(uiText.text('pages.comments.doc-changed'));
          answer.saved = true;
        }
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
