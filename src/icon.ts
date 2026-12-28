/** Longest accepted icon string, sized for an uploaded image's data URL. */
export const PILOT_ICON_MAX_CHARS = 131_072;
export const PILOT_EMOJI_MAX_CHARS = 16;

export type PilotIconValue =
  /** No custom icon: show the Pilot's agent. */
  | { kind: "agent" }
  /** Stored as `icon:<name>`. */
  | { kind: "vector"; name: string }
  /** Stored as a base64 data URL. */
  | { kind: "image"; url: string; mimeType: string }
  | { kind: "emoji"; text: string };

const VECTOR_PATTERN = /^icon:([A-Za-z0-9_-]{1,48})$/u;
const IMAGE_PATTERN = /^data:(image\/(?:png|jpeg|webp));base64,[A-Za-z0-9+/]+={0,2}$/u;
/** Malformed icon references and data URLs must not pass as short text. */
const NOT_EMOJI_PATTERN = /^(?:icon|data):|\p{Cc}/iu;

/** Reads the single string a Pilot's icon is stored as; null when it is not a valid icon. */
export function parsePilotIcon(raw: string): PilotIconValue | null {
  const value = raw.trim();
  if (!value) return { kind: "agent" };
  if (value.length > PILOT_ICON_MAX_CHARS) return null;
  const name = VECTOR_PATTERN.exec(value)?.[1];
  if (name) return { kind: "vector", name };
  const mimeType = IMAGE_PATTERN.exec(value)?.[1];
  if (mimeType) return { kind: "image", url: value, mimeType };
  if (value.length > PILOT_EMOJI_MAX_CHARS || NOT_EMOJI_PATTERN.test(value)) return null;
  return { kind: "emoji", text: value };
}
