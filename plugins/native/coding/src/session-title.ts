import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

export const DEFAULT_SESSION_TITLE = "新编码会话";

/** A session title for a reader: the stored untitled marker becomes a word of the read's language; storage keeps the marker. */
export const sessionTitleFor = (title: string): string => title === DEFAULT_SESSION_TITLE ? uiText.text("coding.session.new-title") : title || uiText.text("coding.session.untitled");
