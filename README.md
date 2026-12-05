# RelayGate

Idempotent webhook ingestion, verification, and retry relay service built with TypeScript, Express, and PostgreSQL.

## Key Design Decisions

1. **HMAC-SHA256 & Replay Protection**: Validates raw request buffers against X-Relay-Signature using crypto.timingSafeEqual and rejects timestamps older than 5 minutes.
2. **Database-Enforced Idempotency**: Composite unique index on (source, idempotency_key) with ON CONFLICT DO NOTHING prevents race-condition duplicates.
3. **Concurrent Worker Locking**: Claims pending deliveries via FOR UPDATE SKIP LOCKED so multiple worker processes never double-send the same event.
4. **Exponential Backoff & Dead-Letter Replay**: Retries failed downstream HTTP calls with jittered exponential backoff before moving exhausted events to dead_letter status with a manual replay endpoint.

## Quick Start

```powershell
docker compose up -d
npm install
npm run migrate
npm run dev
```

## API Endpoints

- POST /api/webhooks/ingest/:source - Verify signature, deduplicate via X-Idempotency-Key, and enqueue event.
- GET /api/webhooks/:id - Inspect event status and delivery attempt history.
- POST /api/webhooks/:id/replay - Reset a dead_letter event back to pending.
- GET /health - Database connectivity check.
