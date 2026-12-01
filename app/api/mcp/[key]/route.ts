import { callTool, INSTRUCTIONS, ownerOfKey, PROTOCOL_VERSIONS, SERVER_INFO, TOOLS } from "@/lib/mcp";
import type { KeyRow } from "@/lib/mcp";

/**
 * POST /api/mcp/<key> — the address an owner pastes into Claude or ChatGPT as a custom connector.
 * The key in the address is the account (lib/mcp.ts). No sessions and no stream: each request stands alone.
 */

// One AI turn (up to three model calls) and the save in Bubble.
export const maxDuration = 60;

const MAX_BATCH = 10;

type Props = { params: Promise<{ key: string }> };
type RpcRequest = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

const HEADERS = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version",
};

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: HEADERS });
const result = (id: RpcRequest["id"], value: unknown) => ({ jsonrpc: "2.0", id: id ?? null, result: value });
const failure = (id: RpcRequest["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

export function OPTIONS() {
  return new Response(null, { status: 204, headers: HEADERS });
}

export const GET = () => new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
export const DELETE = () => new Response(null, { status: 405, headers: { Allow: "POST" } });

export async function POST(req: Request, { params }: Props) {
  let owner: KeyRow | null;
  try {
    owner = await ownerOfKey((await params).key);
  } catch (err) {
    console.error("[mcp] key lookup:", err instanceof Error ? err.message : err);
    return reply(failure(null, -32603, "Tiktok is not available right now. Try again."), 503);
  }
  if (!owner) return reply(failure(null, -32001, "This Tiktok link is not valid. Make a new one inside the Tiktok app (tik-tok.co.il)."), 401);

  let body: RpcRequest | RpcRequest[];
  try {
    body = (await req.json()) as RpcRequest | RpcRequest[];
  } catch {
    return reply(failure(null, -32700, "Parse error"), 400);
  }

  // A batch is how one request could carry hundreds of paid calls. Claude and ChatGPT send one message
  // per request; an older client may still group its handshake, so a short batch with one tool call passes.
  if (Array.isArray(body) && (body.length > MAX_BATCH || body.filter((m) => m?.method === "tools/call").length > 1)) {
    return reply(failure(null, -32600, `Send one tool call per request (at most ${MAX_BATCH} messages in a batch).`), 400);
  }

  const handle = async (m: RpcRequest) => {
    if (!m || typeof m !== "object" || Array.isArray(m)) return failure(null, -32600, "Invalid Request");
    // A notification gets no answer.
    if (m.id === undefined || m.id === null) return null;
    try {
      switch (m.method) {
        case "initialize": {
          const asked = typeof m.params?.protocolVersion === "string" ? m.params.protocolVersion : "";
          return result(m.id, {
            protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: SERVER_INFO,
            instructions: INSTRUCTIONS,
          });
        }
        case "ping":
          return result(m.id, {});
        case "tools/list":
          return result(m.id, { tools: TOOLS });
        case "tools/call": {
          const name = String(m.params?.name ?? "");
          const args = (m.params?.arguments ?? {}) as Record<string, unknown>;
          return result(m.id, await callTool(owner, name, args));
        }
        case "resources/list":
          return result(m.id, { resources: [] });
        case "prompts/list":
          return result(m.id, { prompts: [] });
        default:
          return failure(m.id, -32601, `Method not found: ${m.method}`);
      }
    } catch (err) {
      console.error("[mcp] error:", err instanceof Error ? err.message : err);
      return result(m.id, { content: [{ type: "text", text: "משהו השתבש בצד של תיקתוק, ולא ברור אם הפעולה נשמרה. בדקו באפליקציה לפני שמנסים שוב." }], isError: true });
    }
  };

  if (Array.isArray(body)) {
    const answers = [];
    for (const m of body) {
      const a = await handle(m);
      if (a) answers.push(a);
    }
    return answers.length ? reply(answers) : new Response(null, { status: 202, headers: HEADERS });
  }
  const answer = await handle(body);
  return answer ? reply(answer) : new Response(null, { status: 202, headers: HEADERS });
}
