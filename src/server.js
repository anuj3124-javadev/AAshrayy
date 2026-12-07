import http from 'node:http';
import { Server } from 'socket.io';
import { env, validateEnv } from './config/env.js';
import { createApp, corsOptions } from './app.js';
import { initializeSocket } from './socket/index.js';
import { pool } from './db/pool.js';
import { runMigrations } from './db/migrate.js';
import { seedDatabase } from './db/seed.js';

validateEnv();

const app = createApp();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    ...corsOptions,
    methods: ['GET', 'POST'],
  },
});

initializeSocket(io);

async function start() {
  try {
    await runMigrations();
    const [cityRows] = await pool.query('SELECT COUNT(*) AS cnt FROM supported_cities');
    const [catRows] = await pool.query('SELECT COUNT(*) AS cnt FROM categories');
    if (Number(cityRows[0]?.cnt || 0) === 0 || Number(catRows[0]?.cnt || 0) === 0) {
      await seedDatabase();
    }
    await pool.query('SELECT 1');
    server.listen(env.port, () => {
      console.log(`[server] Aashray API v1 listening on http://localhost:${env.port}`);
    });
  } catch (err) {
    console.error('[server] Startup failed:', err.message);
    process.exit(1);
  }
}

start();
