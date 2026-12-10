import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import {
  newSessionId,
  SESSION_COOKIE,
  SESSION_HEADER,
  signUserIdCookie,
  verifyUserIdCookie,
} from "@/lib/session";

export async function middleware(req: NextRequest) {
  // 1) 企微可信域名校验文件
  const filename = (process.env.WECOM_VERIFY_FILENAME || "").trim();
  const content = (process.env.WECOM_VERIFY_CONTENT || "").trim();
  if (filename && content) {
    const path = req.nextUrl.pathname.replace(/^\//, "");
    if (path === filename) {
      return new NextResponse(content, {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    }
  }

  // 2) 内部定时与企微回调路由不需要分配浏览器匿名 cookie
  const pathname = req.nextUrl.pathname;
  if (pathname === "/api/tick" || pathname.startsWith("/api/wecom/")) {
    return NextResponse.next();
  }

  // 3) 校验并派发签名后的 mdu_userid：
  //    通过请求头透传给本次后端 Route Handler，彻底杜绝无 Cookie 首请求串入默认账号。
  const rawCookie = req.cookies.get(SESSION_COOKIE)?.value;
  const verified = await verifyUserIdCookie(rawCookie);
  if (verified) {
    return NextResponse.next();
  }

  const freshToken = await signUserIdCookie(newSessionId());
  const reqHeaders = new Headers(req.headers);
  reqHeaders.set(SESSION_HEADER, freshToken);

  const resp = NextResponse.next({ request: { headers: reqHeaders } });
  resp.cookies.set(SESSION_COOKIE, freshToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });
  return resp;
}

export const config = {
  matcher: ["/:path*"],
};
