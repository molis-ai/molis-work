import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

export const DEFAULT_SESSION_TITLE = "新编码会话";

/** What a session's title is shown from: the stored title, and whether the session was made for a delegation. */
export interface SessionTitleSource { readonly title?: string | null; readonly untitled?: boolean; readonly delegated?: boolean }

/**
 * A session title for a reader, the one rule the server and the page share: the stored untitled marker becomes a word of the
 * read's language, and a session made for a delegation carries the delegation mark beside its title. Storage keeps the marker
 * and the name exactly as given; the mark is drawn here, never written into the title.
 */
export const sessionTitleText = (session: SessionTitleSource | null | undefined, untitled: string): string => {
  const title = session?.untitled ? uiText.text("coding.session.new-title") : session?.title || untitled;
  return session?.delegated && title ? uiText.text("coding.session.delegated-title", { title }) : title;
};

/** A session title for a reader on the server: a session with no title at all reads as untitled. */
export const sessionTitleFor = (session: SessionTitleSource): string => sessionTitleText(session, uiText.text("coding.session.untitled"));
