"use client";

import { useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { AgentEvent } from "@/lib/agent";

type Line = { kind: "user"; text: string } | { kind: "error"; text: string } | { kind: "event"; event: AgentEvent };

export default function ChatPage() {
  // Created lazily in the event handler: Next rejects random values read during render.
  const sessionId = useRef<string | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);

  async function send(reset = false) {
    const message = reset ? "" : input.trim();
    if (!reset && !message) return;
    sessionId.current ??= crypto.randomUUID();
    if (reset) setLines([]);
    else setLines((l) => [...l, { kind: "user", text: message }]);
    setInput("");
    setBusy(true);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: sessionId.current, message, reset }),
      });
      const data = (await res.json()) as { events?: AgentEvent[]; error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      setLines((l) => [...l, ...(data.events ?? []).map((event): Line => ({ kind: "event", event }))]);
    } catch (e) {
      setLines((l) => [...l, { kind: "error", text: e instanceof Error ? e.message : String(e) }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-3 p-6">
      <header className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">NorthPeak Support (simulator)</h1>
        <button className="rounded border px-3 py-1 text-sm" onClick={() => send(true)} disabled={busy}>
          New conversation
        </button>
      </header>

      <div className="flex flex-1 flex-col gap-2">
        {lines.map((line, i) => (
          <LineView key={i} line={line} />
        ))}
        {busy && <p className="text-sm text-gray-500">Thinking…</p>}
      </div>

      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <input
          className="flex-1 rounded border px-3 py-2"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Message the support agent…"
          disabled={busy}
        />
        <button className="rounded bg-black px-4 py-2 text-white disabled:opacity-50" disabled={busy}>
          Send
        </button>
      </form>
    </main>
  );
}

// Tailwind resets list/heading styles, so style markdown elements via descendant selectors.
// react-markdown doesn't render raw HTML by default, so model output can't inject markup.
const MD_CLASSES =
  "[&_p]:m-0 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold " +
  "[&_a]:text-blue-700 [&_a]:underline [&_code]:rounded [&_code]:bg-gray-200 [&_code]:px-1 [&_pre]:whitespace-pre-wrap [&_pre]:rounded [&_pre]:bg-gray-200 [&_pre]:p-2 " +
  "[&_table]:border-collapse [&_th]:border [&_th]:border-gray-300 [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_td]:border [&_td]:border-gray-300 [&_td]:px-2 [&_td]:py-1";

function LineView({ line }: { line: Line }) {
  if (line.kind === "user") return <p className="self-end rounded bg-blue-100 px-3 py-2 text-black">{line.text}</p>;
  if (line.kind === "error") return <p className="rounded bg-red-100 px-3 py-2 text-red-800">Error: {line.text}</p>;
  const e = line.event;
  if (e.type === "assistant") {
    return (
      <div className={`flex flex-col gap-2 self-start break-words rounded bg-gray-100 px-3 py-2 text-black [overflow-wrap:anywhere] ${MD_CLASSES}`}>
        <Markdown remarkPlugins={[remarkGfm]}>
          {e.text}
        </Markdown>
      </div>
    );
  }
  if (e.type === "tool_call") {
    return (
      <pre className="whitespace-pre-wrap break-words rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-black [overflow-wrap:anywhere]">
        🔧 {e.name}({JSON.stringify(e.input)})
      </pre>
    );
  }
  return (
    <pre
      className={`whitespace-pre-wrap break-words rounded border px-3 py-2 text-xs text-black [overflow-wrap:anywhere] ${
        e.isError ? "border-red-300 bg-red-50" : "border-green-300 bg-green-50"
      }`}
    >
      ↳ {e.name}: {JSON.stringify(e.output, null, 2)}
    </pre>
  );
}
