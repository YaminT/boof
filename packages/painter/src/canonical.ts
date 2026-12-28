import { createHash } from "node:crypto";

/** Canonical JSON digest for already ordered v2 graph facts. */
export function canonicalDigest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}
