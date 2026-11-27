import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { safeNext } from "@/lib/auth/redirects";

const OTP_TYPES: EmailOtpType[] = ["recovery", "invite", "magiclink", "signup", "email", "email_change"];

/**
 * Email links return here; the link becomes a session, then we continue to `next` — a path inside this app only.
 * Accepted: `?code=` (PKCE link opened in the browser that asked for it) and `?token_hash=&type=` (an email
 * template that links here directly; works on any device). A link Supabase refused (`?error=…`, e.g. expired) or
 * one that cannot be verified goes to the reset page with "expired". Password-reset links sent by this app land on
 * /reset-password itself (lib/actions/auth.ts), which reads their #fragment in the browser.
 * Nothing from the link is logged or passed on.
 */
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type") as EmailOtpType | null;
  const next = safeNext(url.searchParams.get("next"), type === "recovery" ? "/reset-password" : "/");
  const expired = NextResponse.redirect(new URL("/reset-password?expired=1", url.origin));
  if (url.searchParams.get("error") || url.searchParams.get("error_code")) return expired;
  const supabase = await createClient();
  if (tokenHash && type && OTP_TYPES.includes(type)) {
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
    if (!error) return NextResponse.redirect(new URL(next, url.origin));
    return expired;
  }
  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) return NextResponse.redirect(new URL(next, url.origin));
  }
  return expired;
}
