import { useEffect, useState } from "react";
import { api } from "../api.js";
import type {
  PainterDependencyMatrix,
  PainterDependencyMatrixRequest,
  PainterDependencyNeighbors,
  PainterDependencyNeighborsRequest,
} from "../api-types.js";

type Result = PainterDependencyMatrix | PainterDependencyNeighbors;
type Request = PainterDependencyMatrixRequest | PainterDependencyNeighborsRequest;

/** A snapshot-bound collection. Never combine pages from different revisions or partitions. */
export function useDependencyPages<T extends Result>(pid: string, request: Request | null) {
  const key = JSON.stringify([pid, request]);
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<{ key: string; data?: T; error?: string }>({ key: "" });
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    setState({ key });
    void (async () => {
      try {
        let complete: Result | undefined;
        let cursor: string | undefined;
        const cursors = new Set<string>();
        do {
          const { result } = await api.runPainter<T>(
            pid,
            { ...request, cursor },
            controller.signal,
          );
          if (controller.signal.aborted) return;
          if (!complete) complete = { ...result, rows: [...result.rows] } as T;
          else {
            if (
              result.digest !== complete.digest ||
              result.ownerRevision !== complete.ownerRevision ||
              result.publication.id !== complete.publication.id
            )
              throw new Error("Dependencies changed while paging. Refresh this view.");
            // Both pages belong to the same discriminated query, checked by the digest.
            (complete.rows as Array<unknown>).push(...result.rows);
          }
          cursor = result.nextCursor;
          if (cursor && cursors.has(cursor))
            throw new Error("Repeated dependency cursor. Refresh this view.");
          if (cursor) cursors.add(cursor);
        } while (cursor);
        if (complete) {
          const total = complete.query === "matrix" ? complete.totalPairs : complete.totalNeighbors;
          if (complete.rows.length !== total)
            throw new Error("Incomplete dependencies. Refresh this view.");
          delete complete.nextCursor;
          setState({ key, data: complete as T });
        }
      } catch (error) {
        if (!controller.signal.aborted)
          setState({
            key,
            error: error instanceof Error ? error.message : "Dependencies unavailable",
          });
      }
    })();
    return () => controller.abort();
    // The serialized request is the identity (callers may build it inline).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, retry]);
  const current = state.key === key ? state : undefined;
  return {
    data: current?.data,
    error: current?.error,
    loading: Boolean(request && !current?.data && !current?.error),
    refresh: () => setRetry((value) => value + 1),
  };
}
