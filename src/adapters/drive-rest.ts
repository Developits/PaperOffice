import { requestJson, requestRaw, ProviderHttpError, type RetryOptions } from './http.js';
import type { TokenProvider } from './google-auth.js';
import type { DriveFileRef, DrivePort } from './google-port.js';
import { sanitizeDriveSegment } from '../domain/sheet-mapping.js';

export interface DriveConfig {
  readonly baseUrl: string;
  readonly uploadBaseUrl?: string;
  readonly tokens: TokenProvider;
  readonly timeoutMs?: number;
}

interface GenerateIdsResponse { ids?: string[] }
interface ListResponse { files?: Array<{ id: string; name?: string }> }
interface CreateResponse { id?: string; name?: string; parents?: string[]; size?: string | number; trashed?: boolean }

function isAmbiguous(error: unknown): boolean {
  return error instanceof ProviderHttpError
    && ['NETWORK', 'TIMEOUT', 'SERVER'].includes(error.code);
}

// Drive v3 via REST. Pre-generates Drive IDs via GET /files/generateIds, uses
// resumable uploads for binary files, reconciles ambiguous responses via readback,
// and archives replacements into a dedicated _Archive subfolder.
export class DriveRestAdapter implements DrivePort {
  constructor(private readonly config: DriveConfig, private readonly options: RetryOptions = {}) {}

  private get uploadOrigin(): string {
    if (this.config.uploadBaseUrl !== undefined) return this.config.uploadBaseUrl;
    return this.config.baseUrl.replace(/\/drive\/v3\/?$/, '');
  }

  private async headers(): Promise<Record<string, string>> {
    return { authorization: `Bearer ${await this.config.tokens.getToken()}` };
  }

  async generateId(): Promise<string> {
    const response = await requestJson<GenerateIdsResponse>({
      url: `${this.config.baseUrl}/files/generateIds?count=1`,
      method: 'GET',
      headers: await this.headers(),
      timeoutMs: this.config.timeoutMs,
    }, this.options);
    const id = response.body.ids?.[0];
    if (id === undefined) throw new Error('DRIVE_ID_MISSING');
    return id;
  }

  private async findByCaseKey(key: string, parentId: string): Promise<string | null> {
    const escaped = key.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const parent = parentId.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const query = encodeURIComponent(
      `appProperties has {key='case_key' and value='${escaped}'} and '${parent}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`,
    );
    const listed = await requestJson<ListResponse>({
      url: `${this.config.baseUrl}/files?q=${query}&fields=files(id,name)&supportsAllDrives=true&includeItemsFromAllDrives=true`,
      method: 'GET',
      headers: await this.headers(),
      timeoutMs: this.config.timeoutMs,
    }, this.options);
    return listed.body.files?.[0]?.id ?? null;
  }

  private async hasNameCollision(name: string, parentId: string): Promise<boolean> {
    const escapedName = name.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const escapedParent = parentId.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const query = encodeURIComponent(
      `name='${escapedName}' and '${escapedParent}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`,
    );
    const listed = await requestJson<ListResponse>({
      url: `${this.config.baseUrl}/files?q=${query}&fields=files(id)&supportsAllDrives=true&includeItemsFromAllDrives=true`,
      method: 'GET',
      headers: await this.headers(),
      timeoutMs: this.config.timeoutMs,
    }, this.options);
    return (listed.body.files?.length ?? 0) > 0;
  }

  async resolveFolder(key: string, parentId: string, displayName?: string): Promise<string> {
    // Existing 3-part receipt keys remain supported without moving folders.
    let targetParentId = parentId;
    const segments = key.split('/');
    if (displayName !== undefined && (segments.length === 3 || segments.length === 4)) {
      const countryKey = `${segments[0]}/${segments[1]}`;
      const existingCountry = await this.findByCaseKey(countryKey, parentId);
      if (existingCountry !== null) {
        targetParentId = existingCountry;
      } else {
        targetParentId = await this.createFolderWithReadback(countryKey, parentId, sanitizeDriveSegment(segments[1]!));
      }
    }

    if (displayName !== undefined && segments.length === 4) {
      const degree = segments[2];
      if (degree !== 'BACHELOR' && degree !== 'MASTER') throw new Error('INVALID_DEGREE_FOLDER');
      const degreeKey = segments.slice(0,3).join('/');
      targetParentId = await this.findByCaseKey(degreeKey,targetParentId)
        ?? await this.createFolderWithReadback(degreeKey,targetParentId,degree === 'MASTER' ? 'Master' : 'Bachelor');
    }
    const existing = await this.findByCaseKey(key, targetParentId);
    if (existing !== null) return existing;

    let folderName = sanitizeDriveSegment(displayName ?? key);
    if (displayName !== undefined) {
      const collides = await this.hasNameCollision(folderName, targetParentId);
      if (collides) {
        const shortTag = segments.at(-1)?.slice(-8) ?? 'dup';
        folderName = `${folderName} (${shortTag})`;
      }
    }

    return this.createFolderWithReadback(key, targetParentId, folderName);
  }

