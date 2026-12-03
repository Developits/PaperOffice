import { useEffect } from 'react';

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, '') ?? '';

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: 'include',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error ?? `HTTP_${res.status}`);
  }
  return data as T;
}

export function uploadFileStream(
  token: string,
  input: {
    readonly category: string;
    readonly partCode: string;
    readonly file: File;
    readonly replacesDocumentId?: string;
    readonly onProgress?: (pct: number) => void;
  },
): Promise<{ documentId: string; state: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE}/api/portal/${encodeURIComponent(token)}/upload`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', input.file.type || 'application/octet-stream');
    xhr.setRequestHeader('X-Category', input.category);
    xhr.setRequestHeader('X-Part-Code', input.partCode);
    xhr.setRequestHeader('X-Filename', encodeURIComponent(input.file.name));
    if (input.replacesDocumentId) {
      xhr.setRequestHeader('X-Replaces-Document-Id', input.replacesDocumentId);
    }
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && input.onProgress) {
        input.onProgress(Math.min(100, Math.round((ev.loaded / ev.total) * 100)));
      }
    };
    xhr.onload = () => {
      try {
        const parsed = JSON.parse(xhr.responseText || '{}') as { documentId?: string; state?: string; error?: string };
        if (xhr.status >= 200 && xhr.status < 300 && parsed.documentId) {
          resolve({ documentId: parsed.documentId, state: parsed.state ?? 'RECEIVED' });
        } else {
          reject(new Error(parsed.error ?? `UPLOAD_FAILED_${xhr.status}`));
        }
      } catch {
        reject(new Error(`UPLOAD_FAILED_${xhr.status}`));
      }
    };
    xhr.onerror = () => reject(new Error('NETWORK_ERROR'));
    xhr.send(input.file);
  });
}

export function usePortalEvents(token: string | undefined, onUpdate: () => void): void {
  useEffect(() => {
    if (!token) return;
    const url = `${API_BASE}/api/portal/${encodeURIComponent(token)}/events`;
    const es = new EventSource(url, { withCredentials: true });
    es.addEventListener('update', () => onUpdate());
    const onVisible = () => {
      if (document.visibilityState === 'visible') onUpdate();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      es.close();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [token, onUpdate]);
}
