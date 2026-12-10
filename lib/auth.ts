import { cookies, headers } from "next/headers";
import { env } from "./env";
import {
  isAnonymous,
  newSessionId,
  SESSION_COOKIE,
  SESSION_HEADER,
  signUserIdCookie,
  verifyUserIdCookie,
  WECOM_COOKIE,
} from "./session";

export { isAnonymous, newSessionId, SESSION_COOKIE, signUserIdCookie, WECOM_COOKIE };

/**
 * 解析当前请求的已验签用户身份：
 * 1. 已签名的企业微信 OAuth Cookie（优先级最高，不再被匿名 cookie 覆盖）
 * 2. 已签名的浏览器匿名会话 Cookie，或由 middleware 为无 cookie 首请求即时派发的签名会话头
 * 3. 仅非 Vercel 本地开发模式且显式配置 WECOM_DEFAULT_USERID 时才允许默认账号兜底
 */
export async function currentUserId(): Promise<string> {
  const cookieStore = cookies();
  const fromWecom = await verifyUserIdCookie(cookieStore.get(WECOM_COOKIE)?.value);
  if (fromWecom) return fromWecom;

  const fromSession = await verifyUserIdCookie(cookieStore.get(SESSION_COOKIE)?.value);
  if (fromSession) return fromSession;

  const fromHeader = await verifyUserIdCookie(headers().get(SESSION_HEADER) || undefined);
  if (fromHeader) return fromHeader;

  if (!process.env.VERCEL) {
    const devFallback = env("WECOM_DEFAULT_USERID");
    if (devFallback) return devFallback;
  }

  return newSessionId();
}

export function oauthUrl(base: string): string {
  const corp = env("WECOM_CORP_ID");
  const agent = env("WECOM_AGENT_ID");
  const redirect = `${base}/api/wecom/oauth`;
  return (
    "https://open.weixin.qq.com/connect/oauth2/authorize" +
    `?appid=${encodeURIComponent(corp)}` +
    `&redirect_uri=${encodeURIComponent(redirect)}` +
    `&response_type=code&scope=snsapi_base` +
    `&state=mustdo&agentid=${encodeURIComponent(agent)}#wechat_redirect`
  );
}

/** 构造企业微信 Web 独立窗口扫码登录链接（支持电脑/手机普通浏览器扫码跨端同步同一 userid） */
export function qrOauthUrl(base: string): string {
  const corp = env("WECOM_CORP_ID");
  const agent = env("WECOM_AGENT_ID");
  const redirect = `${base}/api/wecom/oauth`;
  return (
    "https://login.work.weixin.qq.com/wwlogin/sso/login" +
    `?login_type=CorpApp` +
    `&appid=${encodeURIComponent(corp)}` +
    `&agentid=${encodeURIComponent(agent)}` +
    `&redirect_uri=${encodeURIComponent(redirect)}` +
    `&state=mustdo&lang=zh`
  );
}
