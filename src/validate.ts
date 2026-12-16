/** The JSON Schema subset our tool inputs use, and a checker for it. */

export interface PropSchema {
  type: "string" | "integer" | "number" | "boolean";
  description?: string;
  enum?: readonly (string | number)[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  default?: unknown;
}

export interface InputSchema {
  type: "object";
  properties: Record<string, PropSchema>;
  required?: readonly string[];
  additionalProperties?: false;
}

/** First problem found, in plain words, or null when the arguments fit. */
export function validateArgs(schema: InputSchema, args: Record<string, unknown>): string | null {
  for (const key of schema.required ?? []) {
    const v = Object.hasOwn(args, key) ? args[key] : undefined;
    if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) return `"${key}" is required`;
  }
  for (const [key, value] of Object.entries(args)) {
    // Own keys only: "constructor" or "__proto__" must not pass as known arguments.
    const prop = Object.hasOwn(schema.properties, key) ? schema.properties[key] : undefined;
    if (!prop) {
      if (schema.additionalProperties === false) return `unknown argument "${key}" (known: ${Object.keys(schema.properties).join(", ") || "none"})`;
      continue;
    }
    if (value === undefined || value === null) continue;
    switch (prop.type) {
      case "string":
        if (typeof value !== "string") return `"${key}" must be a string`;
        if (prop.minLength !== undefined && value.length < prop.minLength) return `"${key}" is too short`;
        if (prop.maxLength !== undefined && value.length > prop.maxLength) return `"${key}" is too long`;
        if (prop.pattern && !new RegExp(prop.pattern).test(value)) {
          const want = prop.description ? `expected: ${prop.description.replace(/\.$/, "")}; ` : "";
          return `"${key}" has the wrong format (${want}got ${value.length} characters)`;
        }
        break;
      case "integer":
        if (typeof value !== "number" || !Number.isInteger(value)) return `"${key}" must be an integer`;
        break;
      case "number":
        if (typeof value !== "number" || !Number.isFinite(value)) return `"${key}" must be a number`;
        break;
      case "boolean":
        if (typeof value !== "boolean") return `"${key}" must be true or false`;
        break;
    }
    if (typeof value === "number") {
      if (prop.minimum !== undefined && value < prop.minimum) return `"${key}" must be at least ${prop.minimum}`;
      if (prop.maximum !== undefined && value > prop.maximum) return `"${key}" must be at most ${prop.maximum}`;
    }
    if (prop.enum && !prop.enum.includes(value as string | number)) return `"${key}" must be one of: ${prop.enum.join(", ")}`;
  }
  return null;
}

/** A link to a page of a block explorer or the API, with or without https://. */
const LINK = /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(:\d+)?\//i;

/** The parts of pasted text that could be the value: path segments and query values, last first. */
function pieces(text: string): string[] {
  return text
    .split(/[\s/?#&=]+/)
    .filter(Boolean)
    .reverse()
    .map((p) => {
      try {
        return decodeURIComponent(p);
      } catch {
        return p;
      }
    });
}

/**
 * Pasted values made usable before the check: spaces trimmed, and an id or address taken out of a link
 * (ergoscan.me/tx/…, api.ergoscan.me/v1/addresses/…). A field with a format takes the last piece that fits
 * it; a free-text field (a search) takes the last path piece of a link. Anything else is left as given.
 */
export function normalizeArgs(schema: InputSchema, args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    const prop = Object.hasOwn(schema.properties, key) ? schema.properties[key] : undefined;
    let v = value;
    if (prop?.type === "string" && typeof value === "string") {
      const text = value.trim();
      v = text;
      if (prop.pattern) {
        const re = new RegExp(prop.pattern);
        if (!re.test(text)) v = pieces(text).find((p) => re.test(p)) ?? text;
      } else if (LINK.test(text)) {
        v = pieces(text.replace(/[?#].*$/, ""))[0] ?? text;
      }
    }
    Object.defineProperty(out, key, { value: v, enumerable: true, writable: true, configurable: true });
  }
  return out;
}
