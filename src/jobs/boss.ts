import { PgBoss } from 'pg-boss';
import type { Config } from '../config.js';

export const DOMAIN_QUEUE = 'domain-job';

export async function startBoss(config: Config, poolMax = 3): Promise<PgBoss> {
  const boss = new PgBoss({
    connectionString: config.DATABASE_URL,
    schema: config.PG_BOSS_SCHEMA,
    max: poolMax,
  });
  await boss.start();
  await boss.createQueue(DOMAIN_QUEUE).catch(() => { /* queue already exists */ });
  return boss;
}

export async function stopBoss(boss: PgBoss): Promise<void> {
  await boss.stop();
}
