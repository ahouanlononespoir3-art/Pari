import { NextResponse } from "next/server";

/** Vérifie le secret Vercel Cron (Authorization: Bearer <CRON_SECRET>). */
export function requireCronAuth(req: Request): NextResponse | null {
  const secret = process.env.CRON_SECRET;
  // En local sans secret, on autorise (dev uniquement). En prod, secret obligatoire.
  if (!secret) {
    if (process.env.NODE_ENV === "production") {
      return NextResponse.json({ error: "CRON_SECRET non configuré" }, { status: 500 });
    }
    return null;
  }
  const auth = req.headers.get("authorization");
  if (auth !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  return null;
}

export function badRequest(message: string): NextResponse {
  return NextResponse.json({ error: message }, { status: 400 });
}
