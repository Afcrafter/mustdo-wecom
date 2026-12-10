import { NextRequest, NextResponse } from "next/server";
import { currentUserId } from "@/lib/auth";
import { checkRateLimit } from "@/lib/ratelimit";
import { getByUser, remove, upsert } from "@/lib/store";
import { sanitizeInterval, sanitizeIso, sanitizeTag, type Reminder } from "@/lib/types";

export const runtime = "nodejs";

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const userid = await currentUserId();
  const rl = await checkRateLimit(`items:u:${userid}`, 90, 60);
  if (!rl.allowed) {
    return NextResponse.json({ error: "操作过于频繁，请稍后再试" }, { status: 429 });
  }

  const cur = await getByUser(params.id, userid);
  if (!cur) return NextResponse.json({ error: "not found" }, { status: 404 });

  const patch = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }

  // 严格字段白名单，杜绝原型链污染或注入任意字段/负数间隔
  const next: Reminder = { ...cur };
  if (typeof patch.enabled === "boolean") {
    next.enabled = patch.enabled;
  }
  if (typeof patch.title === "string") {
    const t = patch.title.trim().slice(0, 120);
    if (t) next.title = t;
  }
  if (typeof patch.note === "string") {
    next.note = patch.note.trim().slice(0, 300);
  }
  if (patch.intervalMinutes !== undefined) {
    next.intervalMinutes = sanitizeInterval(patch.intervalMinutes);
  }
  if (patch.tag !== undefined) {
    next.tag = sanitizeTag(patch.tag);
  }
  const newRemindAt = sanitizeIso(patch.remindAt);
  if (newRemindAt) {
    next.remindAt = newRemindAt;
    if (patch.nextFireAt === undefined) {
      next.nextFireAt = newRemindAt;
    }
  }
  const newNextFireAt = sanitizeIso(patch.nextFireAt);
  if (newNextFireAt) {
    next.nextFireAt = newNextFireAt;
  }

  await upsert(next);
  return NextResponse.json({ item: next });
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const userid = await currentUserId();
  const rl = await checkRateLimit(`items:u:${userid}`, 90, 60);
  if (!rl.allowed) {
    return NextResponse.json({ error: "操作过于频繁，请稍后再试" }, { status: 429 });
  }
  const ok = await remove(params.id, userid);
  return NextResponse.json({ ok });
}
