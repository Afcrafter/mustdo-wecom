import type { NextRequest } from "next/server";
import { getRedis } from "./store";

const memBuckets = new Map<string, { count: number; resetAt: number }>();

export function clientIp(req: NextRequest): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  const realIp = req.headers.get("x-real-ip")?.trim();
  return (realIp || "unknown").slice(0, 64);
}

/**
 * 轻量固定窗口限流（Redis INCR+EXPIRE 单次 Pipeline，本地无 Redis 时回退内存桶）。
 * 用于在多人共享 Key 时防止单个用户或 IP 刷爆 SiliconFlow 额度或写满存储。
 */
export async function checkRateLimit(
  bucketKey: string,
  limit: number,
  windowSeconds: number
): Promise<{ allowed: boolean; remaining: number }> {
  const r = getRedis();
  const windowId = Math.floor(Date.now() / (windowSeconds * 1000));
  const fullKey = `mustdo:rl:${bucketKey}:${windowId}`;

  if (r) {
    try {
      const [count] = await r.pipeline().incr(fullKey).expire(fullKey, windowSeconds + 5).exec();
      const n = Number(count) || 1;
      return { allowed: n <= limit, remaining: Math.max(0, limit - n) };
    } catch {
      // Redis 瞬时异常时降级内存桶，不阻断正常请求
    }
  }

  const now = Date.now();
  const entry = memBuckets.get(fullKey);
  if (!entry || now >= entry.resetAt) {
    memBuckets.set(fullKey, { count: 1, resetAt: now + windowSeconds * 1000 });
    if (memBuckets.size > 2000) {
      for (const [k, v] of memBuckets) {
        if (now >= v.resetAt) memBuckets.delete(k);
      }
    }
    return { allowed: true, remaining: limit - 1 };
  }
  entry.count += 1;
  return { allowed: entry.count <= limit, remaining: Math.max(0, limit - entry.count) };
}
