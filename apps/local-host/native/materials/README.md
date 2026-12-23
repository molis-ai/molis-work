# Host native material component

The component reads only authorized bytes that the public Host extractor wrote into a separate temporary folder. The caller manages the original files and references. Input is limited to 25 MiB by default; a trusted Host may explicitly adopt 32 MiB for Shelf documents and images; each upload side keeps its own contract limit. A file name cannot trigger a network read.

## Documents and images

Run `pnpm materials:build` from the Local Host folder. The native program is `native/materials/bin/molis-material` (source `MolisMaterial.swift`). It depends on the Vision, PDFKit and AppKit frameworks that ship with macOS, and targets macOS 14 at minimum. Images are checked against a pixel limit first. A PDF has at most 100 pages, and the text is at most 2 million characters. Images and scanned pages use OCR; pages of a PDF that have text are read as text. A missing page, an empty page, truncation, or only the first frame all return coverage information.

- `molis-material capabilities`: probes PDF and OCR support.
- `molis-material extract <temporary material> [--languages zh-Hans,en-US,ja-JP]`: prints JSON with text, pages and coverage; image pages also carry text and confidence for each line. The recognition languages available come from the local Vision framework (`molis-material languages`). An explicit language that is not supported returns an error. For a mixed PDF where text was already read, the successful pages are kept and `unsupported_language` is recorded per page. In automatic mode the languages are ordered by the UI language, the system preferences and the other supported languages. The product hint for low confidence is up to the consumer.

The Host can pass an AbortSignal to stop the component. It waits for the child process to close, then clears the separate `molis-material-*` temporary folder in `finally`. The Host hands the material to the native program through a temporary file with permission `0600`; it is removed with that folder, after a normal end or an abort.

## Audio and video

This machine does not transcribe audio or video (batch 112, user decision of 2026-11-25: the old `jelly-whisper` and the download chain for the speech model of about 626 MB were removed). When an audio or video file is imported into the Artifacts library, only the original is saved, and the import says it does not transcribe the text ("without a transcript"). A public source reads only the captions the platform exposes (such as Bilibili captions), never the audio track.

## Evidence scope

`tests/jelly-native-material.test.ts` uses temporarily generated images and PDFs and isolated folders; it does not read personal materials. Passing document extraction does not mean that real user materials, OCR quality or the product experience have been accepted.

Summaries and generation go through Agent Host and Prologue. The native extractor does not do conversation or content generation.
