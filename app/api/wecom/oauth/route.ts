import { NextRequest, NextResponse } from "next/server";
import { signUserIdCookie, WECOM_COOKIE } from "@/lib/auth";
import { env } from "@/lib/env";
import { useridFromCode } from "@/lib/wecom-api";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const code = req.nextUrl.searchParams.get("code") || "";
  const base = env("APP_BASE_URL") || req.nextUrl.origin;
  if (!code) {
    return NextResponse.redirect(base + "/?oauth=nocode");
  }
  try {
    const userid = await useridFromCode(code);
    const signed = await signUserIdCookie(userid);
    const res = NextResponse.redirect(base + "/");
    res.cookies.set(WECOM_COOKIE, signed, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });
    return res;
  } catch (err) {
    const why = err instanceof Error ? err.message : "unknown";
    return NextResponse.redirect(base + `/?oauth=fail&why=${encodeURIComponent(why)}`);
  }
}
