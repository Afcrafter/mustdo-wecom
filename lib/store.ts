import fs from "fs";
import path from "path";
import { Redis } from "@upstash/redis";
import { env } from "./env";
import { isAnonymous } from "./session";
import type { Reminder } from "./types";

const LEGACY_KEY = "mustdo:reminders";
const MIGRATED_KEY = "mustdo:v2:migrated";
const DUE_KEY = "mustdo:due";
const FILE = path.join(process.cwd(), ".data", "reminders.json");

let redisClient: Redis | null | undefined;
let migratedInProcess = false;
let migratingPromise: Promise<void> | null = null;
let localWriteQueue: Promise<unknown> = Promise.resolve();

export function getRedis(): Redis | null {
  if (redisClient !== undefined) return redisClient;
  const url = env("UPSTASH_REDIS_REST_URL");
  const token = env("UPSTASH_REDIS_REST_TOKEN");
  redisClient = url && token ? new Redis({ url, token }) : null;
  return redisClient;
}

function userKey(userid: string): string {
  return `mustdo:u:${userid}`;
}

function dueMember(userid: string, id: string): string {
  return `${userid}|${id}`;
}

function parseDueMember(member: string): { userid: string; id: string } | null {
  const sep = member.indexOf("|");
  if (sep <= 0 || sep >= member.length - 1) return null;
  return { userid: member.slice(0, sep), id: member.slice(sep + 1) };
}

function dueScore(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : Date.now();
}

/** 一次性平滑迁移旧版单体 JSON（mustdo:reminders）到按用户隔离 Hash + ZSET 索引 */
async function ensureMigrated(r: Redis): Promise<void> {
  if (migratedInProcess) return;
  if (migratingPromise) {
    await migratingPromise;
    return;
  }

  migratingPromise = (async () => {
    const [flag, legacy] = await r
      .pipeline()
      .get<string>(MIGRATED_KEY)
      .get<Reminder[]>(LEGACY_KEY)
      .exec();

    if (flag === "1") {
      migratedInProcess = true;
      return;
    }

    if (Array.isArray(legacy) && legacy.length > 0) {
      const p = r.pipeline();
      const byUser = new Map<string, Record<string, Reminder>>();
      const dueEntries: { score: number; member: string }[] = [];

      for (const item of legacy) {
        if (!item?.id || !item?.userid) continue;
        const bucket = byUser.get(item.userid) ?? {};
        bucket[item.id] = item;
        byUser.set(item.userid, bucket);
        if (item.enabled && !isAnonymous(item.userid)) {
          dueEntries.push({
            score: dueScore(item.nextFireAt),
            member: dueMember(item.userid, item.id),
          });
        }
      }

      for (const [uid, map] of byUser) {
        p.hset(userKey(uid), map);
      }
      if (dueEntries.length > 0) {
        p.zadd(DUE_KEY, dueEntries[0], ...dueEntries.slice(1));
      }
      p.set(MIGRATED_KEY, "1");
      await p.exec();
    } else {
      await r.set(MIGRATED_KEY, "1");
    }
    migratedInProcess = true;
  })();

  try {
    await migratingPromise;
  } finally {
    migratingPromise = null;
  }
}

/* ────────────────────── 本地 JSON 文件兜底（开发模式） ────────────────────── */

function readLocalAll(): Reminder[] {
  try {
    const raw = fs.readFileSync(FILE, "utf8");
    const rows = JSON.parse(raw);
    return Array.isArray(rows) ? (rows as Reminder[]) : [];
  } catch {
    return [];
  }
}

function writeLocalAll(rows: Reminder[]): void {
  if (process.env.VERCEL) {
    throw new Error("Vercel 上请配置 UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN");
  }
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(rows, null, 2), "utf8");
}

function withLocalLock<T>(fn: () => T): Promise<T> {
  const run = localWriteQueue.then(fn, fn);
  localWriteQueue = run.catch(() => {});
  return run;
}

/* ────────────────────── 对外 O(1) / O(k) 存储接口 ────────────────────── */

export async function listByUser(userid: string): Promise<Reminder[]> {
  const r = getRedis();
  if (r) {
    await ensureMigrated(r);
    const vals = (await r.hvals(userKey(userid))) as Reminder[];
    const list = Array.isArray(vals) ? vals : [];
    return list.sort((a, b) => a.nextFireAt.localeCompare(b.nextFireAt));
  }
  return readLocalAll()
    .filter((x) => x.userid === userid)
    .sort((a, b) => a.nextFireAt.localeCompare(b.nextFireAt));
}

