"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { getBrowserClient } from "@/lib/supabase/browser";
import { FormMessage } from "@/components/ui/form";
import { readRecoveryFragment } from "@/lib/auth/recovery";

/**
 * A password-reset email link lands on /reset-password with the recovery session in its #fragment (never sent to a
 * server). This reads it once, removes it from the address bar and the history entry straight away, opens the
 * session in this browser and reloads the page (without the fragment, through the router so it is not put back),
 * which then shows the new-password form. An expired or used link (Supabase puts #error=… there) says so. Shows
 * nothing when the page was opened without a link.
 */
export function RecoveryLink() {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "working" | "expired">("idle");
  useEffect(() => {
    const r = readRecoveryFragment(window.location.hash);
    if (r.kind === "none") return;
    const clean = window.location.pathname;
    // the tokens leave the address bar and the history before anything else happens
    window.history.replaceState(window.history.state, "", clean);
    if (r.kind === "error") { setState("expired"); router.replace(clean); return; }
    setState("working");
    getBrowserClient().auth.setSession({ access_token: r.accessToken, refresh_token: r.refreshToken })
      .then(({ error }) => {
        if (error) { setState("expired"); router.replace(clean); return; }
        router.replace(clean);
        router.refresh();
      })
      .catch(() => setState("expired"));
  }, [router]);
  if (state === "expired") return <div className="mb-4" data-testid="recovery-expired"><FormMessage result={{ ok: false, message: "That link has expired or was already used. Request a new one." }} /></div>;
  if (state === "working") return <p className="mb-4 text-sm text-ink-soft" data-testid="recovery-working" role="status">Checking your reset link…</p>;
  return null;
}
