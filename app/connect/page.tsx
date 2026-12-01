import { connectToken } from "@/lib/mcp";
import ConnectPage from "@/components/ConnectPage";

// The address carries the user's token: it must not travel on as a Referer.
export const metadata = { referrer: "no-referrer" as const };

interface PageProps {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

/**
 * /connect?token=<JWT>
 * The owner's personal link for Claude or ChatGPT (lib/mcp.ts). Opened from Bubble in an iframe, with a
 * token made for this page only (/api/token with scope "mcp": one hour at most, the user and the Bubble
 * environment inside). The chat's token does not open it.
 */
export default async function ConnectRoute({ searchParams }: PageProps) {
  const params = await searchParams;
  const token = typeof params.token === "string" ? params.token : "";

  if (!connectToken(token)) {
    return (
      <div dir="rtl" style={{ minHeight: "100dvh", display: "flex", alignItems: "center", justifyContent: "center", padding: 24, textAlign: "center", color: "#4b5563", fontSize: 15 }}>
        פתחו את העמוד מתוך תיקתוק כדי לחבר את Claude או ChatGPT.
      </div>
    );
  }

  return <ConnectPage token={token} />;
}
