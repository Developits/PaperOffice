import type { Pool, PoolClient } from 'pg';

export interface ExecutionOwnership {
  assert(client?: PoolClient): Promise<void>;
  provider<T>(work: () => Promise<T>): Promise<T>;
}
export function ownershipLost(): Error {
  return Object.assign(new Error('EXECUTION_OWNERSHIP_LOST'), { code: 'EXECUTION_OWNERSHIP_LOST', retryable: false });
}

export function executionOwnership(pool: Pool, id: string, token: string, lost: () => boolean): ExecutionOwnership {
  const assert = async (client?: PoolClient): Promise<void> => {
    if (lost()) throw ownershipLost();
    const row = await (client ?? pool).query(
      `SELECT id FROM jobs WHERE id=$1 AND lease_token=$2 AND state='RUNNING'
       AND lease_until>clock_timestamp()${client ? ' FOR UPDATE' : ''}`, [id, token]);
    if (row.rowCount !== 1 || lost()) throw ownershipLost();
  };
  return {
    assert,
    async provider<T>(work: () => Promise<T>): Promise<T> {
      await assert();
      const started = await pool.query(`UPDATE jobs SET provider_pending=true WHERE id=$1 AND lease_token=$2
        AND state='RUNNING' AND lease_until>clock_timestamp() AND NOT provider_pending`, [id, token]);
      if (started.rowCount !== 1) throw ownershipLost();
      // Leave the marker on any failure, including a lost response/ownership. It
      // is not a financial reservation and never clears held spending ledgers.
      const result = await work();
      await assert();
      const ended = await pool.query(`UPDATE jobs SET provider_pending=false WHERE id=$1 AND lease_token=$2
        AND state='RUNNING' AND lease_until>clock_timestamp()`, [id, token]);
      if (ended.rowCount !== 1) throw ownershipLost();
      return result;
    },
  };
}
