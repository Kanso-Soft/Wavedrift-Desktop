import { useEffect, useRef, useState } from "react";
import { library } from "../api";
import type { FacetFilter, FacetKind, FacetValue } from "../types";

/** Fetches one facet pane's distinct values — shared by Studio's
 * `FacetColumn` and Showcase's entity grid, which used to each hand-roll
 * this fetch independently (Showcase's copy additionally dropped the
 * active `filters` entirely, so browsing e.g. Artists while a Genre filter
 * was active silently ignored it — the backend's `facet_values` already
 * defensively excludes a pane's own kind from whatever filters it's given,
 * see query.rs, so callers don't need to self-exclude before calling this). */
export function useFacetValues(
  kind: FacetKind | null,
  search: string | undefined,
  filters: FacetFilter[],
  libraryVersion?: number,
): { items: FacetValue[]; loading: boolean } {
  const [items, setItems] = useState<FacetValue[]>([]);
  const [loading, setLoading] = useState(kind != null);

  const queryKey = `${kind}:${search || ""}:${JSON.stringify(filters)}`;
  const prevQueryKeyRef = useRef(queryKey);

  useEffect(() => {
    if (kind == null) return;
    let active = true;
    prevQueryKeyRef.current = queryKey;

    setLoading(true);
    library.facetValues(kind, { search: search || undefined, filters }).then((v) => {
      if (active) {
        setItems(v);
        setLoading(false);
      }
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, search, JSON.stringify(filters), libraryVersion, queryKey]);

  return { items, loading };
}
