import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import {
  authorizeProject,
  expandHome,
  hasScope,
  painterSettings,
  securitySettings,
  type Principal,
  type Settings,
  type AuthStore,
} from "@boof/heart";
import { OpError, type ErrorCode } from "../api/errors.js";

export type PainterAction = "read" | "refresh" | "edit" | "source";

export interface PainterAccessRequest {
  principal: Principal;
  projectId: string;
  projectRoot: string;
  settings: Settings;
  action?: PainterAction;
  taskScoped?: boolean;
  /** Already expanded roots from security.allowedProjectRoots. */
  allowedProjectRoots?: readonly string[];
}

/** Resolve a client again before publishing the result of a long-running Painter request. */
export async function currentPainterPrincipal(
  principal: Principal,
  authStore: AuthStore,
): Promise<Principal | null> {
  if (principal.kind !== "client") return principal;
  const client = await authStore.get(principal.id);
  if (
    !client ||
    client.revokedAt ||
    (client.expiresAt !== undefined && Date.parse(client.expiresAt) <= Date.now())
  ) {
    return null;
  }
  return {
    kind: "client",
    id: client.id,
    name: client.name,
    scopes: new Set(client.scopes),
    projects: client.projects === "*" ? "*" : new Set(client.projects),
    trust: client.trust,
    clientKind: client.kind,
    ...(principal.operator ? { operator: true as const } : {}),
    ...(principal.alwaysReview ? { alwaysReview: true as const } : {}),
  };
}

function inside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function deny(status: number, message: string, code: ErrorCode): never {
  throw new OpError(status, message, code);
}

/**
 * Shared Painter policy. Call before looking up project/task data or touching any graph, worker,
 * watcher, edit store, or source file. Each permission is deliberately checked as an AND.
 */
export async function requirePainterAccess(request: PainterAccessRequest): Promise<void> {
  const { principal, projectId, projectRoot, settings } = request;
  if (!painterSettings(settings).enabled) deny(404, "Painter is disabled", "painter_disabled");
  if (!authorizeProject(principal, projectId)) {
    deny(403, "Project is unavailable", "forbidden_project");
  }
  // `defineOp.scope` arrays mean ANY, so do not replace these with an operation scope array.
  if (!hasScope(principal, "projects:read")) {
    deny(403, "Missing required project permission", "forbidden_scope");
  }
  if (!hasScope(principal, "painter:read")) {
    deny(403, "Missing required Painter permission", "forbidden_scope");
  }
  const action = request.action ?? "read";
  const actionScope =
    action === "refresh"
      ? "painter:refresh"
      : action === "edit"
        ? "painter:edit"
        : action === "source"
          ? "painter:source"
          : undefined;
  if (actionScope && !hasScope(principal, actionScope)) {
    deny(403, "Missing required Painter permission", "forbidden_scope");
  }
  if (request.taskScoped && !hasScope(principal, "tasks:read")) {
    deny(403, "Missing required task permission", "forbidden_scope");
  }
  if (action !== "read" && principal.trust !== "trusted") {
    deny(403, "Trusted access is required for this Painter action", "forbidden_trust");
  }

  // Project registration roots constrain every non-operator client, including admin clients.
  // Local browser/CLI administrators and server-verified desktop operator clients keep their
  // existing implicit access, while project membership and scopes above still apply.
  if (request.projectRoot && principal.kind === "client" && principal.operator !== true) {
    const roots = request.allowedProjectRoots ?? securitySettings(settings).allowedProjectRoots;
    let target: string;
    try {
      target = await realpath(projectRoot);
    } catch {
      deny(403, "Project is unavailable", "project_root_not_allowed");
    }
    const resolvedRoots = await Promise.all(
      roots.map(async (root) => realpath(resolve(expandHome(root))).catch(() => null)),
    );
    if (!resolvedRoots.some((root) => root !== null && inside(root, target))) {
      deny(403, "Project is unavailable", "project_root_not_allowed");
    }
  }
}
