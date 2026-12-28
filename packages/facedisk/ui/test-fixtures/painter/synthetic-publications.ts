// Disposable synthetic publications for the Painter browser suite. They are published into a
// temp data root and served through the real PainterService; no UI graph is hand-built.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

type Json = Record<string, unknown>;
const emptyCoverage = (eligible: number) => ({
  files: {
    eligible,
    parsed: eligible,
    partial: 0,
    unsupported: 0,
    excluded: 0,
    skipped: 0,
    failed: 0,
  },
  unresolved: [],
});
const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9_-]/g, "-");
const pkgId = (name: string) => `n_pkg_${name.replaceAll("@", "").replaceAll("/", "_")}`;

export async function f13Graph(): Promise<Json> {
  const expected = JSON.parse(
    await readFile(
      fileURLToPath(
        new URL("../../../../painter/fixtures/boof-local-declarations.json", import.meta.url),
      ),
      "utf8",
    ),
  ) as { expectedLocalTargetsByPackage: Record<string, string[]> };
  const names = Object.keys(expected.expectedLocalTargetsByPackage).sort();
  const nodes: Json[] = [{ id: "n_root", kind: "project", label: "Boof F13", evidence: [] }];
  for (const name of names)
    nodes.push({
      id: pkgId(name),
      parent: "n_root",
      kind: "package",
      label: name,
      packageKey: name,
      evidence: [],
    });
  const server = pkgId("@boof/heart-server");
  nodes.push({ id: "n_srcdir", parent: server, kind: "module", label: "src", evidence: [] });
  for (const file of ["doctor.ts", "plan-service.ts", "service.ts", "model-details.ts"])
    nodes.push({
      id: `n_${slug(file)}`,
      parent: "n_srcdir",
      kind: "file",
      label: file,
      role: "production",
      codeRole: "service",
      evidence: [],
    });
  nodes.push({
    id: "n_private-helper-ts",
    parent: "n_srcdir",
    kind: "file",
    label: "private-helper.ts",
    role: "production",
    codeRole: "module",
    evidence: [],
  });
  const rel = (id: string, from: string, to: string, kind: string, operationKey: string) => ({
    id: `r_${slug(id)}`,
    from,
    to,
    kind,
    operationKey,
    basis: "parsed",
    evidence: [],
  });
  const relations = names.flatMap((source) =>
    expected.expectedLocalTargetsByPackage[source]!.map((target, index) =>
      rel(
        `dep-${source}-${index}`,
        pkgId(source),
        pkgId(target),
        "package-dependency",
        `${source}>${target}`,
      ),
    ),
  );
  relations.push(
    rel("plan-service-type", "n_plan-service-ts", "n_service-ts", "import-type", "TaskService"),
    rel("service-doctor", "n_service-ts", "n_doctor-ts", "import", "doctor imports"),
    rel("service-plan", "n_service-ts", "n_plan-service-ts", "import", "PlanService"),
  );
  return {
    schema: 2,
    engine: "fixture",
    rules: [],
    inputHash: "f13",
    nodes,
    relations,
    evidence: [],
    coverage: emptyCoverage(5),
  };
}

export function f14Graph(length = 120): Json {
  const nodes: Json[] = [{ id: "n_root", kind: "project", label: "Chain F14", evidence: [] }];
  const relations: Json[] = [];
  for (let i = 0; i < length; i++) {
    const n = String(i).padStart(3, "0");
    nodes.push({
      id: `n_svc${n}`,
      parent: "n_root",
      kind: "service",
      label: `service-${n}`,
      evidence: [],
    });
    if (i > 0)
      relations.push({
        id: `r_chain${n}`,
        from: `n_svc${String(i - 1).padStart(3, "0")}`,
        to: `n_svc${n}`,
        kind: "call",
        operationKey: `call-${n}`,
        basis: "parsed",
        evidence: [],
      });
  }
  return {
    schema: 2,
    engine: "fixture",
    rules: [],
    inputHash: "f14",
    nodes,
    relations,
    evidence: [],
    coverage: emptyCoverage(length),
  };
}
