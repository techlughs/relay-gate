import crypto from 'node:crypto';
import type { NextFunction, Response } from 'express';
import { env } from '../config/env.js';
import type { RawBodyRequest } from './rawBody.js';

const TOLERANCE_SECONDS = 300;

export function verifySignature(req: RawBodyRequest, res: Response, next: NextFunction): void {
    const signatureHeader = req.header('x-relay-signature');
    const timestampHeader = req.header('x-relay-timestamp');

    if (!signatureHeader || !timestampHeader || !req.rawBody) {
        res.status(401).json({ error: 'Missing signature headers or payload' });
        return;
    }

    const timestamp = Number(timestampHeader);
    const nowSeconds = Math.floor(Date.now() / 1000);

    if (!Number.isFinite(timestamp) || Math.abs(nowSeconds - timestamp) > TOLERANCE_SECONDS) {
        res.status(401).json({ error: 'Timestamp outside allowed tolerance window' });
        return;
    }

    const signedPayload = `${timestamp}.${req.rawBody.toString('utf8')}`
    const expectedHex = crypto
    .createHmac('sha256', env.SIGNING_SECRET)
    .update(signedPayload)
    .digest('hex');

    const expectedBuffer = Buffer.from(`sha256=${expectedHex}`, 'utf8');
    const actualBuffer = Buffer.from(signatureHeader, 'utf8');

    if (
        expectedBuffer.length !== actualBuffer.length ||
        !crypto.timingSafeEqual(expectedBuffer, actualBuffer)
    ) {
        res.status(401).json({ error: 'Invalid HMAC signature' });
        return;
    }

    next();
}