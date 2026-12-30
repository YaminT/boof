import { mkdtemp, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { readModuleDeclaration } from "./module-declaration.js";
it("reads versioned metadata and reports unsafe, overlapping and oversized declarations", async () => {
  const root = await mkdtemp(join(tmpdir(), "painter-declaration-"));
  try {
    expect(await readModuleDeclaration(root)).toEqual({ status: "absent" });
    const path = join(root, "painter.modules.json");
    const module = {
      id: "sec_cart",
      name: "Cart",
      purpose: "Collect items",
      parentId: null,
      bindings: ["src/cart"],
    };
    await writeFile(path, JSON.stringify({ version: 1, modules: [module] }));
    expect(await readModuleDeclaration(root)).toMatchObject({
      status: "valid",
      sections: [{ id: "sec_cart", label: "Cart", bindings: ["src/cart"] }],
    });
    for (const modules of [
      [{ ...module, bindings: ["../outside"] }],
      [module, { ...module, id: "sec_other" }],
      [{ ...module, parentId: "sec_cart" }],
    ]) {
      await writeFile(path, JSON.stringify({ version: 1, modules }));
      expect(await readModuleDeclaration(root)).toMatchObject({ status: "invalid" });
    }
    await writeFile(path, " ".repeat(262145));
    expect(await readModuleDeclaration(root)).toMatchObject({ status: "invalid" });
    await rm(path);
    await symlink("/dev/null", path);
    expect(await readModuleDeclaration(root)).toMatchObject({ status: "invalid" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("normalizes the sample's nested sections/folders format", async () => {
  const root = await mkdtemp(join(tmpdir(), "painter-nested-"));
  try {
    await writeFile(
      join(root, "painter.modules.json"),
      JSON.stringify({
        version: 1,
        sections: [
          {
            id: "sec_parent",
            name: "Parent",
            purpose: "Parent purpose",
            children: [
              { id: "sec_child", name: "Child", purpose: "Child purpose", folders: ["src/child"] },
            ],
          },
        ],
      }),
    );
    expect(await readModuleDeclaration(root)).toMatchObject({
      status: "valid",
      sections: [
        { id: "sec_parent", parentId: null },
        { id: "sec_child", parentId: "sec_parent", bindings: ["src/child"] },
      ],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
