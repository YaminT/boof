import type { Bundle, MapNode, Projection } from "./types.js";

export function visibleHierarchy(projection: Projection, expanded: Set<string>) {
  const byId = new Map(projection.nodes.map((node) => [node.id, node]));
  const children = new Map<string, MapNode[]>();
  for (const node of projection.nodes) {
    if (node.parent) children.set(node.parent, [...(children.get(node.parent) ?? []), node]);
  }
  for (const items of children.values()) items.sort((a, b) => a.label.localeCompare(b.label));
  const visible = new Set<string>();
  const scope = projection.query?.scopeId
    ? byId.get(projection.query.scopeId)
    : projection.nodes.find((node) => node.kind === "project");
  const roots = scope
    ? (children.get(scope.id) ?? [])
    : projection.nodes.filter((node) => !node.parent || !byId.has(node.parent));
  const visit = (node: MapNode) => {
    visible.add(node.id);
    if (expanded.has(node.id)) for (const child of children.get(node.id) ?? []) visit(child);
  };
  roots.forEach(visit);
  const endpoint = (id: string) => {
    let node = byId.get(id);
    const seen = new Set<string>();
    while (node && !visible.has(node.id) && node.parent && !seen.has(node.id)) {
      seen.add(node.id);
      node = byId.get(node.parent);
    }
    return node?.id ?? id;
  };
  const groups = projection.nodes.filter((node) => (children.get(node.id)?.length ?? 0) > 0);
  const bundles = new Map<string, Bundle>();
  for (const bundle of projection.bundles) {
    const fromId = endpoint(bundle.fromId);
    const toId = endpoint(bundle.toId);
    if (fromId === toId) continue;
    const id = `${fromId}->${toId}`;
    const previous = bundles.get(id);
    if (previous) {
      previous.relationIds = [...new Set([...previous.relationIds, ...bundle.relationIds])].sort();
      previous.relationCount += bundle.relationCount;
      previous.operationCount += bundle.operationCount;
      previous.siteCount += bundle.siteCount;
      for (const [kind, count] of Object.entries(bundle.channelCounts))
        previous.channelCounts[kind] = (previous.channelCounts[kind] ?? 0) + count;
    } else
      bundles.set(id, { ...bundle, id, fromId, toId, channelCounts: { ...bundle.channelCounts } });
  }
  return {
    nodes: projection.nodes
      .filter((node) => visible.has(node.id))
      .map((node) => ({
        ...node,
        expandable: (children.get(node.id)?.length ?? 0) > 0 || !!node.memberIds?.length,
        expanded: expanded.has(node.id),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    groups,
    bundles: [...bundles.values()].sort(
      (a, b) => a.fromId.localeCompare(b.fromId) || a.toId.localeCompare(b.toId),
    ),
  };
}

export function strongestConnections(bundles: readonly Bundle[]) {
  const keep = new Set<string>();
  const largest = Math.max(0, ...bundles.map((edge) => edge.relationCount));
  for (const edge of bundles) if (edge.relationCount >= largest * 0.1) keep.add(edge.id);
  for (const [field, endpoint] of [
    ["out", "fromId"],
    ["in", "toId"],
  ] as const) {
    const groups = new Map<string, Bundle[]>();
    for (const edge of bundles) {
      const key = edge[endpoint];
      groups.set(key, [...(groups.get(key) ?? []), edge]);
    }
    for (const values of groups.values())
      values
        .sort((a, b) => b.relationCount - a.relationCount || a.id.localeCompare(b.id))
        .slice(0, 2)
        .forEach((edge) => keep.add(edge.id));
  }
  // Remove a weaker transitive shortcut first: its evidence remains in the full list.
  const shortcuts = bundles.filter((edge) =>
    bundles.some(
      (first) =>
        first.fromId === edge.fromId &&
        first.toId !== edge.toId &&
        first.relationCount > edge.relationCount &&
        bundles.some(
          (second) =>
            second.fromId === first.toId &&
            second.toId === edge.toId &&
            second.relationCount > edge.relationCount,
        ),
    ),
  );
  for (const edge of shortcuts) keep.delete(edge.id);
  const ranked = bundles
    .filter((edge) => keep.has(edge.id))
    .sort((a, b) => b.relationCount - a.relationCount || a.id.localeCompare(b.id));
  // Keep the overview legible on unusually dense package graphs; all remaining edges stay listed.
  return ranked
    .slice(0, 12)
    .sort((a, b) => a.fromId.localeCompare(b.fromId) || a.toId.localeCompare(b.toId));
}
