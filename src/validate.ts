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
        if (prop.pattern && !new RegExp(prop.pattern).test(value)) return `"${key}" has the wrong format`;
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
