// Per MCP server: which tools the owner marks read only (they then run without a confirmation), and the
// optional credential, which is kept only in the computer's encrypted key store and never shown again.
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { apiDelete, apiPut } from "@/lib/api";

interface Server {
  id: string;
  transport: string;
  hasAuth?: boolean;
  discoveredTools: { name: string; description: string; access?: "read" | "write" }[];
}

export function McpAccess<T extends Server>({ server, onChanged }: { server: T; onChanged: (s: T) => void }) {
  const [token, setToken] = React.useState("");
  const base = `/api/mcp-hub/servers/${encodeURIComponent(server.id)}`;
  async function apply(r: Promise<{ ok: boolean; data: { server?: T }; error?: string }>) {
    const got = await r;
    if (!got.ok || !got.data.server) return void toast.error(got.error || "Could not save.");
    // A removed credential leaves no field behind, so it is cleared here.
    onChanged({ ...got.data.server, hasAuth: got.data.server.hasAuth === true });
    setToken("");
  }
  return (
    <details className="mb-3 text-xs">
      <summary className="cursor-pointer">Access and credential{server.hasAuth ? " (credential saved)" : ""}</summary>
      <div className="mt-2 grid gap-2">
        <p className="text-muted-foreground">A tool you have not marked read only asks for your confirmation before each call. Mark one only when you know it changes nothing.</p>
        {server.discoveredTools.map((t) => (
          <label key={t.name} className="flex items-center justify-between gap-3">
            <span className="min-w-0 font-mono break-all">{t.name}</span>
            <span className="flex shrink-0 items-center gap-2">
              Read only
              <Switch checked={t.access === "read"} onCheckedChange={(v) => void apply(apiPut<{ server?: T }>(`${base}/access`, { toolName: t.name, access: v ? "read" : "write" }))} />
            </span>
          </label>
        ))}
        {server.transport !== "stdio" && (
          <div className="flex flex-wrap gap-2">
            <Input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder={server.hasAuth ? "Enter a new token to replace the saved one" : "Bearer token (optional)"} aria-label="Bearer token" className="h-8 min-w-52 flex-1" />
            <Button type="button" size="sm" disabled={!token.trim()} onClick={() => void apply(apiPut<{ server?: T }>(`${base}/credential`, { token }))}>Save token</Button>
            {server.hasAuth && <Button type="button" size="sm" variant="outline" onClick={() => void apply(apiDelete<{ server?: T }>(`${base}/credential`))}>Remove token</Button>}
          </div>
        )}
      </div>
    </details>
  );
}
