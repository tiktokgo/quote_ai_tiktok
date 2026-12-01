import { userIdFromRequest } from "@/lib/auth";
import { keyOfUser, removeKey, replaceKey } from "@/lib/mcp";

/**
 * The owner's link for Claude or ChatGPT, managed from /connect (opened from Bubble with the user's JWT).
 * GET: whether there is a link, and since when (the key itself is not kept).
 * POST { bubble_env }: a new link; the old one stops working.
 * DELETE: disconnect.
 */

const PUBLIC_ORIGIN = process.env.MCP_PUBLIC_ORIGIN || "https://bot.tik-tok.co.il";

const fail = (err: unknown) => {
  console.error("[mcp-key] error:", err instanceof Error ? err.message : err);
  return Response.json({ ok: false, message: "failed" }, { status: 500 });
};

export async function GET(req: Request) {
  const auth = userIdFromRequest(req);
  if (!auth.ok) return Response.json({ ok: false, message: "Unauthorized" }, { status: 401 });
  try {
    const row = await keyOfUser(auth.userId);
    return Response.json({ ok: true, connected: !!row, createdAt: row?.created_at ?? null, lastUsedAt: row?.last_used_at ?? null });
  } catch (err) {
    return fail(err);
  }
}

export async function POST(req: Request) {
  const auth = userIdFromRequest(req);
  if (!auth.ok) return Response.json({ ok: false, message: "Unauthorized" }, { status: 401 });
  try {
    const body = (await req.json().catch(() => ({}))) as { bubble_env?: string };
    const key = await replaceKey(auth.userId, body.bubble_env === "test" ? "test" : "live");
    // On Vercel the link always points at the public address, whatever host the request came in on
    // (a deployment's own *.vercel.app address would give a link that dies with that deployment).
    const origin = process.env.VERCEL ? PUBLIC_ORIGIN : new URL(req.url).origin;
    return Response.json({ ok: true, link: `${origin}/api/mcp/${key}` });
  } catch (err) {
    return fail(err);
  }
}

export async function DELETE(req: Request) {
  const auth = userIdFromRequest(req);
  if (!auth.ok) return Response.json({ ok: false, message: "Unauthorized" }, { status: 401 });
  try {
    await removeKey(auth.userId);
    return Response.json({ ok: true });
  } catch (err) {
    return fail(err);
  }
}
