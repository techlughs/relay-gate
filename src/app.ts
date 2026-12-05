import express, { type NextFunction, type Request, type Response } from 'express';
import { pool } from './db/pool.js';
import { captureRawBody } from './middleware/rawBody.js';
import { webhooksRouter } from './routes/webhooks.js';

export const app = express();

app.use(
    express.json({
        limit: '1mb',
        verify: captureRawBody,
    })
);

app.get('/health', async (_req: Request, res: Response) => {
    try {
        await pool.query('SELECT 1');
        res.json({ status: 'ok'});
    } catch {
        res.status(503).json({ status: 'degraded'});
    }
});

app.use('/api/webhooks', webhooksRouter);

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
});