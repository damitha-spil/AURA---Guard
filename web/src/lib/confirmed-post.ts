// Sends a request the engine may ask the owner to confirm. The engine answers 409 with a one-time token and a
// plain description of what would be sent where; nothing is sent until the owner confirms in the dialog
// (components/app/confirm-send.tsx) and the same request goes again with that token.
import { apiPost, streamNdjson, type ApiResponse } from "./api.ts";

export interface ConfirmAsk { token: string; what: string; where: string; sends: string }

type Asker = (ask: ConfirmAsk) => Promise<boolean>;
let asker: Asker | null = null;
export function setConfirmAsker(fn: Asker | null): void {
  asker = fn;
}

export const CANCELLED = "Cancelled. Nothing was sent.";
export const confirmOf = (v: unknown): ConfirmAsk | null => {
  const c = (v as { confirm?: Partial<ConfirmAsk> } | null)?.confirm;
  return c && typeof c.token === "string" ? { token: c.token, what: String(c.what ?? ""), where: String(c.where ?? ""), sends: String(c.sends ?? "") } : null;
};

export async function confirmedPost<T>(url: string, body: Record<string, unknown>): Promise<ApiResponse<T>> {
  const first = await apiPost<T>(url, body);
  const ask = first.status === 409 ? confirmOf(first.data) : null;
  if (!ask) return first;
  if (!asker || !(await asker(ask))) return { ok: false, status: 0, data: {} as T, error: CANCELLED };
  return apiPost<T>(url, { ...body, confirmToken: ask.token });
}

export async function confirmedStream(url: string, body: Record<string, unknown>, onEvent: (ev: Record<string, unknown>) => void, signal?: AbortSignal): Promise<void> {
  let ask: ConfirmAsk | null = null;
  await streamNdjson(url, body, (ev) => {
    if (ev["type"] === "error" && typeof ev["message"] === "string") {
      try { ask = confirmOf(JSON.parse(ev["message"])); } catch { ask = null; }
      if (ask) return;
    }
    onEvent(ev);
  }, signal);
  const pending = ask as ConfirmAsk | null;
  if (!pending) return;
  if (!asker || !(await asker(pending))) return onEvent({ type: "error", error: CANCELLED, message: CANCELLED });
  await streamNdjson(url, { ...body, confirmToken: pending.token }, onEvent, signal);
}
