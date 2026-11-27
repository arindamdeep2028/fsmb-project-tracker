"use server";
import { redirect } from "next/navigation";
import { createClient as createPlainClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { resetRedirect } from "@/lib/auth/site-url";
import { siteUrl } from "@/lib/auth/site-url-server";
import { callEdge } from "@/lib/edge";
import type { ActionResult } from "@/lib/errors";
import { password } from "@/lib/validation";
import { landingForRole } from "@/lib/auth/landing";
import { emailForSignIn, loginNamesEnabled, signInCopy } from "@/lib/auth/sign-in";
import { safeNext } from "@/lib/auth/redirects";

/**
 * Sign in with an email address, or with a login name when the server holds LOGIN_RESOLVER_SECRET (lib/auth/sign-in.ts).
 * A login name is resolved by the resolve-login Edge Function, server to server with that secret; the email it
 * returns is used only for the password check below and never reaches the browser. A wrong password, an unknown
 * email and an unknown login name get the same answer.
 */
export async function signIn(_: ActionResult | null, form: FormData): Promise<ActionResult> {
  const identifier = String(form.get("identifier") ?? "").trim();
  const pw = String(form.get("password") ?? "");
  const next = String(form.get("next") ?? "");
  const secret = process.env.LOGIN_RESOLVER_SECRET;
  const loginNames = loginNamesEnabled(secret);
  const copy = signInCopy(loginNames);
  if (!identifier || !pw) return { ok: false, message: loginNames ? "Enter your email or login name and your password." : "Enter your email address and your password." };
  const who = await emailForSignIn(identifier, {
    loginNames,
    resolve: async (login) => {
      const r = await callEdge<{ email: string | null }>("resolve-login", { login }, { asUser: false, headers: { "x-login-resolver-secret": secret ?? "" } });
      return r.ok ? { ok: true, email: r.data.email ?? null } : { ok: false };
    },
  });
  if ("message" in who) return { ok: false, message: who.message };
  const supabase = await createClient();
  // an unknown login name still gets a password check (against an address that cannot exist), like a wrong password
  const { data, error } = await supabase.auth.signInWithPassword({ email: "email" in who ? who.email : "unknown-login@invalid.invalid", password: pw });
  if (error || !data.user || !("email" in who)) return { ok: false, message: copy.generic };
  const { data: profile } = await supabase.from("profiles").select("role, active, must_change_password").eq("id", data.user.id).maybeSingle();
  if (!profile?.active) {
    await supabase.auth.signOut();
    return { ok: false, message: "Your account is inactive. Contact your admin." };
  }
  if (profile.must_change_password) redirect("/change-password");
  redirect(safeNext(next, landingForRole(profile.role)));
}

/**
 * Forgot password: Supabase emails a recovery link that returns to this app's own address (siteUrl: the deployed
 * domain in production, never localhost there) at /reset-password, where the page opens the new-password form.
 * The link carries the recovery session in its #fragment (implicit flow: nothing to keep in this browser), so it
 * works when it is opened on another device or browser, and the fragment never reaches a server or a log. The
 * address must be in Supabase Auth's Redirect URLs list, otherwise Supabase sends its Site URL instead.
 */
export async function requestPasswordReset(_: ActionResult | null, form: FormData): Promise<ActionResult> {
  const email = String(form.get("email") ?? "").trim();
  if (!email.includes("@")) return { ok: false, message: "Enter the email address on your account." };
  const auth = createPlainClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { flowType: "implicit", persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { error } = await auth.auth.resetPasswordForEmail(email, { redirectTo: resetRedirect(await siteUrl()) });
  // Same answer whether or not the address exists; only a refused request (e.g. too many in a short time) says so.
  if (error && (error.status === 429 || /rate limit/i.test(error.message))) {
    return { ok: false, message: "Too many reset emails were asked for. Wait a few minutes and try again." };
  }
  return { ok: true, message: "If that address has an account, a reset link is on its way." };
}

/**
 * Used by /change-password (forced first change) and /reset-password (after the email link).
 * The change is made by the auth-admin Edge Function for the signed-in caller: it stores the new password only
 * after checking that it differs from the current one, and it alone clears must_change_password (users cannot,
 * and a sign-in never does). Supabase Auth ends every session of the account on a password change, so the person
 * signs in again with the new password.
 */
export async function setNewPassword(_: ActionResult | null, form: FormData): Promise<ActionResult> {
  const pw = String(form.get("password") ?? "");
  const confirm = String(form.get("confirm") ?? "");
  const p = password.safeParse(pw);
  if (!p.success) return { ok: false, message: p.error.issues[0].message };
  if (pw !== confirm) return { ok: false, message: "The two passwords don't match." };
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return { ok: false, message: "Your link has expired. Request a new one." };
  const r = await callEdge("auth-admin", { action: "change_own_password", password: pw });
  if (!r.ok) return { ok: false, message: r.message };
  await supabase.auth.signOut({ scope: "local" });   // this browser's cookies; the account's sessions are already ended
  redirect("/login?reason=password-changed");
}

/**
 * First-time setup: allowed only while no active admin exists and only with the setup code (the SETUP_TOKEN
 * secret of the auth-admin Edge Function, which checks both). The code is passed on, never stored or logged.
 */
export async function setupFirstAdmin(_: ActionResult | null, form: FormData): Promise<ActionResult> {
  const body = {
    action: "setup",
    setup_token: String(form.get("setup_token") ?? ""),
    full_name: String(form.get("full_name") ?? "").trim(),
    login_name: String(form.get("login_name") ?? "").trim().toLowerCase(),
    email: String(form.get("email") ?? "").trim(),
    password: String(form.get("password") ?? ""),
  };
  const p = password.safeParse(body.password);
  if (!p.success) return { ok: false, message: p.error.issues[0].message };
  if (!body.full_name || !body.login_name || !body.email.includes("@") || !body.setup_token) return { ok: false, message: "Fill in every field." };
  const r = await callEdge("auth-admin", body, { asUser: false });
  if (!r.ok) return { ok: false, message: r.message };
  return { ok: true, message: "Admin account created. Sign in to continue." };
}
