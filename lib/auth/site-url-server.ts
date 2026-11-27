import "server-only";
import { headers } from "next/headers";
import { pickSiteUrl } from "@/lib/auth/site-url";

/** This app's public address for the current request (see pickSiteUrl for the rules). */
export async function siteUrl(): Promise<string> {
  const h = await headers();
  return pickSiteUrl({
    env: {
      NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL, VERCEL: process.env.VERCEL, VERCEL_ENV: process.env.VERCEL_ENV,
      VERCEL_URL: process.env.VERCEL_URL, VERCEL_PROJECT_PRODUCTION_URL: process.env.VERCEL_PROJECT_PRODUCTION_URL,
    },
    host: h.get("x-forwarded-host") ?? h.get("host"),
    proto: h.get("x-forwarded-proto"),
  });
}
