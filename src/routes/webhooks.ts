import { Router } from 'express';
import { z } from 'zod';
import { verifySignature } from '../middleware/verifySignature.js';
import {
    getEventWithAttempts,
    ingestEvent,
    replayDeadLetter,
} from '../services/webhookService.js';

export const webhooksRouter = Router();
const uuidSchema = z.string().uuid();

const ingestBodySchema = z.object({
    targetUrl: z.string().url(),
   payload: z.record(z.string(), z.unknown()),
  headers: z.record(z.string(), z.string()).optional().default({}),
});

webhooksRouter.post('/ingest/:source', verifySignature, async (req, res, next) => {
    try {
        const idempotencyKey = req.header('x-idempotency-key');
        if (!idempotencyKey || idempotencyKey.trim().length === 0) {
            res.status(400).json({ error: 'X-Idempotency-Key header is required' });
            return;
        }

        const parsed = ingestBodySchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ error: 'Invalid request body', details: parsed.error.flatten() });
            return;
        }

        const source = String(req.params.source);
        const result = await ingestEvent({
            source,
            idempotencyKey: idempotencyKey.trim(),
            targetUrl: parsed.data.targetUrl,
            payload: parsed.data.payload,
            headers: parsed.data.headers,
        });

        res.status(result.duplicate ? 200 : 202).json(result);
    } catch (err) {
        next(err);
    }
});

webhooksRouter.get('/:id', async (req, res, next) => {
    try {
        const idParsed = uuidSchema.safeParse(req.params.id);
        if (!idParsed.success) {
            res.status(404).json({ error: 'Event not found' });
            return;
        }

        const event = await getEventWithAttempts(idParsed.data);
    if (!event) {
      res.status(404).json({ error: 'Event not found' });
      return;
    }
        res.json(event);
    } catch (err) {
        next(err);
    }
});

webhooksRouter.post('/:id/replay', async (req, res, next) => {
    try{
        const idParsed = uuidSchema.safeParse(req.params.id);
        if(!idParsed.success) {
            res.status(400).json({ error: 'Invalid event ID format' });
            return;
        }

        const replayed =  await replayDeadLetter(String(req.params.id));
        if (!replayed) {
            res.status(409).json({ error: 'Event not found or not in dead_letter status' });
            return;
        }
        res.json({ id: idParsed.data, status: 'pending' });
    } catch (err) {
        next(err);
    }
});