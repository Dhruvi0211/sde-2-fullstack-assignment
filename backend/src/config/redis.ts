import IORedis from 'ioredis';
import { env } from './env';

export const redis = new IORedis({
  host: env.redis.host,
  port: env.redis.port,
  maxRetriesPerRequest: null,
  lazyConnect: true,
  enableOfflineQueue: false,
});

redis.on('error', (err) => {
  console.warn('[redis] connection error:', err.message);
});

export const bullConnection = {
  host: env.redis.host,
  port: env.redis.port,
};
