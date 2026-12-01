import { verifyToken } from "@/lib/verifyToken";
import ConnectPage from "@/components/ConnectPage";

// The address carries the user's token: it must not travel on as a Referer.
export const metadata = { referrer: "no-referrer" as const };

interface PageProps {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

/**
 * /connect?token=<JWT>&env=<test | Bubble "Website home URL">
 * The owner's personal link for Claude or ChatGPT (lib/mcp.ts). Opened from Bubble like /v2:
 * logged-in users only, and env says which Bubble database the quotes are saved into.
 */
export default async function ConnectRoute({ searchParams }: PageProps) {
  const params = await searchParams;
  const token = typeof params.token === "string" ? params.token : "";
  const env = typeof params.env === "string" ? params.env : "";
  const result = verifyToken(token);

  if (!result.valid || !result.payload.user_id) {
    return (
      <div dir="rtl" style={{ minHeight: "100dvh", display: "flex", alignItems: "center", justifyContent: "center", padding: 24, textAlign: "center", color: "#4b5563", fontSize: 15 }}>
        פתחו את העמוד מתוך תיקתוק כדי לחבר את Claude או ChatGPT.
      </div>
    );
  }

  return <ConnectPage token={token} bubbleEnv={/test/i.test(env) ? "test" : "live"} />;
}
