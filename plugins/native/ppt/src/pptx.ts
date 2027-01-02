import { strToU8, zipSync, type Zippable } from "fflate";
import type { PptFixedDeck, PptFixedSlide, PptPictureType } from "./contract.js";
import { chartWords } from "./words.js";
import { CANVAS, chartColors, chartMarks, chartSentence, slideBoxes, type Box, type ChartMark, type ChartWords } from "./visuals.js";
import { activeUiIntlLocale, escapeHtml, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * A real PowerPoint file (Office Open XML) from a saved deck: one 16:9 slide per page with its title, bullets and
 * speaker notes, in the deck's colours, and its picture and chart where the preview shows them. It opens in PowerPoint, Keynote, WPS and
 * LibreOffice; nothing leaves this computer. A chart is drawn with shapes from the figures the deck holds, so it looks the same everywhere
 * and never changes; where the figures came from is not written.
 */
export const PPTX_MIME_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

/** A slide may still name itself; the file does not write that. */
type Deck = Omit<PptFixedDeck, "slides"> & { readonly slides: readonly (PptFixedSlide & { readonly id?: string; readonly order?: number })[]; readonly updated_at: string };

const NS = {
  a: "http://schemas.openxmlformats.org/drawingml/2006/main",
  r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  p: "http://schemas.openxmlformats.org/presentationml/2006/main",
  rel: "http://schemas.openxmlformats.org/package/2006/relationships",
  ct: "http://schemas.openxmlformats.org/package/2006/content-types",
};
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const W = 12192000, H = 6858000, PIXEL = W / CANVAS.width;

// eslint-disable-next-line no-control-regex
const clean = (value: string): string => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/gu, "");
const esc = (value: string): string => escapeHtml(clean(value));
const hex = (color: string, fallback: string): string => /^#[0-9a-f]{6}$/iu.test(color) ? color.slice(1).toUpperCase() : fallback;
const palette = (deck: Deck) => ({
  primary: hex(deck.color_primary, "5E6AD2"),
  background: hex(deck.color_background, "FCFCFB"),
  text: hex(deck.color_text, "292A2E"),
});

/**
 * The language the text is marked in (`lang` on a run): the active one, so PowerPoint spell-checks and picks fonts for the language the deck
 * was written in. Where no language is in scope the attribute is left out and the application decides.
 */
const lang = (): string => { const tag = activeUiIntlLocale(); return tag ? ` lang="${esc(tag)}"` : ""; };

function rels(entries: readonly { id: string; type: string; target: string }[]): string {
  return XML + `<Relationships xmlns="${NS.rel}">` + entries.map(entry => `<Relationship Id="${entry.id}" Type="${NS.r}/${entry.type}" Target="${entry.target}"/>`).join("") + "</Relationships>";
}

const run = (text: string, size: number, color: string, bold = false) =>
  `<a:r><a:rPr${lang()} sz="${size}"${bold ? ' b="1"' : ""} dirty="0"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:rPr><a:t>${esc(text)}</a:t></a:r>`;

const EXTENSIONS: Readonly<Record<PptPictureType, string>> = { "image/png": "png", "image/jpeg": "jpeg", "image/gif": "gif" };
/** A place on the slide. A group also says the space its shapes are placed in, which is the slide itself. */
function frame({ x, y, width, height }: Box, group = false): string {
  const at = `x="${Math.round(x * PIXEL)}" y="${Math.round(y * PIXEL)}"`, size = `cx="${Math.round(width * PIXEL)}" cy="${Math.round(height * PIXEL)}"`;
  return `<a:xfrm><a:off ${at}/><a:ext ${size}/>${group ? `<a:chOff ${at}/><a:chExt ${size}/>` : ""}</a:xfrm>`;
}

function pictureXml(image: NonNullable<PptFixedSlide["image"]>, box: Box): string {
  return `<p:pic><p:nvPicPr><p:cNvPr id="5" name="Picture" descr="${esc(image.alt)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>`
    + `<p:blipFill><a:blip r:embed="rId3"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${frame(box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
}

const ALIGN = { start: "l", middle: "ctr", end: "r" } as const;

/** One bar or line of text of a chart, as a shape of its own. */
function markXml(mark: ChartMark, at: Box, id: number, colors: ReturnType<typeof chartColors>): string {
  const box = { ...mark, x: at.x + mark.x, y: at.y + mark.y }, color = colors[mark.tone].slice(1).toUpperCase();
  const shape = (name: string, properties: string, fill: string, body: string) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name} ${id}"/><p:cNvSpPr${properties}/><p:nvPr/></p:nvSpPr>`
    + `<p:spPr>${frame(box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill}</p:spPr><p:txBody>${body}</p:txBody></p:sp>`;
  if (mark.kind === "bar") return shape("Bar", "", `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:ln><a:noFill/></a:ln>`, `<a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr${lang()}/></a:p>`);
  return shape("Text", ' txBox="1"', "<a:noFill/>", `<a:bodyPr wrap="none" lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"><a:noAutofit/></a:bodyPr><a:lstStyle/><a:p><a:pPr algn="${ALIGN[mark.align]}"/>${run(mark.text, mark.size * 100, color, mark.bold)}</a:p>`);
}

