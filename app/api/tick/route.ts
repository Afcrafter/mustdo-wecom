import { NextRequest, NextResponse } from "next/server";
import { env } from "@/lib/env";
import { sendRemind } from "@/lib/wecom-api";
import { listDue, upsertBatch } from "@/lib/store";
import type { Reminder } from "@/lib/types";

export const runtime = "nodejs";

const SEND_CONCURRENCY = 8;

function authorized(req: NextRequest): boolean {
  const secret = env("CRON_SECRET");
  if (!secret) return true;
  const header = req.headers.get("authorization") || "";
  const q = req.nextUrl.searchParams.get("secret") || "";
  return header === `Bearer ${secret}` || q === secret;
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const now = new Date();
  const nowIso = now.toISOString();
  const due = await listDue(nowIso);
  if (due.length === 0) {
    return NextResponse.json({ ok: true, checked: 0, sent: [], errors: [], at: nowIso });
  }

  const base = env("APP_BASE_URL") || req.nextUrl.origin;
  const sent: string[] = [];
  const errors: string[] = [];
  const updated: Reminder[] = [];

  // 分片并发推送 + 单次批量回写，替代原来的串行 N×M 逐条全表读写
  for (let i = 0; i < due.length; i += SEND_CONCURRENCY) {
    const chunk = due.slice(i, i + SEND_CONCURRENCY);
    const results = await Promise.allSettled(
      chunk.map(async (item) => {
        await sendRemind(
          item.userid,
          `提醒：${item.title}`,
          `${item.note || "到点了，打开时间表看下一步。"}\n间隔：${item.intervalMinutes ? `每 ${item.intervalMinutes} 分钟` : "仅一次"}`,
          base
        );
        return item;
      })
    );

    for (let j = 0; j < results.length; j++) {
      const r = results[j];
      const item = chunk[j];
      if (r.status === "fulfilled") {
        sent.push(item.id);
        const nextItem: Reminder = {
          ...item,
          lastFiredAt: nowIso,
          nextFireAt:
            item.intervalMinutes > 0
              ? new Date(now.getTime() + item.intervalMinutes * 60 * 1000).toISOString()
              : item.nextFireAt,
          enabled: item.intervalMinutes > 0 ? item.enabled : false,
        };
        updated.push(nextItem);
      } else {
        errors.push(`${item.id}: ${r.reason instanceof Error ? r.reason.message : "send fail"}`);
      }
    }
  }

  if (updated.length > 0) {
    await upsertBatch(updated);
  }

  return NextResponse.json({ ok: true, checked: due.length, sent, errors, at: nowIso });
}
