import { app } from './app.js';
import { env } from './config/env.js'
import { pool } from './db/pool.js'
import { RelayWorker } from './services/relayWorker.js'

const worker = new RelayWorker();

const server = app.listen(env.PORT, () => {
    console.log(`RelayGate listening on port ${env.PORT}`);
    worker.start();
});

async function shutdown(signal: string) {
    console.log(`Received ${signal}, shutting down...`);
    worker.stop();
    server.close(async () => {
        await pool.end();
        process.exit(0);
    });
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));