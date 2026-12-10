import { NextRequest, NextResponse } from "next/server";
import { currentUserId, isAnonymous, oauthUrl, qrOauthUrl } from "@/lib/auth";
import { env, wecomReady } from "@/lib/env";
import { siliconflowConfigured } from "@/lib/parse";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const userid = await currentUserId();
  const base = env("APP_BASE_URL") || req.nextUrl.origin;
  const wecom = wecomReady();
  const needOAuth = wecom && isAnonymous(userid) && Boolean(base);
  return NextResponse.json({
    userid,
    wecomReady: wecom,
    llm: siliconflowConfigured(),
    needOAuth,
    oauth: wecom && base ? oauthUrl(base) : "",
    qrOauth: wecom && base ? qrOauthUrl(base) : "",
  });
}
