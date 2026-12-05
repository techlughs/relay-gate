import { env } from '../config/env.js';
import { pool } from '../db/pool.js';

interface ClaimedEvent {
  id: string;
  source: string;
  idempotency_key: string;
  target_url: string;
  payload: Record<string, unknown>;
  headers: Record<string, string>;
  attempts: number;
}

function computeBackoffSeconds(attempt: number): number {
  const base = Math.pow(2, attempt) * 5;
  const jitter = Math.floor(Math.random() * 4);
  return base + jitter;
}

export class RelayWorker {
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, env.WORKER_POLL_MS);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(): Promise<void> {
    if (this.isRunning) return;
    this.isRunning = true;

    try {
      const batch = await this.claimBatch(10);
      await Promise.allSettled(batch.map((event) => this.deliver(event)));
    } finally {
      this.isRunning = false;
    }
  }

  private async claimBatch(limit: number): Promise<ClaimedEvent[]> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const query = `
        WITH locked AS (
          SELECT id
          FROM webhook_events
          WHERE status = 'pending' AND next_attempt_at <= NOW()
          ORDER BY next_attempt_at ASC
          LIMIT $1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE webhook_events w
        SET status = 'processing', updated_at = NOW()
        FROM locked
        WHERE w.id = locked.id
        RETURNING w.id, w.source, w.idempotency_key, w.target_url, w.payload, w.headers, w.attempts
      `;
      const res = await client.query<ClaimedEvent>(query, [limit]);
      await client.query('COMMIT');
      return res.rows;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  private async deliver(event: ClaimedEvent): Promise<void> {
    const attemptNumber = event.attempts + 1;
    const startedAt = Date.now();
    let responseStatus: number | null = null;
    let responseBody = '';
    let succeeded = false;

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);

      const response = await fetch(event.target_url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Relay-Event-Id': event.id,
          'X-Relay-Source': event.source,
          'X-Idempotency-Key': event.idempotency_key,
          ...event.headers,
        },
        body: JSON.stringify(event.payload),
        signal: controller.signal,
      });

      clearTimeout(timeout);
      responseStatus = response.status;
      responseBody = (await response.text()).slice(0, 1000);
      succeeded = response.ok;
    } catch (err) {
      responseBody = err instanceof Error ? err.message : 'Network failure';
    }

    const durationMs = Date.now() - startedAt;

    await pool.query(
      `INSERT INTO delivery_attempts (event_id, attempt_number, response_status, response_body, duration_ms)
       VALUES ($1, $2, $3, $4, $5)`,
      [event.id, attemptNumber, responseStatus, responseBody, durationMs]
    );

    if (succeeded) {
      await pool.query(
        `UPDATE webhook_events
         SET status = 'delivered', attempts = $2, last_error = NULL, updated_at = NOW()
         WHERE id = $1`,
        [event.id, attemptNumber]
      );
      return;
    }

    const exhausted = attemptNumber >= env.MAX_ATTEMPTS;
    const nextStatus = exhausted ? 'dead_letter' : 'pending';
    const backoffSeconds = computeBackoffSeconds(attemptNumber);

    await pool.query(
      `UPDATE webhook_events
       SET status = $2,
           attempts = $3,
           last_error = $4,
           next_attempt_at = NOW() + ($5 || ' seconds')::interval,
           updated_at = NOW()
       WHERE id = $1`,
      [event.id, nextStatus, attemptNumber, responseBody || `HTTP ${responseStatus}`, backoffSeconds]
    );
  }
}