import { Pool } from 'pg';
import type { PoolClient, QueryResultRow } from 'pg';

export function createPool(connectionString: string, max = 5): Pool {
  return new Pool({ connectionString, max, application_name: 'paperoffice' });
}

export async function withTransaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export type Queryable = Pick<Pool, 'query'> | PoolClient;

export async function queryOne<R extends QueryResultRow>(
  client: Queryable,
  text: string,
  params: readonly unknown[],
): Promise<R | null> {
  const result = await client.query<R>(text, params as unknown[]);
  return result.rows[0] ?? null;
}
