/**
 * Edge & Node 共用的多用户会话签名/验签工具（纯 Web Crypto HMAC-SHA256）。
 * 防止伪造 mdu_userid / wecom_userid Cookie 越权读取或操作他人提醒。
 */

export const SESSION_COOKIE = "mdu_userid";
export const WECOM_COOKIE = "wecom_userid";
export const SESSION_HEADER = "x-mustdo-session";

const USERID_RE = /^[a-zA-Z0-9_@.-]{1,64}$/;
let cachedKeySecret = "";
let cachedCryptoKey: CryptoKey | null = null;

function sessionSecret(): string {
  return (
    process.env.SESSION_SECRET ||
    process.env.WECOM_ENCODING_AES_KEY ||
    process.env.CRON_SECRET ||
    process.env.WECOM_TOKEN ||
    process.env.SILICONFLOW_API_KEY ||
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    "mustdo-local-ephemeral-secret"
  ).trim();
}

export function isValidUserId(id: string): boolean {
  return USERID_RE.test(id);
}

export function newSessionId(): string {
  return "me_" + crypto.randomUUID().replace(/-/g, "").slice(0, 18);
}

export function isAnonymous(id: string): boolean {
  return !id || id === "dev" || id.startsWith("me_");
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function getHmacKey(): Promise<CryptoKey> {
  const secret = sessionSecret();
  if (cachedCryptoKey && cachedKeySecret === secret) return cachedCryptoKey;
  const enc = new TextEncoder().encode(secret);
  const key = await crypto.subtle.importKey(
    "raw",
    enc,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  cachedKeySecret = secret;
  cachedCryptoKey = key;
  return key;
}

async function signRaw(value: string): Promise<string> {
  const key = await getHmacKey();
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return toBase64Url(new Uint8Array(sig)).slice(0, 24);
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function signUserIdCookie(userid: string): Promise<string> {
  if (!isValidUserId(userid)) {
    throw new Error("invalid userid");
  }
  const mac = await signRaw(userid);
  return `${userid}.${mac}`;
}

export async function verifyUserIdCookie(raw: string | undefined): Promise<string | null> {
  if (!raw) return null;
  const idx = raw.lastIndexOf(".");
  if (idx <= 0) return null;
  const userid = raw.slice(0, idx);
  const sig = raw.slice(idx + 1);
  if (!isValidUserId(userid) || !sig) return null;
  const expected = await signRaw(userid);
  return constantTimeEqual(sig, expected) ? userid : null;
}
