import { pool } from '../config/db';
import { Queue } from 'bullmq';
import { bullConnection } from '../config/redis';
import { getSteps, getProspects, setSequenceStatus, type Step } from './service';
import { remainingBudget, readQuota } from '../mailboxes/rateLimiter';
import type { RowDataPacket, ResultSetHeader } from 'mysql2';

export const SEND_QUEUE = 'email-send';
export const sendQueue = new Queue(SEND_QUEUE, { connection: bullConnection });

const MS_PER_DAY = 24 * 60 * 60 * 1000;

interface ScheduleOpts {
  sequenceId: number;
  /** When to start scheduling from. Defaults to now. */
  from?: Date;
}

interface ScheduleResult {
  scheduled: number;
  skipped: number;
}

interface PendingEmailRow extends RowDataPacket {
  id: number;
  step_id: number;
  prospect_id: number;
  mailbox_id: number;
  step_order: number;
  delay_days: number;
}

interface MailboxBudget {
  dailyLimit: number;
  hourlyLimit: number;
  currentDailyRemaining: number;
  currentHourlyRemaining: number;
  dailyRemainingByDate: Map<string, number>;
  hourlyRemainingByHour: Map<string, number>;
}

function isoDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function isoHourKey(date: Date): string {
  return `${isoDateKey(date)}T${String(date.getUTCHours()).padStart(2, '0')}`;
}

async function buildMailboxBudget(mailboxId: number): Promise<MailboxBudget | null> {
  const quota = await readQuota(mailboxId);
  if (!quota) return null;

  return {
    dailyLimit: quota.daily.limit,
    hourlyLimit: quota.hourly.limit,
    currentDailyRemaining: Math.max(0, quota.daily.limit - quota.daily.used),
    currentHourlyRemaining: Math.max(0, quota.hourly.limit - quota.hourly.used),
    dailyRemainingByDate: new Map(),
    hourlyRemainingByHour: new Map(),
  };
}

function consumeBudget(budget: MailboxBudget, scheduledAt: Date): boolean {
  const dayKey = isoDateKey(scheduledAt);
  const hourKey = isoHourKey(scheduledAt);
  const isCurrentDay = dayKey === isoDateKey(new Date());
  const isCurrentHour = hourKey === isoHourKey(new Date());

  const dayRemaining = budget.dailyRemainingByDate.has(dayKey)
    ? budget.dailyRemainingByDate.get(dayKey)!
    : isCurrentDay
    ? budget.currentDailyRemaining
    : budget.dailyLimit;
  const hourRemaining = budget.hourlyRemainingByHour.has(hourKey)
    ? budget.hourlyRemainingByHour.get(hourKey)!
    : isCurrentHour
    ? budget.currentHourlyRemaining
    : budget.hourlyLimit;

  if (dayRemaining <= 0 || hourRemaining <= 0) {
    return false;
  }

  budget.dailyRemainingByDate.set(dayKey, dayRemaining - 1);
  budget.hourlyRemainingByHour.set(hourKey, hourRemaining - 1);
  return true;
}

function getNextAvailableTime(budget: MailboxBudget, candidate: Date): Date {
  const now = new Date();
  let scheduledAt = candidate < now ? new Date(now) : new Date(candidate);

  while (!consumeBudget(budget, scheduledAt)) {
    const nextHour = new Date(scheduledAt);
    nextHour.setUTCMinutes(0, 0, 0);
    nextHour.setUTCHours(nextHour.getUTCHours() + 1);

    const dayKey = isoDateKey(scheduledAt);
    const dayRemaining = budget.dailyRemainingByDate.has(dayKey)
      ? budget.dailyRemainingByDate.get(dayKey)!
      : dayKey === isoDateKey(now)
      ? budget.currentDailyRemaining
      : budget.dailyLimit;

    if (dayRemaining <= 0) {
      scheduledAt = new Date(Date.UTC(scheduledAt.getUTCFullYear(), scheduledAt.getUTCMonth(), scheduledAt.getUTCDate() + 1, 0, 0, 0, 0));
      continue;
    }

    scheduledAt = nextHour;
  }

  return scheduledAt;
}

async function addDelayedJob(scheduledEmailId: number, scheduledAt: Date): Promise<void> {
  const delay = Math.max(0, scheduledAt.getTime() - Date.now());
  await sendQueue.add('send', { scheduledEmailId }, {
    delay,
    jobId: `se-${scheduledEmailId}`,
  });
}

/**
 * Schedule a sequence: for each (prospect, step) pair, create a
 * `scheduled_emails` row and enqueue a delayed BullMQ job.
 */
