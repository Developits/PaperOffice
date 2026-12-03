export interface StoredObject {
  readonly byteSize: number;
  readonly sha256: string;
}

export interface StagingStorage {
  put(key: string, plaintext: Buffer, keyBytes: Buffer): Promise<StoredObject>;
  putStream?(
    key: string,
    stream: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>,
    keyBytes: Buffer,
    maxBytes: number,
  ): Promise<StoredObject>;
  read(key: string, keyBytes: Buffer): Promise<Buffer>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  listKeys(): Promise<string[]>;
  listWithAge(): Promise<readonly { readonly key: string; readonly modifiedAtMs: number }[]>;
}
