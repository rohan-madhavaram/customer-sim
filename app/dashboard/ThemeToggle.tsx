"use client";

/** Sun/moon switch in the top right. It sets data-theme on <html> and remembers the choice; storage may be blocked, so every use is guarded. */
export default function ThemeToggle() {
  const toggle = () => {
    const root = document.documentElement;
    const now = root.dataset.theme ?? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    const next = now === "dark" ? "light" : "dark";
    root.dataset.theme = next;
    try {
      localStorage.setItem("theme", next);
    } catch {
      // The choice still applies to this visit.
    }
  };
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label="Switch between light and dark theme"
      className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-line bg-card text-xl hover:text-accent"
    >
      <span aria-hidden className="icon-moon">{"\u263E"}</span>
      <span aria-hidden className="icon-sun">{"\u2600"}</span>
    </button>
  );
}