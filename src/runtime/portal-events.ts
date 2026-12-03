import type { Pool, PoolClient } from 'pg';

export const PORTAL_NOTIFY_CHANNEL = 'paperoffice_portal';

type Listener = (applicationId: string) => void;

export class PortalEventBus {
  private readonly listeners = new Set<Listener>();
  private listenClient: PoolClient | null = null;
  private stopped = false;

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(applicationId: string): void {
    for (const listener of this.listeners) {
      try {
        listener(applicationId);
      } catch {
        // Isolate subscriber errors.
      }
    }
  }

  async start(pool: Pool): Promise<void> {
    if (this.listenClient !== null || this.stopped) return;
    const client = await pool.connect();
    this.listenClient = client;
    client.on('notification', (msg) => {
      if (msg.channel === PORTAL_NOTIFY_CHANNEL && msg.payload) {
        this.emit(msg.payload);
      }
    });
    client.on('error', () => {
      // Connection errors are handled cleanly on shutdown/reconnect.
    });
    await client.query(`LISTEN ${PORTAL_NOTIFY_CHANNEL}`);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    const client = this.listenClient;
    this.listenClient = null;
    if (client) {
      try {
        await client.query(`UNLISTEN ${PORTAL_NOTIFY_CHANNEL}`);
      } catch {
        // Ignore unlisten errors on shutdown.
      }
      client.release();
    }
  }
}

export async function notifyPortalUpdate(
  db: Pool | PoolClient,
  applicationId: string,
): Promise<void> {
  try {
    await db.query(`SELECT pg_notify($1, $2)`, [PORTAL_NOTIFY_CHANNEL, applicationId]);
  } catch {
    // Non-fatal: SSE clients also have periodic reconnect/visibility refresh.
  }
}
