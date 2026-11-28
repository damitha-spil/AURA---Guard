// One MCP connection for a whole run: arguments pass the secret gate, results are masked, every call
// has a time limit, a dropped connection is re-opened once, and a Stop pressed inside the app
// (structuredContent.cancelled) ends the run.

import { maskOutgoing } from "../mask/mask.ts";
import type { ExternalMcpServer, McpClientLike, McpConnectFn } from "../plugins/mcp-hub.ts";
import { MCP_HUB_TIMEOUT_MS } from "../plugins/mcp-hub.ts";
import { maskDeep } from "./safe-out.ts";

export class RunStopped extends Error {
  readonly by: "user" | "app";
  constructor(by: "user" | "app") {
    super(by === "app" ? "Stop was pressed in the app." : "The run was stopped.");
    this.name = "RunStopped";
    this.by = by;
  }
}

export interface BridgeResult { raw: unknown; isError: boolean; text: string }

export interface Bridge {
  tools: Set<string>;
  has: (name: string) => boolean;
  call: (name: string, args?: Record<string, unknown>) => Promise<BridgeResult>;
  close: () => Promise<void>;
}

/** Image blocks are base64: they are kept apart from masking so the pixels are not rewritten. */
function maskResult(res: unknown): unknown {
  const content = (res as { content?: unknown[] } | null)?.content;
  if (!Array.isArray(content)) return maskDeep(res);
  const images = content.filter((c) => (c as { type?: string }).type === "image");
  const rest = maskDeep({ ...(res as object), content: content.filter((c) => (c as { type?: string }).type !== "image") }) as { content: unknown[] };
  return { ...rest, content: [...rest.content, ...images] };
}

export async function openBridge(server: ExternalMcpServer, connectFn: McpConnectFn, signal?: AbortSignal): Promise<Bridge> {
  let client: McpClientLike | null = await connectFn(server);
  let tools: Set<string>;
  try {
    const listed = await client.listTools();
    tools = new Set((listed.tools ?? []).map((t) => t.name ?? "").filter(Boolean));
  } catch (e) {
    await client.close().catch(() => {});
    throw e;
  }
  const once = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    client ??= await connectFn(server);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        client.callTool({ name, arguments: args }),
        new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error("MCP tool call timed out.")), MCP_HUB_TIMEOUT_MS); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    tools,
    has: (n) => tools.has(n),
    async call(name, args = {}) {
      if (signal?.aborted && name !== "ui_end_run") throw new RunStopped("user");
      const masked = maskOutgoing(JSON.stringify(args));
      if (!masked.ok) throw new Error(`Blocked external MCP call: secret detected (${masked.blocked.map((b) => b.kind).join(", ")}).`);
      const safe = JSON.parse(masked.text) as Record<string, unknown>;
      let res: unknown;
      try {
        res = await once(name, safe);
      } catch (e) {
        // Drop the connection. Only a read is repeated: repeating a click could act twice.
        await client?.close().catch(() => {});
        client = null;
        if (name !== "ui_snapshot" && name !== "ui_diagnostics") throw e;
        res = await once(name, safe);
      }
      const out = maskResult(res) as { isError?: boolean; structuredContent?: { cancelled?: boolean }; content?: { text?: string }[] };
      if (out?.structuredContent?.cancelled === true && name !== "ui_end_run") throw new RunStopped("app");
      return { raw: out, isError: out?.isError === true, text: Array.isArray(out?.content) ? out.content.map((c) => c.text ?? "").join("\n") : "" };
    },
    async close() {
      await client?.close().catch(() => {});
      client = null;
    },
  };
}
