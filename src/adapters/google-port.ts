export interface DriveFileRef {
  readonly id: string;
  readonly name: string;
  readonly parentId: string;
  readonly size: number;
}

export interface DrivePort {
  generateId(): Promise<string>;
  resolveFolder(key: string, parentId: string, displayName?: string): Promise<string>;
  upload(
    id: string,
    name: string,
    parentId: string,
    size: number,
    bytes?: Buffer,
    mimeType?: string,
  ): Promise<DriveFileRef>;
  get(id: string): Promise<DriveFileRef | null>;
  archive(id: string, archiveKey: string): Promise<DriveFileRef | null>;
  trash?(id: string): Promise<boolean>;
}

export interface SheetsPort {
  readonly schema?: 'legacy' | 'production-2027';
  readonly headers: readonly string[];
  readHeaders?(): Promise<string[]>;
  writeHeaderCell?(columnLetter: string, value: string): Promise<void>;
  clearRow?(rowNumber: number): Promise<void>;
  listPassports?(): Promise<Array<{ rowNumber: number; passport: string }>>;
  readRow(rowNumber: number): Promise<Map<string, string> | null>;
  updateCells(rowNumber: number, values: Readonly<Record<string, string>>): Promise<void>;
  readBack(rowNumber: number, key: string): Promise<string | null>;
  findRowByUuid?(studentUuid: string): Promise<number | null>;
  findRowByPassport?(normalizedPassport: string): Promise<number | null>;
  nextAvailableRow?(): Promise<number>;
}
