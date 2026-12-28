import { safeEqual } from "@/lib/auth";
import { envConfig } from "@/lib/wa-cloud/graph";
import { runAction } from "@/lib/wa-cloud/actions";

/**
 * Back end of the /wa-cloud demo page (App Review videos). Closed with WA_CLOUD_DEMO_KEY (header x-demo-key).
 * Uses only the env test number and WhatsApp account — never ManyChat or Tiktok's own number.
 * POST { action: "send_template" | "send_text" | "messages" | "create_template" | "list_templates"
 *        | "receptionist" | "save_business" | "reset_conversation"
 *        | "missed_call" | "save_missed_call" | "create_missed_template" | "simulate_missed_call"
 *        | "tts_preview" | "upload_audio", ... }
 * send_text is the owner writing himself, so the receptionist pauses in that conversation (2 hours).
 */

export const dynamic = "force-dynamic";
// Text-to-speech on save / preview takes a few seconds.
export const maxDuration = 30;

const json = (data: unknown, status = 200) => Response.json(data, { status });

export async function POST(req: Request) {
  const demoKey = process.env.WA_CLOUD_DEMO_KEY;
  const cfg = envConfig();
  if (!demoKey || !cfg) return json({ error: "not_configured" }, 503);
  if (!safeEqual(req.headers.get("x-demo-key") ?? "", demoKey)) return json({ error: "unauthorized" }, 401);

  let b: Record<string, unknown>;
  try {
    b = (await req.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "bad_json" }, 400);
  }
  return runAction(b, { cfg, mode: "demo" });
}
