import type { Api } from "../api.js";
import type { InputSchema } from "../validate.js";

export interface ToolContext {
  api: Api;
  signal: AbortSignal;
}

export interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: InputSchema;
  /** What to ask for instead when a result is too large for the client (names this tool's real arguments). */
  tooLarge?: string;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<unknown>;
}

/** Strings the API sends for integers, numbers or null: as bigint-safe strings. */
export function intString(v: unknown): string | null {
  if (typeof v === "string" && /^-?\d+$/.test(v)) return v;
  if (typeof v === "number" && Number.isFinite(v)) return Number.isInteger(v) ? BigInt(v).toString() : null;
  if (typeof v === "bigint") return v.toString();
  return null;
}

export function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
}

export function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

export function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

export function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

/** Drop null/undefined fields so results stay short. */
export function compact<T extends Record<string, unknown>>(o: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (v !== null && v !== undefined) out[k] = v;
  return out as Partial<T>;
}
