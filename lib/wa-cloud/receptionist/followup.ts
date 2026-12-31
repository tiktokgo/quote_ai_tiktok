import { createTask } from "@/lib/wa/bubble";
import { israelNow, type TaskDraft } from "@/lib/wa/task";
import { localPhone } from "./engine";

/**
 * A task in the owner's Tiktok calendar, so a customer the receptionist talked to is not forgotten:
 *  - draft: the quote draft is saved → "send it", tomorrow (Sunday when tomorrow is Saturday).
 *  - handoff: the customer asked for the owner → "get back to him", today.
 * Uses the same Bubble workflow as "תזכיר לי" on Tiktok's WhatsApp (wa_create_task).
 */

const DAY = 86_400_000;
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);

const who = (customer: string, name?: string) => {
  const n = name?.replace(/\s+/g, " ").trim().slice(0, 60);
  return n ? `${n} (${localPhone(customer)})` : `-${localPhone(customer)}`; // "לחזור ל-054…"
};

export function draftTask(customer: string, name: string | undefined, quoteTitle: string, quoteUrl: string, now = new Date()): TaskDraft {
  const { date, weekday } = israelNow(now);
  const lines = [quoteTitle.trim(), "הטיוטה מוכנה בתיקתוק. בודקים ושולחים ללקוח.", quoteUrl].filter(Boolean);
  return { title: `לחזור ל${who(customer, name)} עם הצעת מחיר`, description: lines.join("\n").slice(0, 1000), task_type: "הצעת מחיר", date: addDays(date, weekday === 5 ? 2 : 1), time: null };
}

export function handoffTask(customer: string, name: string | undefined, lastMessage: string, now = new Date()): TaskDraft {
  const said = lastMessage.replace(/\s+/g, " ").trim().slice(0, 300);
  return { title: `לחזור ל${who(customer, name)}, ביקש לדבר איתך`, description: said ? `הלקוח כתב: ${said}` : undefined, task_type: "שיחת טלפון", date: israelNow(now).date, time: null };
}

/**
 * The bot was already paused for this customer earlier today (a handoff, or the owner answered himself):
 * the owner is on it, so another request the same day adds no second task.
 */
export function pausedToday(pausedUntil: string | null, pauseMs: number, now = new Date()): boolean {
  const until = pausedUntil ? Date.parse(pausedUntil) : NaN;
  return !Number.isNaN(until) && israelNow(new Date(until - pauseMs)).date === israelNow(now).date;
}

/** Never throws: a missing task must not stop the answer, the draft or the alert. */
export async function addTask(userId: string | null, task: TaskDraft): Promise<"created" | "no_user" | "failed"> {
  if (!userId) return "no_user";
  try {
    await createTask(userId, task);
    return "created";
  } catch (e) {
    console.error("[wa-cloud/receptionist] task failed:", e instanceof Error ? e.message : e);
    return "failed";
  }
}
