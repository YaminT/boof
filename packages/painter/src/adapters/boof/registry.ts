export interface RegistryOperationFact {
  name: string;
  scope: string;
  projectScoped: boolean;
  method: string;
  path: string;
  inputFields: string[];
}

/** Extract one bounded defineOp REST declaration without evaluating registry code. */
export function extractRegistryOperation(
  source: string,
  operationName: string,
): RegistryOperationFact | undefined {
  if (source.length > 2_000_000) return undefined;
  const escaped = operationName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const marker = new RegExp(`name\\s*:\\s*["']${escaped}["']`).exec(source);
  if (!marker) return undefined;
  const start = source.lastIndexOf("defineOp(", marker.index);
  if (start < 0 || marker.index - start > 1000) return undefined;
  const end = source.indexOf("export const ", marker.index + marker[0].length);
  const block = source.slice(start, end >= 0 ? end : Math.min(source.length, start + 12_000));
  const scope = block.match(/scope\s*:\s*["']([^"']+)["']/)?.[1];
  const rest = block.match(
    /rest\s*:\s*\{\s*method\s*:\s*["']([A-Z]+)["']\s*,\s*path\s*:\s*["']([^"']+)["']/,
  );
  const inputBlock =
    block.match(/input\s*:\s*z\.strictObject\s*\(\s*\{([\s\S]{0,1800}?)\}\s*\)/)?.[1] ?? "";
  if (!scope || !rest) return undefined;
  return {
    name: operationName,
    scope,
    projectScoped: /projectScoped\s*:\s*true/.test(block),
    method: rest[1]!,
    path: rest[2]!,
    inputFields: ["projectId", "taskId", "path", "context", "maxBytes"].filter((key) =>
      new RegExp(`\\b${key}\\s*:`).test(inputBlock),
    ),
  };
}
