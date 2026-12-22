// Run inside ups_presession. Return operational metadata only, never song or athlete details.
import { Client } from 'pg';
import { readQueueAlerts } from '../playlist/queue-alerts.mjs';

const env = process.env;
if (env.RAILWAY_PROJECT_NAME !== 'ups-session' || env.RAILWAY_SERVICE_NAME !== 'ups_presession'
    || env.RAILWAY_ENVIRONMENT_NAME !== 'production'
    || !new URL(env.DATABASE_URL).hostname.endsWith('.railway.internal')) {
  throw new Error('Use Railway SSH from the music service in production');
}
const db = new Client({ connectionString: env.DATABASE_URL, ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 5000, statement_timeout: 5000 });
await db.connect();
try {
  await db.query('BEGIN READ ONLY');
  console.log(JSON.stringify({ music_alerts: await readQueueAlerts(db) }));
} finally {
  await db.query('ROLLBACK');
  await db.end();
}
