import { randomUUID } from "node:crypto";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentOnDemandTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";

/** What a draft is made from, and for which creation entry. Plain data: building it reads nothing and writes nothing. */
export interface DraftTarget {
  readonly intake_id: string;
  readonly item_kind: string;
  /** The destination's name and the button's words, as declared. */
  readonly title: string;
  readonly verb: string;
  readonly describe: string;
  readonly examples: readonly string[];
  /** The top-level field of the input that takes the person's words, when there is one. */
  readonly material_field?: string;
  readonly input_schema: ActionSchema;
}

export interface DraftMaterial {
  /** The passage or the sentence, exactly as given. */
  readonly text: string;
  /** Where the passage came from; absent for a sentence written on the plugin's own page. */
  readonly source?: {
    readonly kind: string;
    readonly title?: string;
    readonly heading_path?: readonly string[];
    readonly before?: string;
    readonly after?: string;
    /** The title of the object the passage's object belongs to (`SurfaceFocus.belongs_to`). */
    readonly belongs_to?: string;
  };
  /** A sentence the person added to the passage. */
  readonly said?: string;
}

export interface DraftScreen {
  (text: string): { readonly text: string; readonly notes: readonly string[] };
}

/**
 * How much of the neighbourhood goes to a model: only as far as it helps. The passage and the person's sentence go whole
 * (decision 91), as readable materials when they exceed the model's window.
 */
const LIMITS = { title: 200, heading: 120, side: 300, headings: 6 } as const;

/**
 * The data a drafting model reads (S-13): every part of it is material, screened for secrets and instruction-shaped text, the
 * neighbourhood cut to a bound, and sent as one JSON object after the registered instruction, never inside it. What screening removed or marked is
 * returned as notes, so the person's receipt can say so.
 */
export function draftData(target: DraftTarget, fields: Readonly<Record<string, unknown>>, material: DraftMaterial, today: string, screen: DraftScreen) {
  const notes = new Set<string>();
  // C-02 (S-13): secrets become placeholders on the outgoing copy only; the draft keeps the original (`kept`).
  const screened = (text: string): string => {
    const result = screen(text);
    for (const note of result.notes) notes.add(note);
    return result.text;
  };
  const clean = (text: string, max: number): string => cutHead(screened(text), max);
  const source = material.source;
  const where = source ? {
    kind: source.kind,
    ...(source.title ? { title: clean(source.title, LIMITS.title) } : {}),
    ...(source.heading_path?.length ? { heading_path: source.heading_path.slice(-LIMITS.headings).map(heading => clean(heading, LIMITS.heading)) } : {}),
    ...(source.before ? { before: clean(source.before, LIMITS.side) } : {}),
    ...(source.after ? { after: clean(source.after, LIMITS.side) } : {}),
    ...(source.belongs_to ? { belongs_to: clean(source.belongs_to, LIMITS.title) } : {}),
  } : undefined;
  const text = screened(material.text), said = material.said ? screened(material.said) : undefined;
  const boundary = "DRAFT_" + randomUUID();
  const data = {
    today,
    destination: { intake_id: target.intake_id, item_kind: target.item_kind, description: target.describe, examples: target.examples },
    fields,
    material: text,
    ...(where ? { source: where } : {}),
    ...(said === undefined ? {} : { addition: said }),
  };
  const onContextOverflow = () => {
    const text_materials: AgentOnDemandTextMaterial[] = [];
    const reference = (material_id: string, title: string, original: string) => {
      text_materials.push({ material_id, title, text: original, delivery: "on-demand" });
      return { material_id };
    };
    const prompt = fencedMaterials({ ...data,
      material: reference("draft-material", "Selected material", text),
      ...(said === undefined ? {} : { addition: reference("draft-addition", "Additional request", said) }),
    }, boundary);
    return { prompt, text_materials };
  };
  return { data: fencedMaterials(data, boundary), notes: [...notes], onContextOverflow };
}
