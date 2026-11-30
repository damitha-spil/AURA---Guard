export interface ApiResponse<T> {
  ok: boolean;
  status: number;
  data: T;
  error?: string;
}

// A reply that is not JSON is never data, even with a 200 status: without the engine,
// the desktop shell's file server answers /api routes with the app's own HTML page.
const NOT_DATA = "The REO engine did not reply. Check that it is running, then restart the app.";

async function readReply<T>(res: Response): Promise<ApiResponse<T>> {
  const text = await res.text();
  let parsed: unknown = {};
  let ok = res.ok;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { error: res.ok ? NOT_DATA : text };
    ok = false;
  }
  const err = typeof (parsed as { error?: string })?.error === "string" ? (parsed as { error: string }).error : undefined;
  return { ok, status: res.status, data: parsed as T, ...(err ? { error: err } : {}) };
}

async function request<T>(url: string, init: RequestInit = {}): Promise<ApiResponse<T>> {
  try {
    const res = await fetch(url, {
      ...init,
      headers: {
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers || {}),
      },
    });
    return await readReply<T>(res);
  } catch (e) {
    return { ok: false, status: 0, data: {} as T, error: (e as Error).message };
  }
}

export const apiGet = <T>(url: string) => request<T>(url, { method: "GET" });
export const apiPost = <T>(url: string, body?: unknown) =>
  request<T>(url, { method: "POST", ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
export const apiPut = <T>(url: string, body: unknown) =>
  request<T>(url, { method: "PUT", body: JSON.stringify(body) });
export const apiPatch = <T>(url: string, body: unknown) =>
  request<T>(url, { method: "PATCH", body: JSON.stringify(body) });
export const apiDelete = <T>(url: string) => request<T>(url, { method: "DELETE" });

export async function streamNdjson(
  url: string,
  body: unknown,
  onEvent: (ev: Record<string, unknown>) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/x-ndjson",
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    const msg = await res.text().catch(() => `HTTP ${res.status}`);
    onEvent({ type: "error", message: msg });
    return;
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        onEvent(JSON.parse(line) as Record<string, unknown>);
      } catch {
        // skip malformed line
      }
    }
  }
}

/** Sends one file's bytes (not JSON) to the engine. The engine needs this exact content type. */
export async function apiUpload<T>(url: string, file: File): Promise<ApiResponse<T>> {
  try {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/octet-stream", "X-File-Type": file.type.slice(0, 100) }, body: file });
    return await readReply<T>(res);
  } catch (e) {
    return { ok: false, status: 0, data: {} as T, error: (e as Error).message };
  }
}