function chartXml(deck: Deck, chart: NonNullable<PptFixedSlide["chart"]>, box: Box, words: ChartWords): string {
  const colors = chartColors(deck);
  return `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="6" name="Chart" descr="${esc(chartSentence(chart, words))}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>`
    + `<p:grpSpPr>${frame(box, true)}</p:grpSpPr>`
    + chartMarks(chart, box, words).map((mark, index) => markXml(mark, box, 10 + index, colors)).join("") + "</p:grpSp>";
}

function slideXml(deck: Deck, index: number, named: () => ChartWords): string {
  const slide = deck.slides[index]!;
  const { primary, background, text } = palette(deck), words = slide.bullets.length > 0 || index === 0 && Boolean(deck.description);
  const boxes = slideBoxes(slide, words), seen = Boolean(boxes.image || boxes.chart);
  const title = slide.title || (index === 0 ? deck.title : "");
  const bullets = slide.bullets.length ? slide.bullets.map(bullet => `<a:p><a:pPr marL="285750" indent="-285750"><a:lnSpc><a:spcPct val="130000"/></a:lnSpc><a:spcBef><a:spcPts val="1010"/></a:spcBef><a:spcAft><a:spcPts val="1010"/></a:spcAft><a:buClr><a:srgbClr val="${primary}"/></a:buClr><a:buFont typeface="Arial"/><a:buChar char="•"/></a:pPr>${run(bullet, 2250, text)}</a:p>`).join("")
    : index === 0 && deck.description ? `<a:p><a:pPr marL="0" indent="0"><a:buNone/></a:pPr>${run(deck.description, 2400, text)}</a:p>` : `<a:p><a:endParaRPr${lang()} sz="2400"/></a:p>`;
  return XML + `<p:sld xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}"><p:cSld>`
    + `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${background}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`
    + `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>`
    + `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Accent"/><p:cNvSpPr/><p:nvPr userDrawn="1"/></p:nvSpPr><p:spPr>${frame({ x: 66, y: 124, width: 51, height: 3.5 })}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${primary}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr${lang()}/></a:p></p:txBody></p:sp>`
    + `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Title ${index + 1}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr>${frame({ x: 66, y: 45, width: 828, height: 74 })}</p:spPr>`
    + `<p:txBody><a:bodyPr anchor="t" lIns="0" tIns="0" rIns="0" bIns="0"><a:normAutofit/></a:bodyPr><a:lstStyle/><a:p>${title ? run(title, 4450, primary, true) : `<a:endParaRPr${lang()} sz="4000"/>`}</a:p></p:txBody></p:sp>`
    + (seen && !words ? "" : `<p:sp><p:nvSpPr><p:cNvPr id="4" name="Content ${index + 1}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr>`
      + `<p:spPr>${frame(boxes.words)}</p:spPr><p:txBody><a:bodyPr anchor="ctr" lIns="0" tIns="0" rIns="0" bIns="0"><a:normAutofit/></a:bodyPr><a:lstStyle/>${bullets}</p:txBody></p:sp>`)
    + (slide.image && boxes.image ? pictureXml(slide.image, boxes.image) : "") + (slide.chart && boxes.chart ? chartXml(deck, slide.chart, boxes.chart, named()) : "")
    + `</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

function notesXml(deck: Deck, index: number): string {
  const notes = deck.slides[index]!.notes;
  const paragraphs = notes ? notes.split(/\r?\n/u).map(line => `<a:p>${line ? `<a:r><a:rPr${lang()} dirty="0"/><a:t>${esc(line)}</a:t></a:r>` : `<a:endParaRPr${lang()}/>`}</a:p>`).join("") : `<a:p><a:endParaRPr${lang()}/></a:p>`;
  return XML + `<p:notes xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>`
    + `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>`
    + `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${paragraphs}</p:txBody></p:sp>`
    + `</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`;
}

function theme(name: string, primary: string, text: string, background: string): string {
  const fill = `<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>`;
  return XML + `<a:theme xmlns:a="${NS.a}" name="${name}"><a:themeElements>`
    + `<a:clrScheme name="Molis"><a:dk1><a:srgbClr val="${text}"/></a:dk1><a:lt1><a:srgbClr val="${background}"/></a:lt1><a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>`
    + `<a:accent1><a:srgbClr val="${primary}"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2><a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4><a:accent5><a:srgbClr val="4472C4"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6>`
    + `<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme>`
    + `<a:fontScheme name="Molis"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>`
    + `<a:fmtScheme name="Molis"><a:fillStyleLst>${fill}${fill}${fill}</a:fillStyleLst>`
    + `<a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>`
    + `<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>`
    + `<a:bgFillStyleLst>${fill}${fill}${fill}</a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`;
}

const level = (size: number, bullet: boolean) => `<a:lvl1pPr marL="${bullet ? 342900 : 0}" indent="${bullet ? -342900 : 0}" algn="l" rtl="0">${bullet ? '<a:buFont typeface="Arial"/><a:buChar char="•"/>' : "<a:buNone/>"}<a:defRPr sz="${size}" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr>`;
const placeholders = (withText: boolean) => `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>`
  + `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title Placeholder"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="838200" y="457200"/><a:ext cx="10515600" cy="1143000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>${withText ? `<p:txBody><a:bodyPr anchor="b"/><a:lstStyle/><a:p><a:endParaRPr${lang()}/></a:p></p:txBody>` : ""}</p:sp>`
  + `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Content Placeholder"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="838200" y="1828800"/><a:ext cx="10515600" cy="4351338"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>${withText ? `<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr${lang()}/></a:p></p:txBody>` : ""}</p:sp>`
  + `</p:spTree>`;

function master(): string {
  return XML + `<p:sldMaster xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}"><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>${placeholders(true)}</p:cSld>`
    + `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>`
    + `<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>`
    + `<p:txStyles><p:titleStyle>${level(4000, false).replace('kern="1200"', 'kern="1200" b="1"')}</p:titleStyle><p:bodyStyle>${level(2400, true)}</p:bodyStyle><p:otherStyle>${level(1800, false)}</p:otherStyle></p:txStyles></p:sldMaster>`;
}

function layout(): string {
  return XML + `<p:sldLayout xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}" type="obj" preserve="1"><p:cSld name="Title and Content">${placeholders(false)}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
}

function notesMaster(): string {
  return XML + `<p:notesMaster xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}"><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>`
    + `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg" idx="2"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="381000" y="685800"/><a:ext cx="6096000" cy="3429000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln w="12700"><a:solidFill><a:prstClr val="black"/></a:solidFill></a:ln></p:spPr></p:sp>`
    + `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" sz="quarter" idx="3"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="685800" y="4343400"/><a:ext cx="5486400" cy="4114800"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr${lang()}/></a:p></p:txBody></p:sp>`
    + `</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>`
    + `<p:notesStyle>${level(1200, false)}</p:notesStyle></p:notesMaster>`;
}

