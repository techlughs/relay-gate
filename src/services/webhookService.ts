import { pool } from '../db/pool.js';

export interface IngestInput {
  source: string;
  idempotencyKey: string;
  targetUrl: string;
  payload: Record<string, unknown>;
  headers: Record<string, string>;
}

export interface IngestResult {
  id: string;
  status: string;
  duplicate: boolean;
}

export async function ingestEvent(input: IngestInput): Promise<IngestResult> {
  const insertQuery = `
    INSERT INTO webhook_events (source, idempotency_key, target_url, payload, headers)
    VALUES ($1, $2, $3, $4::jsonb, $5::jsonb)
    ON CONFLICT (source, idempotency_key) DO NOTHING
    RETURNING id, status
  `;

  const inserted = await pool.query<{ id: string; status: string }>(insertQuery, [
    input.source,
    input.idempotencyKey,
    input.targetUrl,
    JSON.stringify(input.payload),
    JSON.stringify(input.headers),
  ]);

  if (inserted.rows[0]) {
    return {
      id: inserted.rows[0].id,
      status: inserted.rows[0].status,
      duplicate: false,
    };
  }

  const existing = await pool.query<{ id: string; status: string }>(
    `SELECT id, status FROM webhook_events WHERE source = $1 AND idempotency_key = $2`,
    [input.source, input.idempotencyKey]
  );

  const row = existing.rows[0];
  if (!row) {
    throw new Error('Failed to resolve idempotent event record');
  }

  return {
    id: row.id,
    status: row.status,
    duplicate: true,
  };
}

export async function getEventWithAttempts(eventId: string) {
  const eventRes = await pool.query(`SELECT * FROM webhook_events WHERE id = $1`, [eventId]);
  if (!eventRes.rows[0]) {
    return null;
  }

  const attemptsRes = await pool.query(
    `SELECT id, attempt_number, response_status, response_body, duration_ms, created_at
     FROM delivery_attempts
     WHERE event_id = $1
     ORDER BY attempt_number ASC`,
    [eventId]
  );

  return {
    ...eventRes.rows[0],
    delivery_attempts: attemptsRes.rows,
  };
}

export async function replayDeadLetter(eventId: string): Promise<boolean> {
  const res = await pool.query(
    `UPDATE webhook_events
     SET status = 'pending',
         attempts = 0,
         next_attempt_at = NOW(),
         last_error = NULL,
         updated_at = NOW()
     WHERE id = $1 AND status = 'dead_letter'
     RETURNING id`,
    [eventId]
  );

  return (res.rowCount ?? 0) > 0;
}