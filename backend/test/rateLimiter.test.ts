import assert from 'node:assert';
import { test } from 'node:test';
import { checkAndIncrementWithMailbox, Mailbox } from '../src/mailboxes/rateLimiter';

type RedisCommand = { type: string; key: string; value?: string; ttl?: number };

class FakeRedis {
  private store = new Map<string, string>();
  private expiry = new Map<string, number>();

  async get(key: string): Promise<string | null> {
    this.cleanup(key);
    return this.store.has(key) ? this.store.get(key)! : null;
  }

  async ttl(key: string): Promise<number> {
    this.cleanup(key);
    if (!this.store.has(key)) return -2;
    if (!this.expiry.has(key)) return -1;
    const ttl = Math.max(0, Math.ceil((this.expiry.get(key)! - Date.now()) / 1000));
    return ttl;
  }

  async expire(key: string, seconds: number): Promise<number> {
    this.cleanup(key);
    if (!this.store.has(key)) return 0;
    this.expiry.set(key, Date.now() + seconds * 1000);
    return 1;
  }

  async incr(key: string): Promise<number> {
    this.cleanup(key);
    const current = Number(this.store.get(key) ?? '0');
    const next = current + 1;
    this.store.set(key, String(next));
    return next;
  }

  async decr(key: string): Promise<number> {
    this.cleanup(key);
    const current = Number(this.store.get(key) ?? '0');
    const next = current - 1;
    this.store.set(key, String(next));
    return next;
  }

  async set(key: string, value: string, mode: string, duration: number): Promise<string | null> {
    if (mode !== 'EX') {
      throw new Error('unsupported mode');
    }
    this.store.set(key, value);
    this.expiry.set(key, Date.now() + duration * 1000);
    return 'OK';
  }

  private cleanup(key: string): void {
    const expiresAt = this.expiry.get(key);
    if (expiresAt !== undefined && Date.now() >= expiresAt) {
      this.expiry.delete(key);
      this.store.delete(key);
    }
  }
}

test('rate limiter enforces daily and hourly limits without overrunning', async () => {
  const redis = new FakeRedis();
  const mailbox: Mailbox = {
    id: 1,
    user_id: 1,
    email: 'alice@test.com',
    daily_limit: 3,
    hourly_limit: 2,
  };

  let result = await checkAndIncrementWithMailbox(redis, mailbox);
  assert.deepStrictEqual(result, { allowed: true });

  result = await checkAndIncrementWithMailbox(redis, mailbox);
  assert.deepStrictEqual(result, { allowed: true });

  result = await checkAndIncrementWithMailbox(redis, mailbox);
  assert.deepStrictEqual(result, { allowed: false, reason: 'hourly' });

  // The second attempt should have rolled back the daily counter as well.
  const dailyKey = `rl:daily:${mailbox.id}:${new Date().getUTCFullYear()}-${String(
    new Date().getUTCMonth() + 1,
  ).padStart(2, '0')}-${String(new Date().getUTCDate()).padStart(2, '0')}`;
  const hourlyKey = `rl:hourly:${mailbox.id}:${new Date().getUTCFullYear()}-${String(
    new Date().getUTCMonth() + 1,
  ).padStart(2, '0')}-${String(new Date().getUTCDate()).padStart(2, '0')}T${String(
    new Date().getUTCHours(),
  ).padStart(2, '0')}`;

  const dailyValue = await redis.get(dailyKey);
  const hourlyValue = await redis.get(hourlyKey);
  assert.strictEqual(dailyValue, '2');
  assert.strictEqual(hourlyValue, '2');
});

test('rate limiter charges daily budget across hours and rejects when daily limit exceeded', async () => {
  const redis = new FakeRedis();
  const mailbox: Mailbox = {
    id: 2,
    user_id: 1,
    email: 'bob@test.com',
    daily_limit: 2,
    hourly_limit: 10,
  };

  assert.deepStrictEqual(await checkAndIncrementWithMailbox(redis, mailbox), { allowed: true });
  assert.deepStrictEqual(await checkAndIncrementWithMailbox(redis, mailbox), { allowed: true });

  const result = await checkAndIncrementWithMailbox(redis, mailbox);
  assert.deepStrictEqual(result, { allowed: false, reason: 'daily' });
});
