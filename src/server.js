import http from 'node:http';
import { Server } from 'socket.io';
import { env, validateEnv } from './config/env.js';
import { createApp } from './app.js';
import { initializeSocket } from './socket/index.js';
import { pool } from './db/pool.js';

validateEnv();

const app = createApp();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: env.clientUrl,
    methods: ['GET', 'POST'],
    credentials: true,
  },
});

initializeSocket(io);

async function start() {
  try {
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
