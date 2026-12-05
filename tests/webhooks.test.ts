import crypto from 'node:crypto';
import http from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { env } from '../src/config/env';
import { pool } from '../src/db/pool';
import { RelayWorker } from '../src/services/relayWorker';

function sign(body: string, timestamp: number): string {
    const mac = crypto
        .createHmac('sha256', env.SIGNING_SECRET)
        .update(`${timestamp}.${body}`)
        .digest('hex');
    return `sha256=${mac}`;
}

describe('Webhook Ingestion API', () => {
    beforeAll(async () => {
        await pool.query('TRUNCATE webhook_events CASCADE');
    });

    afterAll(async () => {
        await pool.end();
    });

    it('rejects requests with invalid HMAC signatures', async () => {
        const payload = JSON.stringify({
            targetUrl: 'https://example.com/hook',
            payload: { event: 'payment.succeeded' },
        });
        const timestamp = Math.floor(Date.now() / 1000);

        const res = await request(app)
            .post('/api/webhooks/ingest/stripe')
            .set('Content-Type', 'application/json')
            .set('X-Idempotency-Key', 'evt_invalid_sig')
            .set('X-Relay-Timestamp', String(timestamp))
            .set('X-Relay-Signature', 'sha256=deadbeef')
            .send(payload);

        expect(res.status).toBe(401);
    });

    it('ingests a valid event once and deduplicates retries', async () => {
        const payload = JSON.stringify({
            targetUrl: 'https://example.com/hook',
            payload: { event: 'invoice.paid', amount: 4500 },
        });
        const timestamp = Math.floor(Date.now() / 1000);
        const signature = sign(payload, timestamp);

        const first = await request(app)
            .post('/api/webhooks/ingest/stripe')
            .set('Content-Type', 'application/json')
            .set('X-Idempotency-Key', 'evt_9001')
            .set('X-Relay-Timestamp', String(timestamp))
            .set('X-Relay-Signature', signature)
            .send(payload);

        expect(first.status).toBe(202);
        expect(first.body.duplicate).toBe(false);

        const second = await request(app)
            .post('/api/webhooks/ingest/stripe')
            .set('Content-Type', 'application/json')
            .set('X-Idempotency-Key', 'evt_9001')
            .set('X-Relay-Timestamp', String(timestamp))
            .set('X-Relay-Signature', signature)
            .send(payload);

        expect(second.status).toBe(200);
        expect(second.body.duplicate).toBe(true);
        expect(second.body.id).toBe(first.body.id);
    });

    
    it('moves exhausted deliveries to dead_letter and allows manual replay', async () => {
        const failingServer = http.createServer((_req, res) => {
            res.writeHead(500, { 'Content-Type': 'text/plain' });
            res.end('downstream unavailable');
        });

        await new Promise<void>((resolve) => failingServer.listen(0, '127.0.0.1', resolve));
        const address = failingServer.address();
        if (!address || typeof address === 'string') {
            throw new Error('Failed to bind local test server');
        }

        const targetUrl = `http://127.0.0.1:${address.port}/webhook`;
        const payload = JSON.stringify({
            targetUrl,
            payload: { event: 'order.failed' },
        });
        const timestamp = Math.floor(Date.now() / 1000);
        const signature = sign(payload, timestamp);

        const ingestRes = await request(app)
            .post('/api/webhooks/ingest/orders')
            .set('Content-Type', 'application/json')
            .set('X-Idempotency-Key', 'evt_dead_letter_01')
            .set('X-Relay-Timestamp', String(timestamp))
            .set('X-Relay-Signature', signature)
            .send(payload);

        expect(ingestRes.status).toBe(202);
        const eventId = ingestRes.body.id as string;

        const worker = new RelayWorker();

        try {
            for (let attempt = 1; attempt <= env.MAX_ATTEMPTS; attempt++) {
                await pool.query(
                    `UPDATE webhook_events SET next_attempt_at = NOW() - INTERVAL '1 second' WHERE id = $1`,
                    [eventId]
                );
                await worker.tick();
            }

            const deadLetterRes = await request(app).get(`/api/webhooks/${eventId}`);
            expect(deadLetterRes.status).toBe(200);
            expect(deadLetterRes.body.status).toBe('dead_letter');
            expect(deadLetterRes.body.attempts).toBe(env.MAX_ATTEMPTS);
            expect(deadLetterRes.body.delivery_attempts).toHaveLength(env.MAX_ATTEMPTS);

            const replayRes = await request(app).post(`/api/webhooks/${eventId}/replay`);
            expect(replayRes.status).toBe(200);
            expect(replayRes.body.status).toBe('pending');

            const afterReplayRes = await request(app).get(`/api/webhooks/${eventId}`);
            expect(afterReplayRes.body.status).toBe('pending');
            expect(afterReplayRes.body.attempts).toBe(0);
        } finally {
            failingServer.close();
        }
    });
});