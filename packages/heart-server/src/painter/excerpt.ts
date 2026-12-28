import { OpError } from "../api/errors.js";

export const MAX_EXCERPT_SOURCE_BYTES = 2 * 1024 * 1024;

const stale = (message: string) => new OpError(409, message, "painter_evidence_stale");

type ExcerptStat = { dev: number; ino: number; size: number; nlink: number; isFile(): boolean };
export type ExcerptHandle = {
  stat(): Promise<ExcerptStat>;
  read(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): Promise<{ bytesRead: number }>;
};

/**
 * Reads a source file through an already-opened descriptor without ever buffering more than the
 * admitted size plus one byte. A file that grows after the admission stat, or whose descriptor
 * identity or size differs afterwards, is treated as changed.
 */
export async function readExcerptSource(
  handle: ExcerptHandle,
  maxBytes = MAX_EXCERPT_SOURCE_BYTES,
): Promise<Buffer> {
  const before = await handle.stat();
  if (!before.isFile() || before.nlink !== 1 || before.size > maxBytes)
    throw stale("Evidence source is no longer safe");
  const limit = Math.min(before.size, maxBytes) + 1;
  const buffer = Buffer.alloc(limit);
  let total = 0;
  while (total < limit) {
    const { bytesRead } = await handle.read(buffer, total, limit - total, total);
    if (bytesRead <= 0) break;
    total += bytesRead;
  }
  if (total !== before.size) throw stale("Evidence changed since paint");
  const after = await handle.stat();
  if (
    !after.isFile() ||
    after.dev !== before.dev ||
    after.ino !== before.ino ||
    after.size !== before.size
  )
    throw stale("Evidence changed since paint");
  return buffer.subarray(0, total);
}

const NAME =
  "[A-Za-z0-9_.$-]*(?:token|secret|passw(?:or)?d|pwd|credential|auth(?:orization)?|api[_-]?key|private[_-]?key|access[_-]?key|session[_-]?key|signing[_-]?key|bearer)[A-Za-z0-9_.$-]*";

const PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/,
  /\bsk-ant-[A-Za-z0-9_-]{8,}/,
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\b[sr]k_(?:live|test)_[A-Za-z0-9]{8,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bxox[abprsoe]-[A-Za-z0-9-]{10,}/,
  /\b(?:AKIA|ASIA|AGPA|AIDA|AROA)[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/i,
  // Token-like names assigned a quoted literal of any meaningful length.
  new RegExp(`\\b${NAME}["']?\\s*(?::[^=]{0,40})?[:=]\\s*[\`'"][^\`'"\\s]{8,}`, "i"),
  // ... or an unquoted value (env-file / shell style).
  new RegExp(`\\b${NAME}\\s*[:=]\\s*[A-Za-z0-9+/_=.-]{16,}`, "i"),
  // Long hex runs.
  /\b[0-9a-fA-F]{40,}\b/,
  // Long mixed letter+digit runs that look like opaque tokens.
  /(?<![A-Za-z0-9_/.-])(?=[A-Za-z0-9_-]*[0-9])(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{40,}(?![A-Za-z0-9_/.-])/,
  // Long base64 runs with padding or mixed case and digits.
  /(?<![A-Za-z0-9+/_.-])[A-Za-z0-9+/]{40,}={0,2}(?![A-Za-z0-9+/_.-])(?<=[0-9][A-Za-z0-9+/=]*)/,
];

/** Conservative: true means "might be a credential", and the excerpt is withheld. */
export function looksSecret(text: string): boolean {
  return PATTERNS.some((pattern) => pattern.test(text));
}