  private async createFolderWithReadback(key: string, parentId: string, folderName: string): Promise<string> {
    const id = await this.generateId();
    try {
      await requestJson<CreateResponse>({
        url: `${this.config.baseUrl}/files?fields=id&supportsAllDrives=true`,
        method: 'POST',
        headers: { 'content-type': 'application/json', ...await this.headers() },
        body: JSON.stringify({
          id,
          name: folderName,
          mimeType: 'application/vnd.google-apps.folder',
          parents: [parentId],
          appProperties: { case_key: key },
        }),
        timeoutMs: this.config.timeoutMs,
      }, this.options);
    } catch (error) {
      if (!isAmbiguous(error)) throw error;
    }

    const readback = await requestJson<CreateResponse>({
      url: `${this.config.baseUrl}/files/${encodeURIComponent(id)}?fields=id&supportsAllDrives=true`,
      method: 'GET',
      headers: await this.headers(),
      timeoutMs: this.config.timeoutMs,
    }, this.options);
    if (readback.body.id !== id) throw new Error('DRIVE_FOLDER_READBACK_FAILED');
    return id;
  }

  async upload(
    id: string,
    name: string,
    parentId: string,
    size: number,
    bytes?: Buffer,
    mimeType = 'application/pdf',
  ): Promise<DriveFileRef> {
    if (bytes !== undefined && bytes.length !== size) throw new Error('DRIVE_SIZE_MISMATCH');
    const payload = bytes ?? Buffer.alloc(0);

    // Check if already uploaded under this pre-generated ID (safe retry).
    const already = await this.get(id);
    if (already !== null && already.size === size) return already;

    const initUrl = `${this.uploadOrigin}/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,parents,size`;
    const init = await requestRaw({
      url: initUrl,
      method: 'POST',
      headers: {
        'content-type': 'application/json; charset=UTF-8',
        'x-upload-content-type': mimeType,
        'x-upload-content-length': String(payload.length),
        ...await this.headers(),
      },
      body: JSON.stringify({
        id,
        name,
        parents: [parentId],
        appProperties: { paperoffice_id: id },
      }),
      timeoutMs: this.config.timeoutMs,
    }, this.options);

    const sessionUri = init.headers.get('location');
    if (sessionUri === null || sessionUri.length === 0) {
      throw new Error('DRIVE_RESUMABLE_SESSION_MISSING');
    }

    let returnedId = id;
    try {
      const uploaded = await requestJson<CreateResponse>({
        url: sessionUri,
        method: 'PUT',
        headers: {
          'content-type': mimeType,
          'content-length': String(payload.length),
          ...await this.headers(),
        },
        body: payload,
        timeoutMs: this.config.timeoutMs ?? 60_000,
      }, this.options);
      returnedId = uploaded.body.id ?? id;
    } catch (error) {
      if (!isAmbiguous(error)) throw error;
      const verified = await this.get(id);
      if (verified !== null && verified.size === size) return verified;
      throw error;
    }
    return { id: returnedId, name, parentId, size };
  }

  async get(id: string): Promise<DriveFileRef | null> {
    try {
      const response = await requestJson<CreateResponse>({
        url: `${this.config.baseUrl}/files/${encodeURIComponent(id)}?fields=id,name,parents,size,trashed&supportsAllDrives=true`,
        method: 'GET',
        headers: await this.headers(),
        timeoutMs: this.config.timeoutMs,
      }, this.options);
      if (response.body.id === undefined || response.body.trashed === true) return null;
      return {
        id: response.body.id,
        name: response.body.name ?? '',
        parentId: response.body.parents?.[0] ?? '',
        size: Number(response.body.size ?? 0),
      };
    } catch (error) {
      if (error instanceof ProviderHttpError && error.status === 404) return null;
      throw error;
    }
  }

  async archive(id: string, archiveKey: string): Promise<DriveFileRef | null> {
    const file = await this.get(id);
    if (file === null) return null;
    const archiveFolderId = file.parentId.length > 0
      ? await this.resolveFolder(`archive:${file.parentId}`, file.parentId, '_Archive')
      : null;
    const safeTag = sanitizeDriveSegment(archiveKey);
    const archivedName = `${safeTag} - ${file.name}`;
    const query = archiveFolderId !== null
      ? `?addParents=${encodeURIComponent(archiveFolderId)}&removeParents=${encodeURIComponent(file.parentId)}&supportsAllDrives=true`
      : '?supportsAllDrives=true';
    await requestJson<CreateResponse>({
      url: `${this.config.baseUrl}/files/${encodeURIComponent(id)}${query}`,
      method: 'PATCH',
      headers: { 'content-type': 'application/json', ...await this.headers() },
      body: JSON.stringify({ name: archivedName }),
      timeoutMs: this.config.timeoutMs,
    }, this.options);
    return {
      ...file,
      name: archivedName,
      parentId: archiveFolderId ?? file.parentId,
    };
  }

  async trash(id: string): Promise<boolean> {
    try {
      const response = await requestJson<{ id?: string; trashed?: boolean }>({
        url: `${this.config.baseUrl}/files/${encodeURIComponent(id)}?supportsAllDrives=true&fields=id,trashed`,
        method: 'PATCH',
        headers: { 'content-type': 'application/json', ...await this.headers() },
        body: JSON.stringify({ trashed: true }),
        timeoutMs: this.config.timeoutMs,
      }, this.options);
      if (response.body.trashed !== true) throw new Error('DRIVE_TRASH_VERIFICATION_FAILED');
      return true;
    } catch (error) {
      if (error instanceof ProviderHttpError && error.status === 404) return false;
      throw error;
    }
  }
}