export async function scheduleSequence(opts: ScheduleOpts): Promise<ScheduleResult> {
  const { sequenceId, from = new Date() } = opts;

  const steps = await getSteps(sequenceId);
  const prospects = await getProspects(sequenceId);
  const mailboxId = await pickMailboxForSequence(sequenceId);

  let scheduled = 0;
  let skipped = 0;

  for (const prospect of prospects) {
    if (prospect.status !== 'active') {
      skipped++;
      continue;
    }

    let nextScheduledAt = new Date(from);
    for (const step of steps) {
      try {
        nextScheduledAt = new Date(nextScheduledAt.getTime() + step.delay_days * MS_PER_DAY);

        const [result] = await pool.execute<ResultSetHeader>(
          `INSERT INTO scheduled_emails
             (sequence_id, step_id, prospect_id, mailbox_id, scheduled_at, status, attempts)
           VALUES (?, ?, ?, ?, ?, 'pending', 0)`,
          [sequenceId, step.id, prospect.id, mailboxId, nextScheduledAt],
        );

        await addDelayedJob(result.insertId, nextScheduledAt);
        scheduled++;
      } catch (err) {
        console.error(
          `[scheduler] step skipped for prospect ${prospect.id}:`,
          (err as Error).message,
        );
        skipped++;
      }
    }
  }

  await setSequenceStatus(sequenceId, 'active');
  return { scheduled, skipped };
}

export async function resumeSequence(sequenceId: number): Promise<ScheduleResult> {
  const [rows] = await pool.execute<PendingEmailRow[]>(
    `SELECT se.id, se.step_id, se.prospect_id, se.mailbox_id,
            ss.step_order, ss.delay_days
       FROM scheduled_emails se
       JOIN sequence_steps ss ON ss.id = se.step_id
      WHERE se.sequence_id = ? AND se.status = 'pending'
      ORDER BY se.prospect_id ASC, ss.step_order ASC`,
    [sequenceId],
  );

  const byProspect = new Map<number, PendingEmailRow[]>();
  for (const row of rows) {
    const bucket = byProspect.get(row.prospect_id) ?? [];
    bucket.push(row);
    byProspect.set(row.prospect_id, bucket);
  }

  let scheduled = 0;
  let skipped = 0;
  const budgets = new Map<number, MailboxBudget | null>();

  for (const pendingRows of byProspect.values()) {
    let nextScheduledAt = new Date();

    for (const row of pendingRows) {
      const mailboxBudget = budgets.has(row.mailbox_id)
        ? budgets.get(row.mailbox_id)!
        : await buildMailboxBudget(row.mailbox_id);
      budgets.set(row.mailbox_id, mailboxBudget);

      if (!mailboxBudget) {
        skipped++;
        continue;
      }

      nextScheduledAt = new Date(nextScheduledAt.getTime() + row.delay_days * MS_PER_DAY);
      const scheduledAt = getNextAvailableTime(mailboxBudget, nextScheduledAt);

      await pool.execute(
        'UPDATE scheduled_emails SET scheduled_at = ? WHERE id = ?',
        [scheduledAt, row.id],
      );
      await addDelayedJob(row.id, scheduledAt);
      scheduled++;
      nextScheduledAt = scheduledAt;
    }
  }

  return { scheduled, skipped };
}

async function pickMailboxForSequence(sequenceId: number): Promise<number> {
  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT m.id
       FROM sequences s
       JOIN mailboxes m ON m.user_id = s.user_id
      WHERE s.id = ?
      ORDER BY m.id ASC
      LIMIT 1`,
    [sequenceId],
  );
  if (rows.length === 0) {
    throw new Error('no mailbox available for sequence');
  }
  return rows[0].id as number;
}

export async function cancelDelayedJobs(sequenceId: number): Promise<number> {
  const jobs = await sendQueue.getJobs(['delayed', 'waiting', 'active'], 0, 5000);
  let cancelled = 0;
  for (const job of jobs) {
    const seId = job.data?.scheduledEmailId as number | undefined;
    if (!seId) continue;
    const [rows] = await pool.execute<RowDataPacket[]>(
      'SELECT sequence_id FROM scheduled_emails WHERE id = ? LIMIT 1',
      [seId],
    );
    if (rows[0]?.sequence_id === sequenceId) {
      try {
        await job.remove();
      } catch {
        // Best-effort cancellation; processing jobs may not be removable.
      }
      cancelled++;
    }
  }
  return cancelled;
}

export function _typeBrand(): Step | undefined {
  return undefined;
}
