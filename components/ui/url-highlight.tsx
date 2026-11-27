"use client";
import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";

const SAFE = /^[\w-]{1,64}$/;

/**
 * Points out the record a link was opened for (My Performance → its source): `?focus=<name>` marks the page's
 * `[data-focus="<name>"]` part and `?highlight=<task id>` marks `[data-task="<id>"]` rows. The first visible one is
 * scrolled into view; all of them get `data-highlighted` (outlined by globals.css). Pages that render their rows
 * after loading are waited for briefly. Nothing is changed or saved.
 */
export function UrlHighlight() {
  const sp = useSearchParams();
  const path = usePathname();
  const focus = sp.get("focus"), highlight = sp.get("highlight");
  useEffect(() => {
    const keys = [focus && SAFE.test(focus) ? `[data-focus="${focus}"]` : null, highlight && SAFE.test(highlight) ? `[data-task="${highlight}"]` : null].filter(Boolean);
    if (!keys.length) return;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const marked: Element[] = [];
    const run = () => {
      const els = keys.flatMap((k) => [...document.querySelectorAll(k!)]).filter((e) => (e as HTMLElement).offsetParent !== null);
      if (!els.length) { if (tries++ < 20) timer = setTimeout(run, 150); return; }
      for (const e of els) { e.setAttribute("data-highlighted", "true"); marked.push(e); }
      els[0].scrollIntoView({ block: "center", behavior: "smooth" });
    };
    run();
    return () => { clearTimeout(timer); for (const e of marked) e.removeAttribute("data-highlighted"); };
  }, [focus, highlight, path]);
  return null;
}
