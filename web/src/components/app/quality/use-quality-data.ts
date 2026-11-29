// Loads the saved quality data for one repo and branch. A response that arrives after the selection
// changed is dropped, so one repo's numbers never show under another repo's name.
import * as React from "react";
import { apiGet, type ApiResponse } from "@/lib/api";
import {
  errorTextOf,
  selectionKey,
  type Finding,
  type Loaded,
  type QualitySnapshot,
  type SnapshotSummary,
} from "@/lib/code-quality-types";

export interface QualityData {
  latest: Loaded<QualitySnapshot>;
  history: Loaded<SnapshotSummary[]>;
  findings: Loaded<Finding[]>;
}

const LOADING: Loaded<never> = { kind: "loading" };
const LOADING_ALL: QualityData = { latest: LOADING, history: LOADING, findings: LOADING };

function failure<T>(r: ApiResponse<unknown>): Loaded<T> {
  // A damaged saved store answers 409 and says so. The engine keeps the file as it is.
  const message = errorTextOf(r.error);
  return { kind: "error", message, damaged: r.status === 409 && /damaged/i.test(message) };
}

function latestOf(r: ApiResponse<{ snapshot?: QualitySnapshot }>): Loaded<QualitySnapshot> {
  if (r.ok && r.data.snapshot) return { kind: "ready", value: r.data.snapshot };
  if (r.status === 404) return { kind: "empty", message: "No scan has been saved for this branch yet." };
  return failure(r);
}

function historyOf(r: ApiResponse<{ snapshots?: SnapshotSummary[] }>): Loaded<SnapshotSummary[]> {
  if (r.ok && Array.isArray(r.data.snapshots)) return { kind: "ready", value: r.data.snapshots };
  return failure(r);
}

function findingsOf(r: ApiResponse<{ findings?: Finding[] }>): Loaded<Finding[]> {
  if (r.ok && Array.isArray(r.data.findings)) return { kind: "ready", value: r.data.findings };
  return failure(r);
}

/**
 * Returns the data for the selection and a reload function. Changing repo or branch shows loading until
 * that selection's data arrives. A reload keeps the old values on screen until the new ones land.
 */
export function useQualityData(repoId: string, branch: string): { data: QualityData; reload: () => void } {
  const key = selectionKey(repoId, branch);
  const [version, setVersion] = React.useState(0);
  const [state, setState] = React.useState<{ key: string; data: QualityData }>({ key: "", data: LOADING_ALL });

  React.useEffect(() => {
    if (!repoId || !branch) return;
    let stop = false;
    const q = `repoId=${encodeURIComponent(repoId)}&branch=${encodeURIComponent(branch)}`;
    setState((prev) => (prev.key === key ? prev : { key, data: LOADING_ALL }));
    void Promise.all([
      apiGet<{ snapshot?: QualitySnapshot }>(`/api/code-quality/snapshots/latest?${q}`),
      apiGet<{ snapshots?: SnapshotSummary[] }>(`/api/code-quality/snapshots?${q}`),
      apiGet<{ findings?: Finding[] }>(`/api/code-quality/findings?${q}`),
    ]).then(([latest, history, findings]) => {
      if (stop) return;
      setState({ key, data: { latest: latestOf(latest), history: historyOf(history), findings: findingsOf(findings) } });
    });
    return () => {
      stop = true;
    };
    // version is a reload counter; it is not read in the body on purpose.
  }, [key, repoId, branch, version]);

  const data = state.key === key ? state.data : LOADING_ALL;
  const reload = React.useCallback(() => setVersion((v) => v + 1), []);
  return { data, reload };
}
