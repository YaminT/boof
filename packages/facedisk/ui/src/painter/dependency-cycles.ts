/** Strongly connected components of a complete directed partition, in its stable axis order. */
export function dependencyCycles(
  ids: readonly string[],
  rows: ReadonlyArray<{ fromId: string; toId: string }>,
): string[][] {
  const adjacency = new Map(ids.map((id) => [id, [] as string[]]));
  for (const row of rows) adjacency.get(row.fromId)?.push(row.toId);
  let next = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const active = new Set<string>();
  const components: string[][] = [];
  const visit = (id: string) => {
    index.set(id, next);
    low.set(id, next++);
    stack.push(id);
    active.add(id);
    for (const to of adjacency.get(id) ?? []) {
      if (!index.has(to)) {
        visit(to);
        low.set(id, Math.min(low.get(id)!, low.get(to)!));
      } else if (active.has(to)) low.set(id, Math.min(low.get(id)!, index.get(to)!));
    }
    if (low.get(id) !== index.get(id)) return;
    const component: string[] = [];
    let member: string;
    do {
      member = stack.pop()!;
      active.delete(member);
      component.push(member);
    } while (member !== id);
    if (component.length > 1) components.push(ids.filter((node) => component.includes(node)));
  };
  for (const id of ids) if (!index.has(id)) visit(id);
  return components.sort((a, b) => ids.indexOf(a[0]!) - ids.indexOf(b[0]!));
}
