import { createCodingTimeline, type CodingChangeTally } from "../timeline.js";
import { codingTimelineWords } from "../timeline-words.js";
import { createCodingTurnChanges } from "../turn-changes-client.js";

export function codingTranscript({ readText, changeTally }: {
  readText: Parameters<typeof codingTimelineWords>[0]; changeTally?: CodingChangeTally;
}) {
  const timeline = createCodingTimeline(codingTimelineWords(readText), changeTally);
  return { timeline, turnChanges: createCodingTurnChanges(readText) };
}
