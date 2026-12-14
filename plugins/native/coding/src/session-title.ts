import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/** What a session's title is shown from: the stored title, whether it is untitled, and whether it was made for a delegation. */
export interface SessionTitleSource { readonly title?: string | null; readonly untitled?: boolean; readonly delegated?: boolean }

/**
 * A session title for a reader, the one rule the server and the page share: an untitled session renders its localized
 * placeholder (`coding.session.new-title`), and a session made for a delegation carries the delegation mark beside its title.
 * Storage keeps `untitled: true` with an empty `title` rather than a localized string; the label and delegation mark are drawn
 * here at display time.
 */
export const sessionTitleText = (session: SessionTitleSource | null | undefined, untitled: string): string => {
  const title = session?.untitled ? uiText.text("coding.session.new-title") : session?.title || untitled;
  return session?.delegated && title ? uiText.text("coding.session.delegated-title", { title }) : title;
};

/** A session title for a reader on the server: a session with no title at all reads as untitled. */
export const sessionTitleFor = (session: SessionTitleSource): string => {
  const title = session.untitled ? uiText.text("coding.session.new-title") : session.title || uiText.text("coding.session.untitled");
  return session.delegated && title ? uiText.text("coding.session.delegated-title", { title }) : title;
};
