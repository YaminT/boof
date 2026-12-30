export interface OpenApiHttpOperation {
  method: string;
  path: string;
}

export interface HttpEndpointFact {
  method?: string;
  path?: string;
  origin?: string;
  mounted: boolean;
}

/** Join only fully known endpoints; preserve unknown origin and unmounted receiver states. */
export function matchHttpEndpoint(
  caller: HttpEndpointFact,
  receiver: HttpEndpointFact,
): "match" | "mismatch" | "unknown" {
  if (!caller.method || !caller.path || !receiver.method || !receiver.path) return "unknown";
  if (!receiver.mounted) return "mismatch";
  if (
    caller.method.toUpperCase() !== receiver.method.toUpperCase() ||
    caller.path !== receiver.path
  )
    return "mismatch";
  if (caller.origin === undefined || receiver.origin === undefined) return "unknown";
  return caller.origin === receiver.origin ? "match" : "mismatch";
}

/** Local document comparison only. Missing or malformed documents never imply a match. */
export function compareOpenApiOperation(
  document: unknown,
  operation: OpenApiHttpOperation,
): "match" | "mismatch" | "unknown" {
  if (!document || typeof document !== "object" || !("paths" in document)) return "unknown";
  const paths = (document as { paths?: unknown }).paths;
  if (!paths || typeof paths !== "object") return "unknown";
  const item = (paths as Record<string, unknown>)[operation.path];
  if (!item || typeof item !== "object") return "mismatch";
  return operation.method.toLowerCase() in item ? "match" : "mismatch";
}
