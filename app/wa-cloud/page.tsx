import WaCloudDemo from "@/components/WaCloudDemo";

export const metadata = {
  title: "תיקתוק · WhatsApp",
  robots: { index: false, follow: false },
  referrer: "no-referrer" as const,
};

/**
 * /wa-cloud — internal demo of the "תיקתוק" Meta app (WhatsApp Cloud API), for the App Review videos:
 * sending a message and creating a message template. Closed with WA_CLOUD_DEMO_KEY, typed on the page.
 */
export default function WaCloudPage() {
  return <WaCloudDemo />;
}
