import { NextRequest, NextResponse } from "next/server";
import { currentUserId } from "@/lib/auth";
import { parseTasks, siliconflowConfigured } from "@/lib/parse";
import { checkRateLimit, clientIp } from "@/lib/ratelimit";
import { countByUser, upsertBatch } from "@/lib/store";
import { MAX_ITEMS_PER_USER, sanitizeInterval, sanitizeTag, type Reminder } from "@/lib/types";

export const runtime = "nodejs";

const MAX_TEXT_LEN = 1000;

/** 一句话/一段话 → 识别成 N 条提醒并用单次 Pipeline 批量写入当前用户空间 */
export async function POST(req: NextRequest) {
  const userid = await currentUserId();
  const ip = clientIp(req);

  // 多人共享 Key 防护：单用户 15 次/分钟，单 IP 25 次/分钟
  const [userRl, ipRl] = await Promise.all([
    checkRateLimit(`parse:u:${userid}`, 15, 60),
    checkRateLimit(`parse:ip:${ip}`, 25, 60),
  ]);
  if (!userRl.allowed || !ipRl.allowed) {
    return NextResponse.json(
      { error: "操作太快啦，请稍等一分钟再试" },
      { status: 429 }
    );
  }

  const body = (await req.json().catch(() => ({}))) as { text?: unknown };
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text) return NextResponse.json({ error: "写点什么再发送" }, { status: 400 });
  if (text.length > MAX_TEXT_LEN) {
    return NextResponse.json(
      { error: `输入内容过长（最多 ${MAX_TEXT_LEN} 字）` },
      { status: 400 }
    );
  }

  const existingCount = await countByUser(userid);
  if (existingCount >= MAX_ITEMS_PER_USER) {
    return NextResponse.json(
      { error: `最多保存 ${MAX_ITEMS_PER_USER} 条提醒，请先清理已完成的条目` },
      { status: 429 }
    );
  }

  const { tasks, llm } = await parseTasks(text);
  const nowIso = new Date().toISOString();
  const room = Math.max(0, MAX_ITEMS_PER_USER - existingCount);

  const saved: Reminder[] = [];
  for (const t of tasks) {
    if (!t.title || saved.length >= room) continue;
    saved.push({
      id: crypto.randomUUID().slice(0, 12),
      userid,
      title: t.title.slice(0, 120),
      note: (t.note || "").slice(0, 300),
      remindAt: t.remindAt,
      intervalMinutes: sanitizeInterval(t.intervalMinutes),
      nextFireAt: t.remindAt,
      enabled: true,
      lastFiredAt: null,
      tag: sanitizeTag(t.tag),
      createdAt: nowIso,
    });
  }

  if (saved.length > 0) {
    await upsertBatch(saved);
  }

  return NextResponse.json({
    ok: true,
    engine: llm ? "siliconflow" : "local",
    llmConfigured: siliconflowConfigured(),
    count: saved.length,
    items: saved,
  });
}
