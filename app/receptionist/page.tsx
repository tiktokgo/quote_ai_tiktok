import Portal from "@/components/receptionist/Portal";
import { callerFromToken } from "@/lib/wa-cloud/portal";

export const metadata = {
  title: "תיקתוק · מזכירת AI",
  robots: { index: false, follow: false },
  // The token is in the address: never send it on to other sites.
  referrer: "no-referrer" as const,
};

interface PageProps {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

/**
 * /receptionist?token=<JWT> — "מזכירת AI" inside Tiktok. Bubble opens it in an iframe (HTML element) with the same
 * signed token as the quote chat (/v2), plus the claim ai_receptionist: "active" | "trial" for businesses that have it.
 */
export default async function ReceptionistRoute({ searchParams }: PageProps) {
  const params = await searchParams;
  const token = typeof params.token === "string" ? params.token : "";
  const caller = callerFromToken(token);
  if ("error" in caller) {
    return (
      <div dir="rtl" style={{ minHeight: "100dvh", display: "flex", alignItems: "center", justifyContent: "center", padding: 24, textAlign: "center", color: "#4b5563", fontSize: 15 }}>
        פתחו את מזכירת AI מתוך תיקתוק.
      </div>
    );
  }
  return <Portal token={token} />;
}
