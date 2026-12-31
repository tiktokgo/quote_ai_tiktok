/**
 * WhatsApp Cloud API (Meta Graph), for the "תיקתוק" Meta app as a Tech Provider.
 * Separate from lib/wa/* (the ManyChat bot on Tiktok's own number): nothing here touches ManyChat.
 *
 * Stage 1 (App Review): one test number and one WhatsApp account from env. Later each business that
 * connects through Embedded Signup gets its own phone_number_id / waba_id / token, passed in.
 */

const DEFAULT_VERSION = "v25.0";

export interface CloudConfig {
  token: string;
  phoneNumberId: string;
  wabaId: string;
}

/** The env configuration, or null when something is missing (the routes then answer 503). */
export function envConfig(): CloudConfig | null {
  const token = process.env.WA_CLOUD_TOKEN;
  const phoneNumberId = process.env.WA_CLOUD_PHONE_NUMBER_ID;
  const wabaId = process.env.WA_CLOUD_WABA_ID;
  if (!token || !phoneNumberId || !wabaId) return null;
  return { token, phoneNumberId, wabaId };
}

export class GraphError extends Error {
  constructor(public status: number, public detail: string) {
    super(`Graph HTTP ${status}: ${detail}`);
  }
}

async function graph<T>(token: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const version = graphVersion();
  const res = await fetch(`https://graph.facebook.com/${version}/${path}`, {
    method: init.method ?? "GET",
    headers: { Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(10000),
  });
  const text = await res.text();
  if (!res.ok) {
    // Meta's error message only, never the token
    let detail = text.slice(0, 300);
    try {
      const j = JSON.parse(text) as { error?: { message?: string; error_user_msg?: string } };
      detail = j.error?.error_user_msg || j.error?.message || detail;
    } catch { /* keep the raw text */ }
    throw new GraphError(res.status, detail);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

interface SendResult { messages?: { id: string }[] }

/** A free-text message. Works only inside the 24-hour window that the customer's last message opened. */
export async function sendText(cfg: CloudConfig, to: string, body: string): Promise<string | undefined> {
  const r = await graph<SendResult>(cfg.token, `${cfg.phoneNumberId}/messages`, {
    method: "POST",
    body: { messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { preview_url: false, body } },
  });
  return r.messages?.[0]?.id;
}

/** "typing…" in the customer's chat until the answer arrives (25 seconds at most). Meta also marks the message as read. */
export async function showTyping(cfg: CloudConfig, messageId: string): Promise<void> {
  await graph<{ success?: boolean }>(cfg.token, `${cfg.phoneNumberId}/messages`, {
    method: "POST",
    body: { messaging_product: "whatsapp", status: "read", message_id: messageId, typing_indicator: { type: "text" } },
  });
}

/** An approved template (e.g. Meta's hello_world). Allowed outside the 24-hour window. `params` fill {{1}}, {{2}}… of the body. */
export async function sendTemplate(cfg: CloudConfig, to: string, name: string, language: string, params: string[] = []): Promise<string | undefined> {
  const template: Record<string, unknown> = { name, language: { code: language } };
  if (params.length) template.components = [{ type: "body", parameters: params.map((text) => ({ type: "text", text })) }];
  const r = await graph<SendResult>(cfg.token, `${cfg.phoneNumberId}/messages`, {
    method: "POST",
    body: { messaging_product: "whatsapp", to, type: "template", template },
  });
  return r.messages?.[0]?.id;
}

export interface TemplateInfo {
  id: string;
  name: string;
  status: string;
  category: string;
  language: string;
}

/** Create a message template on the WhatsApp account (needs whatsapp_business_management). */
export async function createTemplate(
  cfg: CloudConfig,
  t: { name: string; language: string; category: "UTILITY" | "MARKETING"; body: string; example?: string[] },
): Promise<{ id: string; status: string }> {
  // Meta requires sample values when the body has variables ({{1}}…)
  const bodyComponent: Record<string, unknown> = { type: "BODY", text: t.body };
  if (t.example?.length) bodyComponent.example = { body_text: [t.example] };
  return graph<{ id: string; status: string }>(cfg.token, `${cfg.wabaId}/message_templates`, {
    method: "POST",
    body: { name: t.name, language: t.language, category: t.category, components: [bodyComponent] },
  });
}

export async function listTemplates(cfg: CloudConfig): Promise<TemplateInfo[]> {
  const r = await graph<{ data?: TemplateInfo[] }>(cfg.token, `${cfg.wabaId}/message_templates?fields=id,name,status,category,language&limit=50`);
  return r.data ?? [];
}

// ── Embedded Signup (a business connects its own number) ────────────────────────────────────────────

export const graphVersion = () => process.env.WA_CLOUD_GRAPH_VERSION || DEFAULT_VERSION;

/** The code from FB.login (valid 5 minutes) → the business's token. Server to server only: uses the app secret. */
export async function exchangeCode(code: string): Promise<string> {
  const appId = process.env.META_APP_ID;
  const secret = process.env.META_APP_SECRET;
  if (!appId || !secret) throw new Error("not_configured");
  const q = new URLSearchParams({ client_id: appId, client_secret: secret, code });
  const res = await fetch(`https://graph.facebook.com/${graphVersion()}/oauth/access_token?${q}`, { signal: AbortSignal.timeout(10000) });
  const text = await res.text();
  let j: { access_token?: string; error?: { message?: string } } = {};
  try { j = JSON.parse(text); } catch { /* below */ }
  if (!res.ok || !j.access_token) throw new GraphError(res.status, j.error?.message ?? "no_token");
  return j.access_token;
}

export interface WabaNumber {
  id: string;
  display_phone_number?: string;
  verified_name?: string;
  /** true = the number also stays on the WhatsApp Business app (coexistence). */
  is_on_biz_app?: boolean;
  platform_type?: string;
}

/** The numbers of a WhatsApp account, as the business's token sees them (also proves the token reaches that account). */
export async function wabaNumbers(token: string, wabaId: string): Promise<WabaNumber[]> {
  const r = await graph<{ data?: WabaNumber[] }>(token, `${wabaId}/phone_numbers?fields=id,display_phone_number,verified_name,is_on_biz_app,platform_type`);
  return r.data ?? [];
}

/** Our app gets the account's webhooks (messages, echoes, account_update). */
export async function subscribeApp(token: string, wabaId: string): Promise<void> {
  await graph(token, `${wabaId}/subscribed_apps`, { method: "POST" });
}

export async function unsubscribeApp(token: string, wabaId: string): Promise<void> {
  await graph(token, `${wabaId}/subscribed_apps`, { method: "DELETE" });
}

/** A new number (not coexistence) is registered on the Cloud API with a 6-digit two-step PIN. */
export async function registerNumber(token: string, phoneNumberId: string, pin: string): Promise<void> {
  await graph(token, `${phoneNumberId}/register`, { method: "POST", body: { messaging_product: "whatsapp", pin } });
}

/** Coexistence: ask the WhatsApp Business app to share contacts / chat history. Once each, within 24h of connecting. */
export async function syncSmbData(token: string, phoneNumberId: string, syncType: "smb_app_state_sync" | "history"): Promise<string> {
  const r = await graph<{ request_id?: string }>(token, `${phoneNumberId}/smb_app_data`, {
    method: "POST",
    body: { messaging_product: "whatsapp", sync_type: syncType },
  });
  return r.request_id ?? "";
}

/** Digits only, 8–15 long (E.164 without +). A leading 0 of an Israeli number becomes 972. */
export function normalizePhone(raw: string): string | null {
  let d = raw.replace(/\D/g, "");
  if (d.startsWith("0")) d = "972" + d.slice(1);
  return /^\d{8,15}$/.test(d) ? d : null;
}

/** Meta's rule for template names: lowercase letters, digits and underscores. */
export function validTemplateName(name: string): boolean {
  return /^[a-z0-9_]{1,512}$/.test(name);
}
