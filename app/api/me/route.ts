import { NextResponse } from "next/server";
import { currentUserId, isAnonymous, oauthUrl } from "@/lib/auth";
import { env, wecomReady } from "@/lib/env";
import { siliconflowConfigured } from "@/lib/parse";

export const runtime = "nodejs";

export async function GET() {
  const userid = await currentUserId();
  const base = env("APP_BASE_URL");
  const wecom = wecomReady();
  return NextResponse.json({
    userid,
    wecomReady: wecom,
    llm: siliconflowConfigured(),
    needOAuth: wecom && isAnonymous(userid) && Boolean(base),
    oauth: wecom && base ? oauthUrl(base) : "",
  });
}
