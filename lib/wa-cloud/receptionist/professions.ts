/**
 * Questionnaires per profession for the WhatsApp receptionist. The bot asks these (in its own words,
 * one or two at a time) before it prepares a draft quote. Order = the professions most common among
 * Tiktok users (tiktok-hq/docs/research/native-app-research.html) plus the examples Amit gave
 * (painter, pergolas, catering). A business can add its own questions and rules on top.
 *
 * `required` = without these the draft is not useful; `optional` = ask if it fits the conversation.
 */

export interface Profession {
  key: string;
  label: string;
  required: string[];
  optional: string[];
  /** Items the job usually splits into, a hint for the draft (never prices). */
  typicalItems: string[];
}

const COMMON_REQUIRED = ["עיר או כתובת העבודה", "שם הלקוח"];
const COMMON_OPTIONAL = ["מתי צריך את העבודה (דחוף? תאריך?)", "תמונות של המקום או של התקלה"];

export const PROFESSIONS: Profession[] = [
  {
    key: "electrician",
    label: "חשמלאי",
    required: ["מה צריך לעשות: תקלה, התקנה חדשה או שדרוג (למשל לוח, נקודות, תאורה)", "כמה נקודות או גופי תאורה, או איזה מכשיר", ...COMMON_REQUIRED],
    optional: ["האם יש קצר, ריח שרוף או ניתוקים חוזרים", "דירה או בית פרטי, ובאיזו קומה", ...COMMON_OPTIONAL],
    typicalItems: ["ביקור ואבחון", "החלפת לוח חשמל", "התקנת נקודת חשמל", "התקנת גוף תאורה", "הארקה ובדיקה"],
  },
  {
    key: "plumber",
    label: "אינסטלטור",
    required: ["מה הבעיה: סתימה, נזילה, החלפת כלים או התקנה", "איפה בבית: מטבח, אמבטיה, שירותים, דוד", ...COMMON_REQUIRED],
    optional: ["האם יש רטיבות או נזק לקיר או לתקרה", "מי מספק את הכלים (ברז, אסלה וכו')", ...COMMON_OPTIONAL],
    typicalItems: ["ביקור ואבחון", "פתיחת סתימה", "איתור ותיקון נזילה", "החלפת ברז", "התקנת כלים סניטריים"],
  },
  {
    key: "ac",
    label: "מיזוג אוויר",
    required: ["התקנה חדשה, החלפה, תיקון או ניקוי", "סוג ומספר המזגנים (עילי, מיני מרכזי) וגודל החדרים", ...COMMON_REQUIRED],
    optional: ["האם יש כבר צנרת והכנה", "איפה תעמוד היחידה החיצונית (גג, מרפסת, קיר)", "קומה ומעלית", ...COMMON_OPTIONAL],
    typicalItems: ["התקנת מזגן עילי", "צנרת נחושת למטר", "ניקוי וחיטוי מזגן", "מילוי גז", "פירוק מזגן ישן"],
  },
  {
    key: "doors",
    label: "דלתות",
    required: ["איזו דלת: כניסה, פנים או ביטחון", "כמה דלתות ומידות הפתח (רוחב × גובה) אם ידוע", ...COMMON_REQUIRED],
    optional: ["כיוון פתיחה", "צבע או דגם מועדף", "האם צריך לפרק דלת קיימת", ...COMMON_OPTIONAL],
    typicalItems: ["דלת פנים כולל משקוף", "דלת כניסה", "פירוק ופינוי דלת קיימת", "התקנה", "ידיות ומנעול"],
  },
  {
    key: "aluminum",
    label: "אלומיניום וחלונות",
    required: ["מה צריך: חלונות, תריסים, ויטרינה, מקלחון או פרגולה", "כמה יחידות ומידות משוערות", ...COMMON_REQUIRED],
    optional: ["סוג פרופיל או סדרה מועדפים", "זכוכית רגילה, בידודית או בטיחותית", "החלפה של קיים או פתח חדש", ...COMMON_OPTIONAL],
    typicalItems: ["חלון הזזה", "תריס חשמלי", "זכוכית בידודית", "פירוק חלון קיים", "התקנה ואיטום"],
  },
  {
    key: "renovation",
    label: "שיפוצים וריצוף",
    required: ["מה משפצים: מטבח, אמבטיה, ריצוף, דירה שלמה", "גודל בערך (מ\"ר או מספר חדרים)", ...COMMON_REQUIRED],
    optional: ["מי מספק חומרים (אריחים, כלים)", "האם הדירה מאוכלסת", "צריך פירוק ופינוי פסולת", ...COMMON_OPTIONAL],
    typicalItems: ["פירוק ופינוי", "ריצוף למ\"ר", "חיפוי קירות", "אינסטלציה וחשמל", "גבס וצבע"],
  },
  {
    key: "painter",
    label: "צבעי",
    required: ["כמה חדרים או כמה מ\"ר", "קירות בלבד או גם תקרות", ...COMMON_REQUIRED],
    optional: ["מצב הקירות: סדקים, רטיבות, עובש", "הדירה מאוכלסת או ריקה", "מי מספק את הצבע, וצבע מיוחד (למשל סופרקריל, אקרילי)", ...COMMON_OPTIONAL],
    typicalItems: ["צביעת קירות", "צביעת תקרות", "תיקוני שפכטל וסדקים", "טיפול ברטיבות", "כיסוי והגנה על רהיטים"],
  },
  {
    key: "pergola",
    label: "פרגולות",
    required: ["מידות משוערות (אורך × רוחב)", "חומר: עץ או אלומיניום", ...COMMON_REQUIRED],
    optional: ["צמודה לקיר או עומדת לבד", "סוג קירוי (פתוח, פוליקרבונט, הצללה)", "על מה היא עומדת: דק, ריצוף או אדמה", ...COMMON_OPTIONAL],
    typicalItems: ["פרגולה למ\"ר", "קירוי פוליקרבונט", "יסודות ועיגון", "תאורה", "צביעה או גימור"],
  },
  {
    key: "catering",
    label: "קייטרינג",
    required: ["תאריך האירוע", "מספר סועדים", "סוג האירוע", ...COMMON_REQUIRED],
    optional: ["כשרות", "סגנון: מגשים, מזנון או הגשה לשולחן", "מיקום האירוע", "צריך מלצרים או ציוד (כלים, שולחנות)", "מגבלות תזונה (טבעוני, ללא גלוטן)"],
    typicalItems: ["מנה לסועד", "מגשי אירוח", "צוות מלצרים", "השכרת ציוד", "הובלה והקמה"],
  },
];

export const GENERAL: Profession = {
  key: "general",
  label: "כללי",
  required: ["מה העבודה שצריך", "כמות או גודל בערך", ...COMMON_REQUIRED],
  optional: COMMON_OPTIONAL,
  typicalItems: [],
};

export function professionOf(key: string | null | undefined): Profession {
  return PROFESSIONS.find((p) => p.key === key) ?? GENERAL;
}
