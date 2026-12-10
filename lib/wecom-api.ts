import { env } from "./env";
import { getRedis } from "./store";

const WECOM_TOKEN_KEY = "mustdo:wecom:access_token";
let cached: { token: string; expireAt: number } | null = null;
let inflightToken: Promise<string> | null = null;

function wecomBase(): string {
  return (env("WECOM_API_BASE_URL") || "https://qyapi.weixin.qq.com").replace(/\/+$/, "");
}

/** 获取企微 access_token：三级缓存（进程内存 -> Redis 共享缓存 -> 并发去重请求），大幅减少对 VPS/企微的重复鉴权请求 */
export async function accessToken(): Promise<string> {
  if (cached && Date.now() < cached.expireAt) return cached.token;
  if (inflightToken) return inflightToken;

  inflightToken = (async () => {
    const r = getRedis();
    if (r) {
      const shared = await r.get<string>(WECOM_TOKEN_KEY).catch(() => null);
      if (shared) {
        cached = { token: shared, expireAt: Date.now() + 60_000 };
        return shared;
      }
    }

    const corpid = env("WECOM_CORP_ID");
    const secret = env("WECOM_SECRET");
    if (!corpid || !secret) throw new Error("WECOM_CORP_ID / WECOM_SECRET 未配置");

    const url = `${wecomBase()}/cgi-bin/gettoken?corpid=${encodeURIComponent(corpid)}&corpsecret=${encodeURIComponent(secret)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    const data = (await res.json()) as { access_token?: string; expires_in?: number; errmsg?: string };
    if (!data.access_token) throw new Error(data.errmsg || "gettoken failed");

    const ttlSec = Math.max(60, (data.expires_in || 7200) - 180);
    cached = { token: data.access_token, expireAt: Date.now() + ttlSec * 1000 };
    if (r) {
      await r.set(WECOM_TOKEN_KEY, data.access_token, { ex: ttlSec }).catch(() => {});
    }
    return cached.token;
  })();

  try {
    return await inflightToken;
  } finally {
    inflightToken = null;
  }
}

export async function useridFromCode(code: string): Promise<string> {
  const token = await accessToken();
  const url = `${wecomBase()}/cgi-bin/user/getuserinfo?access_token=${token}&code=${encodeURIComponent(code)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  const data = (await res.json()) as {
    userid?: string;
    UserId?: string;
    openid?: string;
    OpenId?: string;
    errmsg?: string;
  };
  const id = data.userid || data.UserId;
  if (!id) {
    if (data.openid || data.OpenId) {
      throw new Error("当前账号未加入该企业微信通讯录，无法同步企微推送");
    }
    throw new Error(data.errmsg || "oauth failed");
  }
  return id;
}

export async function sendRemind(userid: string, title: string, description: string, jump: string): Promise<void> {
  const token = await accessToken();
  const agentid = Number(env("WECOM_AGENT_ID"));
  const body = {
    touser: userid,
    msgtype: "textcard",
    agentid,
    textcard: {
      title,
      description,
      url: jump,
      btntxt: "打开时间表",
    },
  };
  const res = await fetch(`${wecomBase()}/cgi-bin/message/send?access_token=${token}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const data = (await res.json()) as { errcode?: number; errmsg?: string };
  if (data.errcode === 40014 || data.errcode === 42001) {
    // token 提前失效时清缓存重试一次
    cached = null;
    const r = getRedis();
    if (r) await r.del(WECOM_TOKEN_KEY).catch(() => {});
    const fresh = await accessToken();
    const retryRes = await fetch(`${wecomBase()}/cgi-bin/message/send?access_token=${fresh}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const retryData = (await retryRes.json()) as { errcode?: number; errmsg?: string };
    if (retryData.errcode) throw new Error(retryData.errmsg || `send ${retryData.errcode}`);
    return;
  }
  if (data.errcode) throw new Error(data.errmsg || `send ${data.errcode}`);
}
