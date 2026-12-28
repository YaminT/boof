import { usePainterEnabled, storiesHref } from "../lib/painter-capability.js";
import { formatRoute } from "../lib/route.js";

/** Adjacent technical page switch shown only when the corresponding destinations are available. */
export function ProjectPageSwitcher({
  pid,
  current,
}: {
  pid: string;
  current: "painter" | "overview";
}) {
  const enabled = usePainterEnabled(pid);
  const stories = storiesHref();
  if (!stories || !enabled) return null;
  const painter = formatRoute({ name: "painter", pid, selection: { kind: "overview" } });
  return (
    <nav
      aria-label="Project pages"
      className="mb-3 flex items-center gap-2 text-[length:var(--text-meta)]"
    >
      <a href={painter} aria-current={current === "painter" ? "page" : undefined}>
        Painter
      </a>
      <span aria-hidden="true">|</span>
      <a href={stories}>Stories</a>
    </nav>
  );
}
