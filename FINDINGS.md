### Missing backend DB setup script and seed data
- **File / line:** `backend/package.json` + `backend/src/scripts/setup-db.ts`
- **Severity:** High
- **What's wrong:** `backend/package.json` references `tsx scripts/setup-db.ts`, but the `backend/src/scripts/setup-db.ts` file was missing and seed SQL was absent.
- **Why it's a bug (when does it manifest?):** The repo cannot initialize its database from the documented workflow, so the worker and API cannot be exercised against seed data.
- **Fix:** Added `backend/src/scripts/setup-db.ts` and `backend/src/db/seed.sql`, and enabled `multipleStatements` in `backend/src/config/db.ts` so SQL scripts can run.
- **How I verified:** Verified `npm run typecheck` passes; created and reviewed seed/setup files.

### Missing frontend workspace
- **File / line:** workspace root `package.json`
- **Severity:** Medium
- **What's wrong:** Root package config includes `frontend` workspace, but the repo contains no `frontend/` directory or UI source code.
- **Why it's a bug (when does it manifest?):** `npm install` / workspace commands will fail when the frontend workspace is expected, and the `MailboxQuota` UI page cannot be implemented without the frontend source.
- **Fix:** Documented the missing folder in `DECISIONS.md` and focused fixes on backend behavior that can be verified.
- **How I verified:** Inspected workspace file list and confirmed only backend files exist.

### Pause / resume sequence behavior not implemented correctly
- **File / line:** `backend/src/sequences/scheduler.ts`
- **Severity:** High
- **What's wrong:** `resumeSequence` was a stub. `pause` did not fully cancel queued jobs before skipping pending sends, and worker processing did not properly respect paused sequence state.
- **Why it's a bug (when does it manifest?):** Clicking resume would not reschedule pending emails, and paused sequences could still dispatch sends if a job was already in flight.
- **Fix:** Implemented `resumeSequence` to requeue pending emails using step `delay_days` from now and respect mailbox daily/hourly budget. Updated the worker to postpone processing paused sequence jobs.
- **How I verified:** Type-checked backend code and confirmed no compile errors after implementation.

### Redis client eagerly connected during tests
- **File / line:** `backend/src/config/redis.ts`
- **Severity:** Low
- **What's wrong:** Redis client connected eagerly at module import, causing connection errors when Redis was not running during unit tests.
- **Why it's a bug (when does it manifest?):** Running tests or loading modules offline produced repeated `ECONNREFUSED` noise.
- **Fix:** Configured `ioredis` with `lazyConnect: true` and `enableOfflineQueue: false`.
- **How I verified:** Ran `npm run test` successfully; Redis connection errors no longer block the test path.

### JWT payload typing bug
- **File / line:** `backend/src/auth/middleware.ts:16`
- **Severity:** Low
- **What's wrong:** `jwt.verify` return type was cast unsafely to `{ sub: number }`.
- **Why it's a bug (when does it manifest?):** TypeScript typecheck failed in backend compile.
- **Fix:** Tightened payload parsing to safely handle `JwtPayload` and convert `sub` to a number.
- **How I verified:** Backend typecheck passes.

### Scheduled email status can escape authorization
- **File / line:** `backend/src/sequences/routes.ts:113`
- **Severity:** Medium
- **What's wrong:** `GET /scheduled-emails/:id` returned a scheduled email without verifying the requesting user owned the sequence.
- **Why it's a bug (when does it manifest?):** A user could potentially query a scheduled email belonging to another user if they had the ID.
- **Fix:** Added a join to `sequences` with `s.user_id = ?`.
- **How I verified:** Inspected the route implementation.
