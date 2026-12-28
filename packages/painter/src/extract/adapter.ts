import type { SourceFile } from "painter-typescript";
import type { SyntaxFacts } from "../contracts.js";
export type { SyntaxFacts } from "../contracts.js";

export interface ExtractedImport {
  specifier: string;
  start: number;
  end: number;
  typeOnly: boolean;
  bindings: Array<{ imported: string; local: string; typeOnly: boolean }>;
}
export interface ExtractedCall {
  name: string;
  start: number;
  end: number;
  receiver?: string;
}
export interface ExtractedDeclaration {
  name: string;
  start: number;
  end: number;
  exported: boolean;
  typeOnly: boolean;
}
export interface LanguageAdapter {
  id: string;
  version: string;
  extensions: readonly string[];
  parse(path: string, text: string): SyntaxFacts;
}

/** Common adapter contract; the central pipeline owns identity, resolution and evidence. */
export function isAdapter(value: unknown): value is LanguageAdapter {
  if (!value || typeof value !== "object") return false;
  const adapter = value as Partial<LanguageAdapter>;
  return (
    typeof adapter.id === "string" &&
    typeof adapter.version === "string" &&
    Array.isArray(adapter.extensions) &&
    typeof adapter.parse === "function"
  );
}

export type { SourceFile };