export async function countByUser(userid: string): Promise<number> {
  const r = getRedis();
  if (r) {
    await ensureMigrated(r);
    return await r.hlen(userKey(userid));
  }
  return readLocalAll().filter((x) => x.userid === userid).length;
}

export async function getByUser(id: string, userid: string): Promise<Reminder | undefined> {
  const r = getRedis();
  if (r) {
    await ensureMigrated(r);
    const item = await r.hget<Reminder>(userKey(userid), id);
    return item ?? undefined;
  }
  return readLocalAll().find((x) => x.id === id && x.userid === userid);
}

/** 批量写入/更新同一批提醒（单次 Redis Pipeline 完成，零跨用户竞态） */
export async function upsertBatch(items: Reminder[]): Promise<Reminder[]> {
  if (items.length === 0) return [];
  const r = getRedis();
  if (r) {
    await ensureMigrated(r);
    const p = r.pipeline();
    const byUser = new Map<string, Record<string, Reminder>>();
    const toAdd: { score: number; member: string }[] = [];
    const toRem: string[] = [];

    for (const item of items) {
      const bucket = byUser.get(item.userid) ?? {};
      bucket[item.id] = item;
      byUser.set(item.userid, bucket);
      const member = dueMember(item.userid, item.id);
      if (item.enabled && !isAnonymous(item.userid)) {
        toAdd.push({ score: dueScore(item.nextFireAt), member });
      } else {
        toRem.push(member);
      }
    }

    for (const [uid, kv] of byUser) {
      p.hset(userKey(uid), kv);
    }
    if (toAdd.length > 0) {
      p.zadd(DUE_KEY, toAdd[0], ...toAdd.slice(1));
    }
    if (toRem.length > 0) {
      p.zrem(DUE_KEY, ...toRem);
    }
    await p.exec();
    return items;
  }

  return withLocalLock(() => {
    const rows = readLocalAll();
    const map = new Map<string, number>();
    rows.forEach((row, idx) => map.set(`${row.userid}|${row.id}`, idx));
    for (const item of items) {
      const k = `${item.userid}|${item.id}`;
      const idx = map.get(k);
      if (idx !== undefined) {
        rows[idx] = item;
      } else {
        map.set(k, rows.length);
        rows.push(item);
      }
    }
    writeLocalAll(rows);
    return items;
  });
}

export async function upsert(item: Reminder): Promise<Reminder> {
  await upsertBatch([item]);
  return item;
}

export async function remove(id: string, userid: string): Promise<boolean> {
  const r = getRedis();
  if (r) {
    await ensureMigrated(r);
    const [deleted] = await r
      .pipeline()
      .hdel(userKey(userid), id)
      .zrem(DUE_KEY, dueMember(userid, id))
      .exec();
    return Number(deleted) > 0;
  }

  return withLocalLock(() => {
    const rows = readLocalAll();
    const next = rows.filter((x) => !(x.id === id && x.userid === userid));
    if (next.length === rows.length) return false;
    writeLocalAll(next);
    return true;
  });
}

/** O(log N + k) 查询已到期的企业微信提醒；无到期时仅 1 次微小 ZRANGE */
export async function listDue(nowIso: string): Promise<Reminder[]> {
  const r = getRedis();
  if (r) {
    await ensureMigrated(r);
    const nowMs = dueScore(nowIso);
    const members = await r.zrange<string[]>(DUE_KEY, 0, nowMs, { byScore: true });
    if (!Array.isArray(members) || members.length === 0) return [];

    const parsed = members.map(parseDueMember).filter((x): x is { userid: string; id: string } => Boolean(x));
    if (parsed.length === 0) return [];

    const p = r.pipeline();
    for (const entry of parsed) {
      p.hget<Reminder>(userKey(entry.userid), entry.id);
    }
    const fetched = (await p.exec()) as (Reminder | null)[];

    const due: Reminder[] = [];
    const staleMembers: string[] = [];
    for (let i = 0; i < parsed.length; i++) {
      const item = fetched[i];
      const member = dueMember(parsed[i].userid, parsed[i].id);
      if (!item || !item.enabled || isAnonymous(item.userid) || dueScore(item.nextFireAt) > nowMs) {
        // 自动清理失效或已调整时间的脏索引
        if (!item || !item.enabled || isAnonymous(item.userid)) {
          staleMembers.push(member);
        }
        continue;
      }
      due.push(item);
    }

    if (staleMembers.length > 0) {
      await r.zrem(DUE_KEY, ...staleMembers);
    }
    return due;
  }

  return readLocalAll().filter(
    (x) => x.enabled && !isAnonymous(x.userid) && x.nextFireAt <= nowIso
  );
}
