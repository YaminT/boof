import { useEffect, useState } from "react";
import { api } from "../api.js";
import type { PainterRequest } from "../api-types.js";

export type QueryState<T> = { data?: T; error?: string; loading: boolean };

/**
 * One read-only Painter request, aborted when the request changes or the view unmounts. A result is
 * only returned for the request that produced it, so a slow answer never shows under a newer scope.
 */
export function usePainterQuery<T>(
  pid: string,
  request: PainterRequest | null,
  version = 0,
): QueryState<T> {
  const key = request ? `${version}:${JSON.stringify(request)}` : "";
  const [state, setState] = useState<{ key: string; data?: T; error?: string }>({ key: "" });
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    api
      .runPainter<T>(pid, request, controller.signal)
      .then((response) => {
        if (!controller.signal.aborted) setState({ key, data: response.result });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState({ key, error: error instanceof Error ? error.message : "Request failed" });
      });
    return () => controller.abort();
    // `key` is the request's identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pid, key]);
  if (!request) return { loading: false };
  if (state.key !== key) return { loading: true };
  return { data: state.data, error: state.error, loading: false };
}
