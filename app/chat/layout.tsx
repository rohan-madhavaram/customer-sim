import { notFound } from "next/navigation";

/** The live chat simulator needs a model and an API key; the demo deployment leaves it off. */
export default function ChatLayout({ children }: { children: React.ReactNode }) {
  if (process.env.ENABLE_LIVE_CHAT !== "1") notFound();
  return children;
}
