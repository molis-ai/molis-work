import { pagePluginDirectory } from "./plugin-directory.js";
import { PREINSTALLED_LIST } from "./preinstalled-packages.js";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { builtinIntegrationDeclarations } from "./integration-registry.js";
import { catalogTextPacks } from "./workbench-renderer.js";
import { developerMode } from "./navigation-pins-store.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { WorkbenchAppearancePorts } from "@molis-ai/molis-work-app-workbench";
import type { AssistantFrameOptions } from "@molis-ai/molis-work-app-workbench/board";
import { drawAssistantReply } from "./assistant/assistant-view-html.js";
import { questionErrors } from "./agent-question-card.js";
import { currentLocale, htmlLang, isWebLocale, type WebLocale } from "./web-locale.js";
import { readText, runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";

type Board = typeof import("@molis-ai/molis-work-app-workbench/board") & Pick<typeof import("@molis-ai/molis-work-design-board"), "isCatalogChapterId">;
let board: Promise<Board | null> | undefined;

/**
 * The board's code, loaded on the first request in developer mode and never otherwise. The design board lives in its own
 * dev-only workspace package (`tooling/design-board`) and the workbench half in `dist-board/`, which no Home release,
 * desktop payload or npm archive carries, so an installed product started in developer mode has no board to load and answers 404.
 */
function loadBoard(): Promise<Board | null> {
  return board ??= Promise.all([import("@molis-ai/molis-work-app-workbench/board"), import("@molis-ai/molis-work-design-board")])
    .then(([workbench, designBoard]) => ({ ...workbench, isCatalogChapterId: designBoard.isCatalogChapterId }), () => null);
}

function notFound(response: ServerResponse): true {
  response.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }); response.end(readText("common.error.not-found"));
  return true;
}

/**
 * The component board's pages (a development tool, not in the person's navigation): the board, the bottom bar in its own
 * workbench context, the conditions frame and the Assistant frame (specs/visual-ui-experience VUX-39), whose own language
 * comes from its query so the board can compare all UI languages. Answers true when it served the request.
 */
export async function handleComponentBoardHttp(request: IncomingMessage, response: ServerResponse, url: URL, pageCsp: string, appearance?: WorkbenchAppearancePorts): Promise<boolean> {
  if (url.pathname !== "/__ui/catalog" && !url.pathname.startsWith("/__ui/catalog/")) return false;
  if (!developerMode()) return notFound(response);
  if (request.method !== "GET") return false;
  const parts = await loadBoard();
  if (!parts) return notFound(response);
  /** Runs a `/__ui/catalog*` render with the requested locale and the on-demand catalog locale sub-pack registered. */
  const inLocale = <T>(locale: WebLocale, render: () => T): T => runWithLocale(locale, () => runWithRegisteredText(parts.catalogBoardText, render));
  // The board's own language switch (`?lang=`) changes this page only, never the Home's language; without it, the Home's.
  const currentAppearance = appearance?.current();
  const lang = url.searchParams.get("lang");
  const resolved = isWebLocale(lang) ? lang : currentLocale();
  // The board opens on its overview; `?chapter=<id>` is one chapter's page, `?chapter=all` every chapter on one page, and
  // `?section=<id>` the page of the chapter that section is in (a link or a check names the part, not where the board keeps it).
  const section = url.searchParams.get("section"), chapter = url.searchParams.get("chapter");
  const boardPage = section ? { section } : chapter === "all" || parts.isCatalogChapterId(chapter) ? chapter : "overview";
  // The 语言与文字 section (specs/font-and-skin-system/a-section-contract.md §8.2), drawn in the page's language. Switching reloads the board with `?lang=`.
  const environmentSection = (locale: WebLocale) => inLocale(locale, () => parts.renderEnvironmentSection(parts.renderEnvironmentSpecimen(locale), locale));
  const page = url.pathname === "/__ui/catalog"
    ? () => inLocale(resolved, () => parts.renderMolisWorkPrimitiveCatalog(t, resolved, () => environmentSection(resolved), currentAppearance, t.text("common.conversation.input.next-boundary"), boardPage,
      id => builtinIntegrationDeclarations().connectionService(id)?.markUri, pagePluginDirectory(),
      new Set(PREINSTALLED_LIST.filter(({ manifest }) => manifest.presentation?.objects.length).map(entry => entry.plugin_uuid))))
    : url.pathname === "/__ui/catalog/bar"
      ? () => inLocale(resolved, () => parts.renderMolisWorkBarSpecimen(currentAppearance, resolved, pagePluginDirectory()))
      : url.pathname === "/__ui/catalog/work-line"
        ? () => inLocale(resolved, () => parts.renderMolisWorkLineSpecimen(htmlLang(), currentAppearance))
        : url.pathname === "/__ui/catalog/conditions"
          ? () => {
              const options = parts.parseConditionFrame(url.searchParams);
              return inLocale(options.lang, () => parts.renderMolisWorkConditionsSpecimen(options, { readText, htmlLang, catalogTextPacks }, currentAppearance));
            }
          : url.pathname === "/__ui/catalog/assistant"
            ? () => {
                const options = parts.parseAssistantFrame(url.searchParams);
                return inLocale(options.lang, () => parts.renderMolisWorkAssistantSpecimen(options, { readText, htmlLang, samples: drawnSamples(parts, options.text) }, currentAppearance));
              }
            : null;
  if (!page) return false;
  response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": pageCsp, "x-content-type-options": "nosniff", "referrer-policy": "same-origin" });
  response.end(page());
  return true;
}

/**
 * The Assistant frame's fixed works, drawn by the Host exactly as it draws a real answer (questions, reviews, replies, the
 * next steps and the delivery note), in the page's language — also what a work becomes once answered or checked. Nothing is read from or written to any store.
 */
function drawnSamples(parts: Board, text: AssistantFrameOptions["text"]) {
  const samples = parts.assistantBoardSamples(Date.now(), text);
  for (const view of [...Object.values(samples.views), ...Object.values(samples.next).flat(), ...Object.values(samples.answered), ...Object.values(samples.closed)]) drawAssistantReply(view, { say: readText, drafts: () => ({}), card: () => "" });
  // A questionnaire answer the Runtime refuses (the frame's 回答问卷 · 被拒): the first question's options changed meanwhile, in
  // the lines the Host puts beside each field (assistant-http.ts).
  const refused = Object.fromEntries(Object.values(samples.views).flatMap((view) => view.rounds.flatMap((round) => round.awaiting_input))
    .filter((question) => question.questions?.length).map((question) => [question.pending_id, questionErrors([{ question: 1, reason: "unknown-option" }], readText, question.questions)]));
  return { ...samples, refused };
}
