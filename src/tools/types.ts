import type { Api } from "../api.js";
import type { InputSchema } from "../validate.js";

export interface ToolContext {
  api: Api;
  signal: AbortSignal;
  /** Hosted server only: pass a report_problem report on ("sent"), or refuse it ("limited"). */
  report?: (r: ProblemReport) => "sent" | "limited";
}

export interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: InputSchema;
  /** What to ask for instead when a result is too large for the client (names this tool's real arguments). */
  tooLarge?: string;
  /**
   * The result's top-level fields (MCP `outputSchema`). Kept loose on purpose: every field may also be
   * null or absent, extra fields are allowed, so a client that validates never rejects a real answer.
   */
  outputSchema?: Record<string, unknown>;
  /** The card (MCP Apps `ui://` resource) a host may draw for this tool's result. */
  card?: string;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<unknown>;
}

/** Arguments that pass the schema but cannot work together (e.g. two of "give one of"): an invalid_arguments tool error. */
export class ArgumentError extends Error {}

/** A user's report from report_problem. */
export interface ProblemReport {
  problem: string;
  tool: string | null;
  example: string | null;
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
