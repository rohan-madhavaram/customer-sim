/** /dashboard: saved results only. No API key and no model calls. Rebuild the data with npm run export-demo. */
import type { Metadata } from "next";
import type { DemoIndex } from "@/lib/demoTypes";
import data from "@/public/demo-data/index.json";
import Dashboard from "./Dashboard";
import { DESCRIPTION, TITLE } from "./meta";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  openGraph: { title: TITLE, description: DESCRIPTION, url: "/dashboard" },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION },
};

export default function Page() {
  // TypeScript can't match a large JSON file to the type; lib/demo.test.ts checks the contents.
  return <Dashboard data={data as unknown as DemoIndex} />;
}
