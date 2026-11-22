export type ReconcileAction = 'EQUAL' | 'IMPORT_SHEET' | 'WRITE_DB' | 'CONFLICT';

export interface ReconcileInput {
  readonly header: string;
  readonly base: string | null;
  readonly sheet: string | null;
  readonly database: string | null;
  readonly isProtected: (header: string) => boolean;
}

// Three-way comparison against the last verified projection. Never last-writer-wins.
export function reconcileCell(input: ReconcileInput): ReconcileAction {
  const { base, sheet, database } = input;
  if (base === sheet && sheet === database) return 'EQUAL';
  if (input.isProtected(input.header) && sheet !== base) return 'CONFLICT';
  if (sheet === base && database !== base) return 'WRITE_DB';
  if (database === base && sheet !== base) return 'IMPORT_SHEET';
  return 'CONFLICT';
}

export interface ReconcileRowResult {
  readonly writes: Record<string, string>;
  readonly imports: Record<string, string>;
  readonly conflicts: readonly string[];
}

export function reconcileRow(
  base: Readonly<Record<string, string>>,
  sheet: Readonly<Record<string, string>>,
  database: Readonly<Record<string, string>>,
  isProtected: (header: string) => boolean,
): ReconcileRowResult {
  const writes: Record<string, string> = {};
  const imports: Record<string, string> = {};
  const conflicts: string[] = [];
  const keys = new Set([...Object.keys(base), ...Object.keys(sheet), ...Object.keys(database)]);
  for (const key of keys) {
    const action = reconcileCell({
      header: key,
      base: base[key] ?? null,
      sheet: sheet[key] ?? null,
      database: database[key] ?? null,
      isProtected,
    });
    if (action === 'WRITE_DB' && database[key] !== undefined) writes[key] = database[key];
    else if (action === 'IMPORT_SHEET' && sheet[key] !== undefined) imports[key] = sheet[key];
    else if (action === 'CONFLICT') conflicts.push(key);
  }
  return { writes, imports, conflicts };
}
