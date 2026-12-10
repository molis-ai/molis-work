/**
 * YouTube public-channel Atom feeds, read as RSS (第 44B 批: the former youtube integration package folded into rss).
 *
 * Channel IDs are product identifiers, not credentials. Inbox Source rows may
 * store them in plaintext; Activity / Run ledgers must not.
 */
import { defineErrorCodes, type ActionError } from "@molis-ai/molis-work-contracts/platform/actions";

export const YOUTUBE_CHANNEL_DEFINITION_ID = "youtube-channel";

/** What a YouTube channel is refused for: not a UC… channel id or a public channel address. */
export const youtubeErrors = defineErrorCodes("youtube", {
  channel_invalid: "invalid",
});
export const YOUTUBE_PUBLIC_FEED_HOST = "www.youtube.com";
export const YOUTUBE_PUBLIC_FEED_PATH = "/feeds/videos.xml";

const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{22}$/u;

/**
 * The channel id a public-channel pull fetches, read from what the person typed (a UC… id, or a /channel/ or feed address on
 * youtube.com only: C-04 SSRF host allowlist). It is the fetch form, never the person's text: the owner keeps the typed value beside it.
 */
export function normalizeYouTubeChannelId(value: string | undefined): string {
  const input = value?.trim() ?? "";
  let channelId = input;
  if (/^https?:\/\//iu.test(input)) {
    let url: URL;
    try {
      url = new URL(input);
    } catch {
      throw invalidYouTubeChannel();
    }
    if (
      url.protocol !== "https:" ||
      !["youtube.com", "www.youtube.com"].includes(url.hostname.toLowerCase()) ||
      url.username ||
      url.password ||
      url.port
    ) {
      throw invalidYouTubeChannel();
    }
    const pathMatch = /^\/channel\/(UC[A-Za-z0-9_-]{22})\/?$/u.exec(
      url.pathname,
    );
    if (pathMatch?.[1]) {
      channelId = pathMatch[1];
    } else {
      const fromFeed = channelIdFromPublicFeedUrl(url);
      if (!fromFeed) throw invalidYouTubeChannel();
      channelId = fromFeed;
    }
  }
  if (!CHANNEL_ID_RE.test(channelId)) {
    throw invalidYouTubeChannel();
  }
  return channelId;
}

export function youtubeChannelFeedUrl(channelId: string): string {
  return `https://${YOUTUBE_PUBLIC_FEED_HOST}${YOUTUBE_PUBLIC_FEED_PATH}?channel_id=${channelId}`;
}

export function isYouTubePublicFeedUrl(value: string): boolean {
  try {
    return channelIdFromPublicFeedUrl(new URL(value)) !== null;
  } catch {
    return false;
  }
}

function channelIdFromPublicFeedUrl(url: URL): string | null {
  if (
    url.protocol !== "https:" ||
    url.hostname.toLowerCase() !== YOUTUBE_PUBLIC_FEED_HOST ||
    url.pathname !== YOUTUBE_PUBLIC_FEED_PATH ||
    url.searchParams.size !== 1
  ) {
    return null;
  }
  const channelId = url.searchParams.get("channel_id") ?? "";
  return CHANNEL_ID_RE.test(channelId) ? channelId : null;
}

function invalidYouTubeChannel(): ActionError {
  return youtubeErrors.channel_invalid("YouTube channel must be a UC… channel id or a /channel/UC… URL");
}
