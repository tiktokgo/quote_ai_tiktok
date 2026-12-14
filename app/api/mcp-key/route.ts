import { connectToken, isConnected, keyOfUser, removeKey, replaceKey, scopesOf, setScopes } from "@/lib/mcp";

/**
 * The owner's link for Claude or ChatGPT, managed from /connect.
 * Only with the connect page's own token (Authorization: Bearer; /api/token with scope "mcp"):
 * a chat token is refused. The user and the Bubble environment come from that token, never from the body.
 * GET: whether there is a link, and since when (the key itself is not kept).
 * POST: a new link; the old one stops working.
 * PATCH: the switches { create, read, invoices }: what the link may do.
 * DELETE: disconnect.
 */

const PUBLIC_ORIGIN = process.env.MCP_PUBLIC_ORIGIN || "https://bot.tik-tok.co.il";

const who = (req: Request) => connectToken(req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "");
const refuse = () => Response.json({ ok: false, message: "Unauthorized" }, { status: 401 });

const fail = (err: unknown) => {
  console.error("[mcp-key] error:", err instanceof Error ? err.message : err);
  return Response.json({ ok: false, message: "failed" }, { status: 500 });
};

export async function GET(req: Request) {
  const auth = who(req);
  if (!auth) return refuse();
  try {
    const row = await keyOfUser(auth.userId);
    return Response.json({ ok: true, connected: isConnected(row), createdAt: isConnected(row) ? row?.created_at ?? null : null, lastUsedAt: isConnected(row) ? row?.last_used_at ?? null : null, scopes: scopesOf(row) });
  } catch (err) {
    return fail(err);
  }
}

export async function POST(req: Request) {
  const auth = who(req);
  if (!auth) return refuse();
  try {
    const key = await replaceKey(auth.userId, auth.env);
    // On Vercel the link always points at the public address, whatever host the request came in on
    // (a deployment's own *.vercel.app address would give a link that dies with that deployment).
    const origin = process.env.VERCEL ? PUBLIC_ORIGIN : new URL(req.url).origin;
    return Response.json({ ok: true, link: `${origin}/api/mcp/${key}` });
  } catch (err) {
    return fail(err);
  }
}

export async function PATCH(req: Request) {
  const auth = who(req);
  if (!auth) return refuse();
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const pick = (k: string) => (typeof body[k] === "boolean" ? (body[k] as boolean) : undefined);
    await setScopes(auth.userId, { create: pick("create"), read: pick("read"), invoices: pick("invoices") });
    return Response.json({ ok: true, scopes: scopesOf(await keyOfUser(auth.userId)) });
  } catch (err) {
    return fail(err);
  }
}

export async function DELETE(req: Request) {
  const auth = who(req);
  if (!auth) return refuse();
  try {
    await removeKey(auth.userId);
    return Response.json({ ok: true });
  } catch (err) {
    return fail(err);
  }
}
