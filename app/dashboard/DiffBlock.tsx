"use client";

import { useEffect, useRef, useState } from "react";

/** A changed-lines block that scrolls sideways instead of wrapping, with a soft fade at the right edge while more is hidden. */
export default function DiffBlock({ lines }: { lines: string[] }) {
  const box = useRef<HTMLPreElement>(null);
  const [more, setMore] = useState(false);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const update = () => setMore(el.scrollWidth - el.clientWidth - el.scrollLeft > 1);
    el.addEventListener("scroll", update, { passive: true });
    const watch = new ResizeObserver(update); // also runs once when observing starts
    watch.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      watch.disconnect();
    };
  }, []);

  return (
    <div className="relative">
      <pre ref={box} className="overflow-x-auto whitespace-pre rounded-xl border border-line bg-card p-4 font-mono text-sm">
        {lines.map((l, i) => (
          <div key={i} className={`min-w-max ${l.startsWith("+") ? "bg-add text-add-fg" : "bg-del text-del-fg"}`}>{l}</div>
        ))}
      </pre>
      {more && <div aria-hidden data-fade className="pointer-events-none absolute inset-y-0 right-0 w-12 rounded-r-xl bg-linear-to-l from-card to-transparent" />}
    </div>
  );
}