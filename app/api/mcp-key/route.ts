import { userIdFromRequest } from "@/lib/auth";
import { keyOfUser, removeKey, replaceKey } from "@/lib/mcp";

/**
 * The owner's link for Claude or ChatGPT, managed from /connect (opened from Bubble with the user's JWT).
 * GET: whether there is a link, and since when (the key itself is not kept).
 * POST { bubble_env }: a new link; the old one stops working.
 * DELETE: disconnect.
 */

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
    return Response.json({ ok: true, link: `${new URL(req.url).origin}/api/mcp/${key}` });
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
