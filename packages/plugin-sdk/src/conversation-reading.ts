/** Reading one turn of a conversation, shared by the Assistant and Coding: what is said where, and what a repaint leaves alone. The markup is in `/ui`. */
export { madeVerb, materialUse, mayHaveRead, mayHaveReadLater, readTurn, readingTime, renderTurn, type ReadingCheck, type ReadingOutcome, type ReadingParts, type ReadingStep, type ReadingTurn, type RecordedStep } from "./ui/reading-turn.js";
export { bindReadingChanges, bindTakeBack, paintReading, putRecord, setOriginalReply, type ReadingChanges, type TakingBack } from "./browser/reading.js";
export { mountTurnIndex } from "./browser/turn-index.js";
export { pictureRow, pictureThumbnail, takenPictures, type PictureData, type TakenPicture } from "./browser/round-pictures.js";
