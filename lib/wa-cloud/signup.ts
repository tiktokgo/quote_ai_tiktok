import { randomInt } from "crypto";
import { createTemplate, exchangeCode, GraphError, listTemplates, registerNumber, subscribeApp, syncSmbData, unsubscribeApp, wabaNumbers } from "@/lib/wa-cloud/graph";
import { deleteCustomerData, getBusiness, saveBusiness, type Business } from "@/lib/wa-cloud/receptionist/db";
import { DEFAULT_TEMPLATE_TEXT, sanitizeSettings } from "@/lib/wa-cloud/missed-call/settings";
import { defaultGreeting, professionFromIndustry } from "@/lib/wa-cloud/portal";
import { getConnection, open, removeConnections, saveConnection, seal, updateConnection, type Connection } from "./connections";

/**
 * Embedded Signup, server side. The browser ran FB.login (lib: components/WaConnectPanel.tsx) and got:
 *  - a code (5 minutes), and
 *  - from Meta's popup message: the WhatsApp account (waba_id) and, for a new number, its phone_number_id.
 * Order (Meta's Tech Provider steps): code → token; check the token reaches that account and number;
 * keep the token (encrypted); subscribe our app to the account's webhooks; then
 *  - new number: register it on the Cloud API (6-digit PIN), or
 *  - coexistence (the number stays on the WhatsApp Business app): no register; ask for the contacts and
 *    history sync, once each, within 24 hours.
 * The business row (receptionist settings) is created disabled: the owner sets it up before the bot answers.
 * What Tiktok already knows (from the Bubble token) fills it in: the name, the profession from the industry,
 * the missed-call greeting with the name, the owner's mobile. The missed-call template (MISSED_TEMPLATE) is
 * submitted to Meta on the business's own account right away, so it is approved by the time the owner looks.
 * A number that belonged to another Tiktok user starts from zero: new row, and nothing of the previous user's
 * customers stays behind (they must not see each other's conversations or get each other's quotes).
 */

export const MISSED_TEMPLATE = "missed_call_1";

export interface SignupInput {
  code: string;
  wabaId: string;
  /** From the FINISH event (new number). The coexistence event gives only the account. */
  phoneNumberId?: string;
  coexistence: boolean;
  bubbleUserId: string | null;
  /** From the Bubble token, when the business connects from the portal. */
  companyName?: string;
  industry?: string;
  ownerPhone?: string;
}

export interface SignupResult {
  phoneNumberId: string;
  displayPhone: string;
  verifiedName: string;
  /** Each step after the token was kept: "ok" or Meta's error. */
  steps: Record<string, string>;
}

const ID = /^\d{5,25}$/;

export class SignupError extends Error {}

const why = (e: unknown) => (e instanceof GraphError ? e.detail : e instanceof Error ? e.message : String(e)).slice(0, 200);

