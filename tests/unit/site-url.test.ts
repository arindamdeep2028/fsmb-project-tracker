import { describe, expect, it } from "vitest";
import { PRODUCTION_SITE_URL, originOf, pickSiteUrl, resetRedirect } from "@/lib/auth/site-url";
import { readRecoveryFragment } from "@/lib/auth/recovery";

describe("password-reset links point at the right site", () => {
  const prod = { VERCEL: "1", VERCEL_ENV: "production" };
  it("production never uses localhost, whatever NEXT_PUBLIC_SITE_URL or the Host header say", () => {
    expect(pickSiteUrl({ env: { ...prod } })).toBe(PRODUCTION_SITE_URL);
    expect(pickSiteUrl({ env: { ...prod, NEXT_PUBLIC_SITE_URL: "http://localhost:3000" } })).toBe(PRODUCTION_SITE_URL);
    expect(pickSiteUrl({ env: { ...prod, NEXT_PUBLIC_SITE_URL: "http://127.0.0.1:3000/" } })).toBe(PRODUCTION_SITE_URL);
    expect(pickSiteUrl({ env: { ...prod }, host: "localhost:3000" })).toBe(PRODUCTION_SITE_URL);
    expect(pickSiteUrl({ env: { ...prod }, host: "evil.example" })).toBe(PRODUCTION_SITE_URL);
  });
  it("production uses a real NEXT_PUBLIC_SITE_URL, else Vercel's production domain", () => {
    expect(pickSiteUrl({ env: { ...prod, NEXT_PUBLIC_SITE_URL: "https://tracker.example.com/" } })).toBe("https://tracker.example.com");
    expect(pickSiteUrl({ env: { ...prod, VERCEL_PROJECT_PRODUCTION_URL: "fsmb-project-tracker.vercel.app" } })).toBe("https://fsmb-project-tracker.vercel.app");
  });
  it("a preview deployment links to itself", () => {
    expect(pickSiteUrl({ env: { VERCEL: "1", VERCEL_ENV: "preview", VERCEL_URL: "fsmb-abc123.vercel.app" } })).toBe("https://fsmb-abc123.vercel.app");
  });
  it("local development and previews use the local address they were opened on", () => {
    expect(pickSiteUrl({ env: { NEXT_PUBLIC_SITE_URL: "http://localhost:3000" }, host: "localhost:3004" })).toBe("http://localhost:3004");
    expect(pickSiteUrl({ env: {}, host: "127.0.0.1:3002" })).toBe("http://127.0.0.1:3002");
    expect(pickSiteUrl({ env: {} })).toBe("http://localhost:3000");
  });
  it("a forged Host header is never used outside localhost", () => {
    expect(pickSiteUrl({ env: { NEXT_PUBLIC_SITE_URL: "https://tracker.example.com" }, host: "evil.example" })).toBe("https://tracker.example.com");
    expect(pickSiteUrl({ env: {}, host: "localhost.evil.example" })).toBe("http://localhost:3000");
    expect(pickSiteUrl({ env: {}, host: "localhost:3004@evil.example" })).toBe("http://localhost:3000");
  });
  it("only http(s) origins are accepted", () => {
    expect(originOf("javascript:alert(1)")).toBeNull();
    expect(originOf("https://user:pw@host.example")).toBeNull();
    expect(originOf("host.example/path?q=1")).toBe("https://host.example");
    expect(resetRedirect("https://fsmb-project-tracker.vercel.app")).toBe("https://fsmb-project-tracker.vercel.app/reset-password");
  });
});

describe("the reset link's #fragment", () => {
  it("takes a recovery session only", () => {
    expect(readRecoveryFragment("#access_token=a.b.c&refresh_token=r1&type=recovery&expires_in=3600")).toEqual({ kind: "session", accessToken: "a.b.c", refreshToken: "r1" });
    expect(readRecoveryFragment("#access_token=a&refresh_token=r&type=magiclink")).toEqual({ kind: "none" });
    expect(readRecoveryFragment("#access_token=a&type=recovery")).toEqual({ kind: "none" });
    expect(readRecoveryFragment("")).toEqual({ kind: "none" });
  });
  it("reports an expired or used link", () => {
    expect(readRecoveryFragment("#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid")).toEqual({ kind: "error", code: "otp_expired" });
  });
});