/** The complete .pptx package bytes. Deterministic for the same saved deck in the same language. */
export function buildPptx(deck: Deck, words?: ChartWords): Uint8Array {
  const count = deck.slides.length;
  const { primary, background, text } = palette(deck);
  const slides = Array.from({ length: count }, (_, index) => index + 1);
  const parsedModified = Number.isFinite(Date.parse(deck.updated_at)) ? new Date(Date.parse(deck.updated_at)).toISOString().replace(/\.\d{3}Z$/u, "Z") : "2026-01-01T00:00:00Z";
  const modified = esc(parsedModified);
  const files: Record<string, string> = {
    "[Content_Types].xml": XML + `<Types xmlns="${NS.ct}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>`
      + [...new Set(deck.slides.flatMap(({ image }) => image ? [image.media_type] : []))].map(type => `<Default Extension="${EXTENSIONS[type]}" ContentType="${type}"/>`).join("")
      + `<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>`
      + `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>`
      + `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>`
      + `<Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml"/>`
      + `<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>`
      + `<Override PartName="/ppt/theme/theme2.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>`
      + slides.map(n => `<Override PartName="/ppt/slides/slide${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
        + `<Override PartName="/ppt/notesSlides/notesSlide${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`).join("")
      + `<Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/>`
      + `<Override PartName="/ppt/viewProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml"/>`
      + `<Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/>`
      + `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>`
      + `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`,
    "_rels/.rels": XML + `<Relationships xmlns="${NS.rel}"><Relationship Id="rId1" Type="${NS.r}/officeDocument" Target="ppt/presentation.xml"/>`
      + `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>`
      + `<Relationship Id="rId3" Type="${NS.r}/extended-properties" Target="docProps/app.xml"/></Relationships>`,
    "docProps/core.xml": XML + `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">`
      + `<dc:title>${esc(deck.title)}</dc:title><dc:creator>Molis Work</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${modified}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${modified}</dcterms:modified></cp:coreProperties>`,
    "docProps/app.xml": XML + `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Molis Work</Application><PresentationFormat>Widescreen</PresentationFormat><Slides>${count}</Slides><Notes>${count}</Notes></Properties>`,
    "ppt/presentation.xml": XML + `<p:presentation xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}" saveSubsetFonts="1">`
      + `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:notesMasterIdLst><p:notesMasterId r:id="rId2"/></p:notesMasterIdLst>`
      + `<p:sldIdLst>${slides.map(n => `<p:sldId id="${255 + n}" r:id="rId${10 + n}"/>`).join("")}</p:sldIdLst>`
      + `<p:sldSz cx="${W}" cy="${H}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": rels([
      { id: "rId1", type: "slideMaster", target: "slideMasters/slideMaster1.xml" },
      { id: "rId2", type: "notesMaster", target: "notesMasters/notesMaster1.xml" },
      { id: "rId3", type: "theme", target: "theme/theme1.xml" },
      { id: "rId4", type: "presProps", target: "presProps.xml" },
      { id: "rId5", type: "viewProps", target: "viewProps.xml" },
      { id: "rId6", type: "tableStyles", target: "tableStyles.xml" },
      ...slides.map(n => ({ id: `rId${10 + n}`, type: "slide", target: `slides/slide${n}.xml` })),
    ]),
    "ppt/presProps.xml": XML + `<p:presentationPr xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}"/>`,
    "ppt/viewProps.xml": XML + `<p:viewPr xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}"><p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr><p:gridSpacing cx="76200" cy="76200"/></p:viewPr>`,
    "ppt/tableStyles.xml": XML + `<a:tblStyleLst xmlns:a="${NS.a}" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`,
    "ppt/slideMasters/slideMaster1.xml": master(),
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": rels([{ id: "rId1", type: "slideLayout", target: "../slideLayouts/slideLayout1.xml" }, { id: "rId2", type: "theme", target: "../theme/theme1.xml" }]),
    "ppt/slideLayouts/slideLayout1.xml": layout(),
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": rels([{ id: "rId1", type: "slideMaster", target: "../slideMasters/slideMaster1.xml" }]),
    "ppt/notesMasters/notesMaster1.xml": notesMaster(),
    "ppt/notesMasters/_rels/notesMaster1.xml.rels": rels([{ id: "rId1", type: "theme", target: "../theme/theme2.xml" }]),
    "ppt/theme/theme1.xml": theme("Molis", primary, text, background),
    "ppt/theme/theme2.xml": theme("Molis Notes", primary, "000000", "FFFFFF"),
  };
  const media: Record<string, Uint8Array> = {};
  for (const n of slides) {
    const { image } = deck.slides[n - 1]!, picture = image && `image${n}.${EXTENSIONS[image.media_type]}`;
    if (image) media[`ppt/media/${picture}`] = Buffer.from(image.data, "base64");
    files[`ppt/slides/slide${n}.xml`] = slideXml(deck, n - 1, () => words ?? chartWords());
    files[`ppt/slides/_rels/slide${n}.xml.rels`] = rels([{ id: "rId1", type: "slideLayout", target: "../slideLayouts/slideLayout1.xml" }, { id: "rId2", type: "notesSlide", target: `../notesSlides/notesSlide${n}.xml` },
      ...(picture ? [{ id: "rId3", type: "image", target: `../media/${picture}` }] : [])]);
    files[`ppt/notesSlides/notesSlide${n}.xml`] = notesXml(deck, n - 1);
    files[`ppt/notesSlides/_rels/notesSlide${n}.xml.rels`] = rels([{ id: "rId1", type: "notesMaster", target: "../notesMasters/notesMaster1.xml" }, { id: "rId2", type: "slide", target: `../slides/slide${n}.xml` }]);
  }
  // [Content_Types].xml first, as Office expects; a fixed timestamp keeps the bytes stable for the same deck.
  const zippable: Zippable = {};
  const mtime = new Date("2026-01-01T00:00:00Z");
  for (const [name, body] of Object.entries(files)) zippable[name] = [strToU8(body), { mtime }];
  // Pictures are packed already.
  for (const [name, bytes] of Object.entries(media)) zippable[name] = [bytes, { mtime, level: 0 }];
  return zipSync(zippable);
}

export function pptxFilename(title: string): string {
  // 80 whole characters, not UTF-16 units: unit 80 of a title with emoji can fall inside one and leave half of it in the file name.
  const fallback = tryUiText("ppt.export.default-filename") ?? "Presentation";
  return [...(clean(title).replace(/[\\/:*?"<>|]/gu, "_").trim() || fallback)].slice(0, 80).join("") + ".pptx";
}
