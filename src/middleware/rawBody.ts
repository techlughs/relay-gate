import type { Request, Response } from 'express';

export interface RawBodyRequest extends Request {
    rawBody?: Buffer;
}

export function captureRawBody(req: RawBodyRequest, _res: Response, buf: Buffer): void {
    if (buf.length > 0) {
        req.rawBody = buf;
    }
}