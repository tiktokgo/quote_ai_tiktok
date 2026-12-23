import { safeEqual } from "@/lib/auth";
import {
  createTemplate,
  envConfig,
  GraphError,
  listTemplates,
  normalizePhone,
  sendTemplate,
  sendText,
  validTemplateName,
} from "@/lib/wa-cloud/graph";
import { recentMessages, saveMessage } from "@/lib/wa-cloud/store";
import { getBusiness, getConversation, pauseForOwner, resetConversation, saveBusiness } from "@/lib/wa-cloud/receptionist/db";
import { PROFESSIONS, GENERAL } from "@/lib/wa-cloud/receptionist/professions";

/**
 * Back end of the /wa-cloud demo page (App Review videos). Closed with WA_CLOUD_DEMO_KEY (header x-demo-key).
 * Uses only the env test number and WhatsApp account — never ManyChat or Tiktok's own number.
 * POST { action: "send_template" | "send_text" | "messages" | "create_template" | "list_templates"
 *        | "receptionist" | "save_business" | "reset_conversation", ... }
 * send_text is the owner writing himself, so the receptionist pauses in that conversation (2 hours).
 */

export const dynamic = "force-dynamic";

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
  const str = (k: string) => (typeof b[k] === "string" ? (b[k] as string).trim() : "");

  try {
    switch (b.action) {
      case "send_template": {
        const to = normalizePhone(str("to"));
        if (!to) return json({ error: "bad_phone" }, 400);
        const name = str("name") || "hello_world";
        const language = str("language") || "en_US";
        if (!validTemplateName(name) || !/^[a-z]{2}(_[A-Z]{2})?$/.test(language)) return json({ error: "bad_template" }, 400);
        const id = await sendTemplate(cfg, to, name, language);
        await saveMessage({ phone_number_id: cfg.phoneNumberId, customer: to, direction: "out", kind: "template", body: `[${name}]`, wa_message_id: id });
        return json({ ok: true, id });
      }
      case "send_text": {
        const to = normalizePhone(str("to"));
        const text = str("text");
        if (!to) return json({ error: "bad_phone" }, 400);
        if (!text || text.length > 4096) return json({ error: "bad_text" }, 400);
        const id = await sendText(cfg, to, text);
        await saveMessage({ phone_number_id: cfg.phoneNumberId, customer: to, direction: "out", kind: "text", body: text, wa_message_id: id });
        await pauseForOwner(cfg.phoneNumberId, to).catch((e) => console.error("wa-cloud pause:", e instanceof Error ? e.message : e));
        return json({ ok: true, id });
      }
      case "messages": {
        const to = normalizePhone(str("to"));
        if (!to) return json({ error: "bad_phone" }, 400);
        return json({ ok: true, messages: await recentMessages(cfg.phoneNumberId, to) });
      }
      case "create_template": {
        const name = str("name");
        const text = str("text");
        const language = str("language") || "he";
        if (!validTemplateName(name)) return json({ error: "bad_template_name" }, 400);
        if (!text || text.length > 1024 || /\{\{/.test(text)) return json({ error: "bad_text" }, 400);
        if (!/^[a-z]{2}(_[A-Z]{2})?$/.test(language)) return json({ error: "bad_language" }, 400);
        const r = await createTemplate(cfg, { name, language, category: "UTILITY", body: text });
        return json({ ok: true, id: r.id, status: r.status });
      }
      case "receptionist": {
        const to = normalizePhone(str("to"));
        const [business, conversation] = await Promise.all([
          getBusiness(cfg.phoneNumberId),
          to ? getConversation(cfg.phoneNumberId, to) : Promise.resolve(null),
        ]);
        return json({ ok: true, business, conversation, professions: [...PROFESSIONS, GENERAL].map((p) => ({ key: p.key, label: p.label })) });
      }
      case "save_business": {
        const company = str("company_name");
        const profession = str("profession");
        if (!company || company.length > 120) return json({ error: "bad_company" }, 400);
        if (![...PROFESSIONS, GENERAL].some((p) => p.key === profession)) return json({ error: "bad_profession" }, 400);
        const rules = str("rules").slice(0, 2000);
        const extra = str("extra_questions").slice(0, 1000);
        const bubbleUser = str("bubble_user_id");
        if (bubbleUser && !/^\d{10,16}x\d{6,24}$/.test(bubbleUser)) return json({ error: "bad_bubble_user_id" }, 400);
        await saveBusiness({
          phone_number_id: cfg.phoneNumberId,
          company_name: company,
          profession,
          rules,
          extra_questions: extra,
          assistant_name: str("assistant_name").slice(0, 30),
          enabled: b.enabled === true,
          bubble_user_id: bubbleUser || null,
        });
        return json({ ok: true });
      }
      case "reset_conversation": {
        const to = normalizePhone(str("to"));
        if (!to) return json({ error: "bad_phone" }, 400);
        await resetConversation(cfg.phoneNumberId, to);
        return json({ ok: true });
      }
      case "list_templates":
        return json({ ok: true, templates: await listTemplates(cfg) });
      default:
        return json({ error: "bad_action" }, 400);
    }
  } catch (e) {
    if (e instanceof GraphError) return json({ error: "meta", detail: e.detail }, 502);
    console.error("wa-cloud demo:", e instanceof Error ? e.message : e);
    return json({ error: "server" }, 500);
  }
}
