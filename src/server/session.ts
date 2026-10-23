import { cookies } from "next/headers";
import { getDb } from "./db";
import { ADMIN_COOKIE, SESSION_COOKIE, isAdminCookie, viewerFromToken, type Viewer } from "./auth";

/** Server-component helpers (the API routes use the cookie-header variants in auth.ts). */
export async function currentViewer(): Promise<Viewer | null> {
  const c = await cookies();
  return viewerFromToken(getDb(), c.get(SESSION_COOKIE)?.value);
}
export async function isOperator(): Promise<boolean> {
  const c = await cookies();
  return isAdminCookie(c.get(ADMIN_COOKIE)?.value);
}
