import {
  createTemplate,
  type CloudConfig,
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
import { handleMissedCall, recentCalls, saveSettings, settingsOf } from "@/lib/wa-cloud/missed-call/handle";
import { SAY_MAX, sanitizeSettings, TTS_DAILY_LIMIT, ttsUsage, validTemplateText } from "@/lib/wa-cloud/missed-call/settings";
import { allVoices, audioKind, isVoice, MAX_UPLOAD_BYTES, speak, storeAudio } from "@/lib/wa-cloud/missed-call/audio";

/**
 * The actions behind the WhatsApp panels, shared by the demo page (/api/wa-cloud/demo: the env test number,
 * Amit) and the in-app portal (/api/wa-cloud/portal: one business, from its Bubble token).
 * ctx.mode "portal" narrows what a business may do: its Tiktok user comes from the token, the Twilio number
 * is assigned by Tiktok (kept as stored), and the missed-call test goes only to the owner's own mobile.
 * send_text is the owner writing himself, so the receptionist pauses in that conversation (2 hours).
 */

export interface ActionContext {
  cfg: CloudConfig;
  mode: "demo" | "portal";
  /** portal: the Bubble user from the token. */
  userId?: string;
}

const json = (data: unknown, status = 200) => Response.json(data, { status });

export async function runAction(b: Record<string, unknown>, ctx: ActionContext): Promise<Response> {
  const { cfg } = ctx;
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
        const bubbleUser = ctx.mode === "portal" ? ctx.userId ?? "" : str("bubble_user_id");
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
      case "missed_call": {
        const business = await getBusiness(cfg.phoneNumberId);
        return json({
          ok: true,
          has_business: !!business,
          settings: business ? settingsOf(business) : sanitizeSettings({}),
          calls: business ? await recentCalls(cfg.phoneNumberId) : [],
          twilio_ready: !!process.env.TWILIO_AUTH_TOKEN,
          voices: await allVoices(),
        });
      }
      case "save_missed_call": {
        let settings;
        try {
          settings = sanitizeSettings(b.settings);
        } catch (e) {
          return json({ error: e instanceof Error ? e.message : "bad_settings" }, 400);
        }
        if (!validTemplateText(settings.template_text)) return json({ error: "bad_template_text" }, 400);
        // The recording is the server's business: keep the stored one, and make a new one when the line or voice changed.
        const current = await getBusiness(cfg.phoneNumberId);
        const before = current ? settingsOf(current) : null;
        settings.audio_url = before?.audio_url ?? "";
        settings.audio_text = before?.audio_text ?? "";
        settings.preview_url = before?.preview_url ?? "";
        settings.preview_key = before?.preview_key ?? "";
        settings.tts_day = before?.tts_day ?? "";
        settings.tts_count = before?.tts_count ?? 0;
        // The Twilio number is Tiktok's to assign; a business cannot point it elsewhere.
        if (ctx.mode === "portal") settings.twilio_number = before?.twilio_number ?? "";
        let warning: string | undefined;
        if (settings.voice !== "upload") {
          if (!settings.say) {
            settings.audio_url = "";
            settings.audio_text = "";
          } else if (!settings.audio_url || settings.audio_text !== settings.say || before?.voice !== settings.voice) {
            try {
              // The last ▶️ of exactly this line and voice is already stored: use it, don't pay for it twice.
              const previewed = before?.preview_url && before.preview_key === `${settings.voice}\n${settings.say}`;
              const usage = ttsUsage(settings, new Date());
              if (previewed) {
                settings.audio_url = before.preview_url;
                settings.audio_text = settings.say;
              } else if (!usage.allowed) {
                warning = "tts_limit";
              } else {
                settings.audio_url = await storeAudio(cfg.phoneNumberId, await speak(settings.say, settings.voice), "mp3");
                settings.audio_text = settings.say;
                settings.tts_day = usage.today;
                settings.tts_count = usage.used + 1;
              }
            } catch (e) {
              console.error("missed-call tts:", e instanceof Error ? e.message : e);
              warning = "tts_failed";
            }
          }
        } else if (!settings.audio_url) {
          warning = "no_recording";
        }
        try {
          if (!(await saveSettings(cfg.phoneNumberId, settings))) return json({ error: "save_business_first" }, 400);
        } catch (e) {
          if (e instanceof Error && e.message === "twilio_number_taken") return json({ error: "twilio_number_taken" }, 400);
          throw e;
        }
        return json({ ok: true, settings, warning });
      }
      case "tts_preview": {
        // ▶️ in the panel: the line in the chosen voice, before saving.
        const text = str("text").slice(0, SAY_MAX);
        const voice = str("voice");
        if (!text) return json({ error: "bad_text" }, 400);
        if (!isVoice(voice)) return json({ error: "bad_voice" }, 400);
        const business = await getBusiness(cfg.phoneNumberId);
        if (!business) return json({ error: "save_business_first" }, 400);
        const usage = ttsUsage(settingsOf(business), new Date());
        if (!usage.allowed) return json({ error: "tts_limit" }, 429);
        let mp3: Buffer;
        try {
          mp3 = await speak(text, voice);
        } catch (e) {
          console.error("missed-call tts preview:", e instanceof Error ? e.message : e);
          return json({ error: "tts_failed", detail: e instanceof Error ? e.message.slice(0, 200) : "tts_failed" }, 502);
        }
        // Keep this take: "שמירה" right after uses it instead of making (and paying for) it again.
        // Count it before storing: the credits are spent even if storing fails.
        const counted = { ...settingsOf(business), tts_day: usage.today, tts_count: usage.used + 1 };
        try {
          counted.preview_url = await storeAudio(cfg.phoneNumberId, mp3, "mp3");
          counted.preview_key = `${voice}\n${text}`;
        } catch (e) {
          console.error("missed-call preview store:", e instanceof Error ? e.message : e);
        }
        await saveSettings(cfg.phoneNumberId, counted);
        return json({ ok: true, audio: `data:audio/mpeg;base64,${mp3.toString("base64")}`, left: TTS_DAILY_LIMIT - usage.used - 1 });
      }
      case "upload_audio": {
        // The owner's own recording (the panel converts it to WAV in the browser).
        const raw = str("data").replace(/^data:[^,]*,/, "");
        const bytes = Buffer.from(raw, "base64");
        if (!bytes.length || bytes.length > MAX_UPLOAD_BYTES) return json({ error: "bad_audio_size" }, 400);
        const kind = audioKind(bytes);
        if (!kind) return json({ error: "bad_audio_type" }, 400);
        const business = await getBusiness(cfg.phoneNumberId);
        if (!business) return json({ error: "save_business_first" }, 400);
        const settings = { ...settingsOf(business), voice: "upload" as const, audio_url: await storeAudio(cfg.phoneNumberId, bytes, kind), audio_text: "" };
        await saveSettings(cfg.phoneNumberId, settings);
        return json({ ok: true, settings });
      }
      case "create_missed_template": {
        // Submits the business's wording to Meta as a UTILITY template with {{1}} = company name.
        const name = str("name");
        const text = str("text");
        const business = await getBusiness(cfg.phoneNumberId);
        if (!business) return json({ error: "save_business_first" }, 400);
        if (!validTemplateName(name)) return json({ error: "bad_template_name" }, 400);
        if (!validTemplateText(text)) return json({ error: "bad_template_text" }, 400);
        const r = await createTemplate(cfg, { name, language: "he", category: "UTILITY", body: text, example: [business.company_name] });
        return json({ ok: true, id: r.id, status: r.status });
      }
      case "simulate_missed_call": {
        // The WhatsApp half without Twilio: as if `to` called the business and nobody answered.
        const business = await getBusiness(cfg.phoneNumberId);
        if (!business) return json({ error: "save_business_first" }, 400);
        // portal: only to the owner's own mobile (a real WhatsApp is sent).
        const to = ctx.mode === "portal" ? settingsOf(business).owner_phone || null : normalizePhone(str("to"));
        if (!to) return json({ error: ctx.mode === "portal" ? "no_owner_phone" : "bad_phone" }, 400);
        const sid = `SIM${Date.now()}${Math.random().toString(16).slice(2, 8)}`;
        // portal: the owner's own number would be skipped as "owner"; the test pretends a customer called, at any hour,
        // and also before the owner turned the message on (so they can see it first).
        const testBiz = ctx.mode === "portal" ? { ...business, missed_call: { ...settingsOf(business), owner_phone: "", cooldown_days: 0, enabled: true, when: "always" as const } } : business;
        const outcome = await handleMissedCall({ callSid: sid, from: `+${to}`, to: settingsOf(business).twilio_number, forwardedFrom: "" }, testBiz);
        return json({ ok: true, outcome });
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
