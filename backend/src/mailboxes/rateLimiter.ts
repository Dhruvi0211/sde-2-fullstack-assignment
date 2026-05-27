import { redis } from '../config/redis';
import { pool } from '../config/db';
import type { RowDataPacket } from 'mysql2';

interface RedisLike {
  get(key: string): Promise<string | null>;
  ttl(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  incr(key: string): Promise<number>;
  decr(key: string): Promise<number>;
  set(key: string, value: string, mode: string, duration: number): Promise<string | null>;
}

export interface Mailbox {
  id: number;
  user_id: number;
  email: string;
  daily_limit: number;
  hourly_limit: number;
}

export type LimitReason = 'daily' | 'hourly';
export type CheckResult =
  | { allowed: true }
  | { allowed: false; reason: LimitReason };

function dayKey(mailboxId: number, now = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `rl:daily:${mailboxId}:${y}-${m}-${d}`;
}

function hourKey(mailboxId: number, now = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const h = String(now.getUTCHours()).padStart(2, '0');
  return `rl:hourly:${mailboxId}:${y}-${m}-${d}T${h}`;
}

const DAILY_WINDOW_SECONDS = 86400;
const HOURLY_WINDOW_SECONDS = 3600;

export async function getMailbox(mailboxId: number): Promise<Mailbox | null> {
  const [rows] = await pool.execute<RowDataPacket[]>(
    'SELECT id, user_id, email, daily_limit, hourly_limit FROM mailboxes WHERE id = ?',
    [mailboxId],
  );
  return (rows[0] as Mailbox) ?? null;
}

async function ensureExpiry(redisClient: RedisLike, key: string, ttl: number): Promise<void> {
  const currentTtl = await redisClient.ttl(key);
  if (currentTtl === -1) {
    await redisClient.expire(key, ttl);
  }
}

/**
 * Check whether the mailbox can send another email right now, and if so,
 * increment the counter. Returns { allowed: false } when a limit would be
 * crossed.
 */
export async function checkAndIncrementWithMailbox(
  redisClient: RedisLike,
  mailbox: Mailbox,
): Promise<CheckResult> {
  const dKey = dayKey(mailbox.id);
  const hKey = hourKey(mailbox.id);

  const newDaily = await redisClient.incr(dKey);
  if (newDaily === 1) {
    await redisClient.expire(dKey, DAILY_WINDOW_SECONDS);
  } else {
    await ensureExpiry(redisClient, dKey, DAILY_WINDOW_SECONDS);
  }

  if (newDaily > mailbox.daily_limit) {
    await redisClient.decr(dKey);
    return { allowed: false, reason: 'daily' };
  }

  const newHourly = await redisClient.incr(hKey);
  if (newHourly === 1) {
    await redisClient.expire(hKey, HOURLY_WINDOW_SECONDS);
  } else {
    await ensureExpiry(redisClient, hKey, HOURLY_WINDOW_SECONDS);
  }

  if (newHourly > mailbox.hourly_limit) {
    await redisClient.decr(hKey);
    await redisClient.decr(dKey);
    return { allowed: false, reason: 'hourly' };
  }

  return { allowed: true };
}

export async function checkAndIncrementWithRedis(
  redisClient: RedisLike,
  mailboxId: number,
): Promise<CheckResult> {
  const mailbox = await getMailbox(mailboxId);
  if (!mailbox) return { allowed: false, reason: 'daily' };
  return checkAndIncrementWithMailbox(redisClient, mailbox);
}

export async function checkAndIncrement(mailboxId: number): Promise<CheckResult> {
  return checkAndIncrementWithRedis(redis, mailboxId);
}

export interface QuotaSnapshot {
  mailboxId: number;
  email: string;
  daily: { used: number; limit: number };
  hourly: { used: number; limit: number };
}

export async function readQuota(mailboxId: number): Promise<QuotaSnapshot | null> {
  const mailbox = await getMailbox(mailboxId);
  if (!mailbox) return null;

  const dKey = dayKey(mailboxId);
  const hKey = hourKey(mailboxId);

  let dailyRaw = await redis.get(dKey);
  if (dailyRaw === null) {
    await redis.set(dKey, '0', 'EX', DAILY_WINDOW_SECONDS);
    dailyRaw = '0';
  }

  let hourlyRaw = await redis.get(hKey);
  if (hourlyRaw === null) {
    await redis.set(hKey, '0', 'EX', HOURLY_WINDOW_SECONDS);
    hourlyRaw = '0';
  }

  return {
    mailboxId,
    email: mailbox.email,
    daily: { used: parseInt(dailyRaw, 10), limit: mailbox.daily_limit },
    hourly: { used: parseInt(hourlyRaw, 10), limit: mailbox.hourly_limit },
  };
}

/**
 * Approximate remaining budget for a mailbox in a given window. Used by the
 * resume code path to decide how many sends to schedule "today".
 */
export async function remainingBudget(mailboxId: number): Promise<{
  daily: number;
  hourly: number;
} | null> {
  const snapshot = await readQuota(mailboxId);
  if (!snapshot) return null;
  return {
    daily: Math.max(0, snapshot.daily.limit - snapshot.daily.used),
    hourly: Math.max(0, snapshot.hourly.limit - snapshot.hourly.used),
  };
}