export async function connectBusiness(input: SignupInput): Promise<SignupResult> {
  if (!input.code || input.code.length > 2000) throw new SignupError("bad_code");
  if (!ID.test(input.wabaId)) throw new SignupError("bad_waba");
  if (input.phoneNumberId && !ID.test(input.phoneNumberId)) throw new SignupError("bad_phone_number_id");

  let token: string;
  try {
    token = await exchangeCode(input.code);
  } catch (e) {
    throw new SignupError(`code_exchange_failed: ${why(e)}`);
  }

  // The ids came from the browser: trust them only if the business's own token reaches them.
  let numbers;
  try {
    numbers = await wabaNumbers(token, input.wabaId);
  } catch (e) {
    throw new SignupError(`waba_not_reachable: ${why(e)}`);
  }
  const number = input.phoneNumberId
    ? numbers.find((n) => n.id === input.phoneNumberId)
    : numbers.length === 1 ? numbers[0] : numbers.find((n) => n.is_on_biz_app) ?? null;
  if (!number) throw new SignupError(numbers.length ? "phone_number_not_found" : "no_phone_numbers");

  const coexistence = input.coexistence || number.is_on_biz_app === true;
  const before = await getConnection(number.id);
  const pin = coexistence ? null : before?.pin_enc ? open(before.pin_enc) : String(randomInt(0, 1_000_000)).padStart(6, "0");
  const conn: Connection = {
    phone_number_id: number.id,
    waba_id: input.wabaId,
    display_phone: number.display_phone_number ?? "",
    verified_name: number.verified_name ?? "",
    coexistence,
    bubble_user_id: input.bubbleUserId,
    token_enc: seal(token),
    pin_enc: pin ? seal(pin) : null,
    // A reconnect keeps what was already asked: each sync can run only once per connection.
    contacts_sync_id: before?.waba_id === input.wabaId ? before.contacts_sync_id : null,
    history_sync_id: before?.waba_id === input.wabaId ? before.history_sync_id : null,
  };
  const companyName = input.companyName?.trim() || conn.verified_name;
  const freshRow: Business = {
    phone_number_id: number.id,
    company_name: companyName,
    profession: professionFromIndustry(input.industry ?? ""),
    rules: "",
    extra_questions: "",
    enabled: false,
    assistant_name: "",
    bubble_user_id: input.bubbleUserId,
    owner_manychat_id: null,
    missed_call: {
      ...sanitizeSettings({}),
      template_name: MISSED_TEMPLATE,
      say: defaultGreeting(companyName),
      owner_phone: input.ownerPhone ?? "",
    },
  };
  // Before the new connection is kept, and not a "step": if this fails the number must not go live under the previous user.
  const row = await getBusiness(number.id);
  if (row && input.bubbleUserId && row.bubble_user_id !== input.bubbleUserId) {
    if (row.bubble_user_id) {
      // Off, then delete, and only then the new owner: if the delete fails, connecting again repeats it.
      await saveBusiness({ ...row, enabled: false });
      await deleteCustomerData(number.id);
      await saveBusiness(freshRow);
      console.log(`[wa-cloud/signup] ${number.id}: moved to another Tiktok user, previous data deleted`);
    } else {
      await saveBusiness({ ...row, bubble_user_id: input.bubbleUserId });
    }
  }
  await saveConnection(conn);

  const steps: Record<string, string> = {};
  const step = async (name: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
      steps[name] = "ok";
    } catch (e) {
      steps[name] = why(e);
      console.error(`wa-cloud signup ${number.id} ${name}:`, steps[name]);
    }
  };

  await step("subscribe", () => subscribeApp(token, input.wabaId));
  if (!coexistence) {
    await step("register", () => registerNumber(token, number.id, pin!));
  } else {
    if (!conn.contacts_sync_id) {
      await step("contacts_sync", async () => {
        const id = await syncSmbData(token, number.id, "smb_app_state_sync");
        await updateConnection(number.id, { contacts_sync_id: id || "requested" });
      });
    }
    if (!conn.history_sync_id) {
      await step("history_sync", async () => {
        const id = await syncSmbData(token, number.id, "history");
        await updateConnection(number.id, { history_sync_id: id || "requested" });
      });
    }
  }

  // The missed-call template on the business's own account (once; a reconnect finds it there).
  await step("missed_template", async () => {
    const existing = await listTemplates({ token, phoneNumberId: number.id, wabaId: input.wabaId });
    if (existing.some((t) => t.name === MISSED_TEMPLATE)) return;
    await createTemplate({ token, phoneNumberId: number.id, wabaId: input.wabaId }, {
      name: MISSED_TEMPLATE, language: "he", category: "UTILITY", body: DEFAULT_TEMPLATE_TEXT, example: [companyName || "העסק"],
    });
  });

  // The receptionist's row for this number: created disabled; an existing one keeps its settings.
  await step("business_row", async () => {
    if (!row) await saveBusiness(freshRow);
  });

  return { phoneNumberId: number.id, displayPhone: conn.display_phone, verifiedName: conn.verified_name, steps };
}

/**
 * Tiktok lets go of a number: stop the webhooks (best effort) and delete the token. A coexistence number stays
 * on the business's app; to leave the platform fully the owner disconnects in the app
 * (Settings → Account → Business Platform).
 */
export async function disconnectBusiness(phoneNumberId: string): Promise<{ unsubscribed: string }> {
  const c = await getConnection(phoneNumberId);
  if (!c) throw new SignupError("not_connected");
  let unsubscribed = "ok";
  try {
    await unsubscribeApp(open(c.token_enc), c.waba_id);
  } catch (e) {
    unsubscribed = why(e);
  }
  await removeConnections({ phoneNumberId });
  // The bot stops too (its settings stay, for a reconnect).
  const b = await getBusiness(phoneNumberId);
  if (b?.enabled) await saveBusiness({ ...b, enabled: false });
  return { unsubscribed };
}
