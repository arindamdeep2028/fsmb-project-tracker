/**
 * The #fragment of a password-reset link (Supabase implicit flow): the recovery session, or the error Supabase put
 * there (expired / already used). Pure; tests in tests/unit/site-url.test.ts. Anything else is "none" — a sign-in
 * session in the fragment is not accepted here, only `type=recovery`.
 */
export type RecoveryFragment =
  | { kind: "none" }
  | { kind: "error"; code: string }
  | { kind: "session"; accessToken: string; refreshToken: string };

export function readRecoveryFragment(hash: string): RecoveryFragment {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return { kind: "none" };
  const p = new URLSearchParams(raw);
  if (p.get("error") || p.get("error_code")) return { kind: "error", code: p.get("error_code") ?? p.get("error") ?? "error" };
  const accessToken = p.get("access_token");
  const refreshToken = p.get("refresh_token");
  if (p.get("type") !== "recovery" || !accessToken || !refreshToken) return { kind: "none" };
  return { kind: "session", accessToken, refreshToken };
}
