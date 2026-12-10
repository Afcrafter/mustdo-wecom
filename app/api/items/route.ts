import { NextRequest, NextResponse } from "next/server";
import { currentUserId } from "@/lib/auth";
import { checkRateLimit } from "@/lib/ratelimit";
import { countByUser, listByUser, upsert } from "@/lib/store";
import {
  MAX_ITEMS_PER_USER,
  sanitizeInterval,
  sanitizeIso,
  sanitizeTag,
  type Reminder,
} from "@/lib/types";

export const runtime = "nodejs";

export async function GET() {
  const userid = await currentUserId();
  return NextResponse.json({ items: await listByUser(userid) });
}

export async function POST(req: NextRequest) {
  const userid = await currentUserId();
  const rl = await checkRateLimit(`items:u:${userid}`, 90, 60);
  if (!rl.allowed) {
    return NextResponse.json({ error: "操作过于频繁，请稍后再试" }, { status: 429 });
  }

  const existingCount = await countByUser(userid);
  if (existingCount >= MAX_ITEMS_PER_USER) {
    return NextResponse.json(
      { error: `最多保存 ${MAX_ITEMS_PER_USER} 条提醒，请先删除旧条目` },
      { status: 429 }
    );
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const title = typeof body.title === "string" ? body.title.trim().slice(0, 120) : "";
  if (!title) return NextResponse.json({ error: "title required" }, { status: 400 });

  const remindAt =
    sanitizeIso(body.remindAt) ?? new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const item: Reminder = {
    id: crypto.randomUUID().slice(0, 12),
    userid,
    title,
    note: typeof body.note === "string" ? body.note.trim().slice(0, 300) : "",
    remindAt,
    intervalMinutes: sanitizeInterval(body.intervalMinutes),
    nextFireAt: remindAt,
    enabled: true,
    lastFiredAt: null,
    tag: sanitizeTag(body.tag),
    createdAt: new Date().toISOString(),
  };
  await upsert(item);
  return NextResponse.json({ item });
}
