/**
 * The public address of this app, used in the links of auth emails (password reset). Pure; tests in
 * tests/unit/site-url.test.ts. The server wrapper is siteUrl() in lib/auth/site-url-server.ts.
 *
 * Why: a reset link built from a missing or local NEXT_PUBLIC_SITE_URL is refused by Supabase (not in its Redirect
 * URLs list), which then falls back to its Site URL — localhost on a project created with the defaults. So:
 *   Vercel production   NEXT_PUBLIC_SITE_URL when it is a real (non-local) address, else the project's production
 *                       domain from Vercel (VERCEL_PROJECT_PRODUCTION_URL), else PRODUCTION_SITE_URL. Never localhost.
 *   Vercel preview      that deployment's own address (VERCEL_URL), or NEXT_PUBLIC_SITE_URL when it is non-local.
 *   anywhere else       a request from localhost / 127.0.0.1 gets its own origin (so a preview on another port works);
 *                       otherwise NEXT_PUBLIC_SITE_URL, else http://localhost:3000.
 * The request's Host header is used only when it is a local address, so a forged Host can never put another site
 * into an email link.
 */
export const PRODUCTION_SITE_URL = "https://fsmb-project-tracker.vercel.app";
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i;

type Env = Partial<Record<"NEXT_PUBLIC_SITE_URL" | "VERCEL" | "VERCEL_ENV" | "VERCEL_URL" | "VERCEL_PROJECT_PRODUCTION_URL", string>>;

/** An http(s) origin ("https://host[:port]") from a URL or a bare host, or null. */
export function originOf(value: string | null | undefined, defaultScheme = "https"): string | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `${defaultScheme}://${v}`);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (u.username || u.password) return null;
    return u.origin;
  } catch { return null; }
}

export const isLocalOrigin = (origin: string) => LOCAL_HOST.test(new URL(origin).host);

export function pickSiteUrl(o: { env: Env; host?: string | null; proto?: string | null }): string {
  const { env } = o;
  const configured = originOf(env.NEXT_PUBLIC_SITE_URL, "https");
  const realConfigured = configured && !isLocalOrigin(configured) ? configured : null;
  if (env.VERCEL === "1" || env.VERCEL_ENV) {
    if (env.VERCEL_ENV === "preview") return originOf(env.VERCEL_URL) ?? realConfigured ?? PRODUCTION_SITE_URL;
    if (env.VERCEL_ENV === "development") return configured ?? "http://localhost:3000";
    return realConfigured ?? originOf(env.VERCEL_PROJECT_PRODUCTION_URL) ?? PRODUCTION_SITE_URL;
  }
  const host = (o.host ?? "").split(",")[0].trim();
  if (host && LOCAL_HOST.test(host)) {
    const proto = (o.proto ?? "").split(",")[0].trim() === "https" ? "https" : "http";
    return `${proto}://${host.toLowerCase()}`;
  }
  return configured ?? "http://localhost:3000";
}

/** Where a password-reset email link lands: the reset page itself (it reads the link and opens the new-password form). */
export const resetRedirect = (site: string) => `${site}/reset-password`;
