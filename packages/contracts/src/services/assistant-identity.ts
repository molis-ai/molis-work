import type { JsonSchema } from "../platform/json.js";

/**
 * Who the Assistant is to the person (117-6, decision 154): the name they gave it, its shape and colour, how it talks, and what it calls them.
 * One record for each person, theirs alone to change. A page writes the name through the text tools (`{assistant}`), never from here.
 */
export interface AssistantIdentity {
  /** As the person typed it, without the spaces around it. Empty: not named, so every page says 「助理」. */
  readonly name: string;
  /** Its look. None until the person met it. It was drawn from the first name and does not follow a later one. */
  readonly face: AssistantFace | null;
  /** The person's own picture instead of the shape: the SHA-256 of what `ASSISTANT_PICTURE_SETTING` holds. */
  readonly picture: string | null;
  readonly manner: AssistantManner;
  /** What it calls the person, as they typed it. Empty: it uses no name. */
  readonly call: string;
  /** The day they met, `YYYY-MM-DD` where the person was. */
  readonly met_on: string | null;
}

export const ASSISTANT_SHAPES = ["disc", "clover", "tile", "pot", "bloom", "leaf", "cell", "pebble"] as const;
export type AssistantShape = (typeof ASSISTANT_SHAPES)[number];
/** Twelve of the category colours, by their ids (`CATEGORY_COLORS`), in the order they are offered. */
export const ASSISTANT_COLORS = ["red", "orange", "yellow", "olive", "green", "cyan", "bay", "blue", "blueberry", "aubergine", "pomegranate", "clay"] as const;
export type AssistantColor = (typeof ASSISTANT_COLORS)[number];
export interface AssistantFace { readonly shape: AssistantShape; readonly color: AssistantColor }
export const ASSISTANT_MANNERS = ["direct", "gentle", "lively"] as const;
export type AssistantManner = (typeof ASSISTANT_MANNERS)[number];

export const ASSISTANT_IDENTITY_SETTING = "assistant.identity";
/** The person's own picture, apart from the rest: a new name does not send it again. */
export const ASSISTANT_PICTURE_SETTING = "assistant.picture";
export interface AssistantPicture { readonly sha256: string; /** A PNG, in base64 with nothing before it. */ readonly png: string }

export const DEFAULT_ASSISTANT_IDENTITY: AssistantIdentity = { name: "", face: null, picture: null, manner: "direct", call: "", met_on: null };

/** The longest either name may be, in characters as a person counts them. */
export const ASSISTANT_NAME_CHARS = 40;
/** The same limit as an account's picture. */
export const ASSISTANT_PICTURE_BYTES = 135 * 1024;

const SHA256 = /^[0-9a-f]{64}$/, DAY = /^\d{4}-\d{2}-\d{2}$/;
const digest = { type: "string", minLength: 64, maxLength: 64 } as const;
/** A code point may take two UTF-16 units; `isAssistantIdentity` counts them as a person does. */
const name = { type: "string", maxLength: ASSISTANT_NAME_CHARS * 2 } as const;
export const assistantIdentitySchema: JsonSchema = {
  type: "object", additionalProperties: false, required: ["name", "face", "picture", "manner", "call", "met_on"],
  properties: {
    name, call: name,
    face: { anyOf: [{ type: "null" }, { type: "object", additionalProperties: false, required: ["shape", "color"],
      properties: { shape: { type: "string", enum: [...ASSISTANT_SHAPES] }, color: { type: "string", enum: [...ASSISTANT_COLORS] } } }] },
    picture: { anyOf: [{ type: "null" }, digest] },
    manner: { type: "string", enum: [...ASSISTANT_MANNERS] },
    met_on: { anyOf: [{ type: "null" }, { type: "string", format: "date" }] },
  },
};
export const assistantPictureSchema: JsonSchema = { anyOf: [{ type: "null" }, { type: "object", additionalProperties: false, required: ["sha256", "png"],
  properties: { sha256: digest, png: { type: "string", minLength: 1, maxLength: Math.ceil(ASSISTANT_PICTURE_BYTES / 3) * 4 } } }] };

const record = (value: unknown, keys: number): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === keys ? value as Record<string, unknown> : null;
const oneOf = (values: readonly string[], value: unknown) => typeof value === "string" && values.includes(value);
/** One line, nothing around it, and no longer than a name may be. */
export const isAssistantName = (value: unknown): value is string =>
  typeof value === "string" && value === value.trim() && [...value].length <= ASSISTANT_NAME_CHARS && !/[\p{Cc}\u2028\u2029]/u.test(value);

export function isAssistantIdentity(value: unknown): value is AssistantIdentity {
  const all = record(value, 6);
  if (!all || !isAssistantName(all.name) || !isAssistantName(all.call) || !oneOf(ASSISTANT_MANNERS, all.manner)) return false;
  if (all.picture !== null && !(typeof all.picture === "string" && SHA256.test(all.picture))) return false;
  if (all.met_on !== null && !(typeof all.met_on === "string" && DAY.test(all.met_on))) return false;
  if (all.face === null) return all.picture === null;
  const face = record(all.face, 2);
  return face !== null && oneOf(ASSISTANT_SHAPES, face.shape) && oneOf(ASSISTANT_COLORS, face.color);
}

/** The first bytes every PNG has, in base64. */
const PNG_START = "iVBORw0KGgo";
export function isAssistantPicture(value: unknown): value is AssistantPicture | null {
  if (value === null) return true;
  const picture = record(value, 2);
  return picture !== null && typeof picture.sha256 === "string" && SHA256.test(picture.sha256)
    && typeof picture.png === "string" && picture.png.startsWith(PNG_START) && /^[A-Za-z0-9+/]+={0,2}$/.test(picture.png)
    && picture.png.length <= Math.ceil(ASSISTANT_PICTURE_BYTES / 3) * 4;
}

/** The look a name gives: the same name always gives the same one. */
export function faceOfName(name: string): AssistantFace {
  if (!name) return { shape: "disc", color: "clay" };
  let hash = 48;
  for (const character of name) hash = (hash * 31 + character.codePointAt(0)!) >>> 0;
  return { shape: ASSISTANT_SHAPES[hash % ASSISTANT_SHAPES.length]!, color: ASSISTANT_COLORS[(hash >>> 5) % ASSISTANT_COLORS.length]! };
}

/** What a page is told of it, to draw and to name it: never what it calls the person, which a page asks for. */
export type AssistantShown = Pick<AssistantIdentity, "name" | "face" | "picture">;
