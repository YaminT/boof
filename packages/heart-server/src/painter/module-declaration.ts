import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import { safeModuleFolder, validateSections } from "./sections.js";
import type { PainterSection } from "./owner-store.js";
const sectionId = z.string().regex(/^sec_[a-z0-9_-]{1,120}$/);
const declaration = z.strictObject({
  version: z.literal(1),
  modules: z
    .array(
      z.strictObject({
        id: sectionId,
        name: z.string().trim().min(1).max(120),
        purpose: z
          .string()
          .max(500)
          .refine((v) => !/[\x00-\x1f]/.test(v)),
        parentId: sectionId.nullable().optional(),
        bindings: z.array(z.string().refine(safeModuleFolder)).max(500),
      }),
    )
    .max(5000),
});
export type ModuleDeclaration =
  | { status: "absent" }
  | { status: "invalid"; error: string }
  | { status: "valid"; revision: string; sections: PainterSection[] };
/** JSON metadata only. Refuses links, special files, oversized input and ambiguous ownership. */
export async function readModuleDeclaration(root: string): Promise<ModuleDeclaration> {
  let handle;
  try {
    handle = await open(
      join(root, "painter.modules.json"),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const before = await handle.stat();
    if (!before.isFile() || before.nlink !== 1 || before.size > 262144)
      throw new Error("unsafe declaration");
    const buffer = Buffer.alloc(262145);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, null);
      if (!bytesRead) break;
      total += bytesRead;
    }
    if (total > 262144) throw new Error("oversized declaration");
    const after = await handle.stat();
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs)
      throw new Error("declaration changed");
    const bytes = buffer.subarray(0, total);
    let input: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    // The source sample uses nested sections/folders; normalize to the same flat contract.
    if (input && typeof input === "object" && "sections" in input) {
      const root = z
        .strictObject({ version: z.literal(1), sections: z.array(z.unknown()).max(5000) })
        .parse(input);
      const modules: unknown[] = [];
      const visit = (value: unknown, parentId: string | null, depth: number) => {
        if (depth > 64 || modules.length >= 5000) throw new Error("declaration hierarchy limit");
        const section = z
          .strictObject({
            id: sectionId,
            name: z.string(),
            purpose: z.string(),
            folders: z.array(z.string()).max(500).optional(),
            children: z.array(z.unknown()).max(5000).optional(),
          })
          .parse(value);
        modules.push({
          id: section.id,
          name: section.name,
          purpose: section.purpose,
          parentId,
          bindings: section.folders ?? [],
        });
        for (const child of section.children ?? []) visit(child, section.id, depth + 1);
      };
      for (const section of root.sections) visit(section, null, 0);
      input = { version: 1, modules };
    }
    const parsed = declaration.parse(input);
    const sections = parsed.modules.map((m) => ({
      id: m.id,
      label: m.name,
      purpose: m.purpose,
      parentId: m.parentId ?? null,
      bindings: m.bindings,
      members: [],
      assignments: [],
      exclusions: [],
      seedOrigin: "declaration",
    }));
    validateSections(sections);
    return {
      status: "valid",
      revision: createHash("sha256").update(bytes).digest("hex"),
      sections,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "absent" };
    return {
      status: "invalid",
      error:
        "Invalid painter.modules.json: expected bounded version 1 metadata with safe folders, unique bindings and acyclic parents. Previous module map retained.",
    };
  } finally {
    await handle?.close();
  }
}
