import type { MediaProvider } from '../adapters/media.js';
import type { OcrProvider } from '../adapters/document-ai.js';
import type { ExtractionProvider } from '../adapters/vertex-ai.js';
import type { DrivePort, SheetsPort } from '../adapters/google-port.js';

export function messagingOnlyDisabled(): Error & { code: string; retryable: false } {
  return Object.assign(new Error('LIVE_MESSAGING_ONLY_DISABLED'), {
    code: 'LIVE_MESSAGING_ONLY_DISABLED', retryable: false as const,
  });
}

async function deny(): Promise<never> { throw messagingOnlyDisabled(); }

// Deliberately unavailable ports, not mock adapters: no data, IO or successful operations.
export const disabledMedia: MediaProvider = { resolve: deny, download: deny };
export const disabledOcr: OcrProvider = { schemaVersion: 'disabled', process: deny };
export const disabledAi: ExtractionProvider = { modelId: 'disabled', extract: deny };
export const disabledDrive: DrivePort = {
  generateId: deny, resolveFolder: deny, upload: deny, get: deny, archive: deny,
};
export const disabledSheets: SheetsPort = {
  headers: Object.freeze([]), readRow: deny, updateCells: deny, readBack: deny, findRowByUuid: deny,
};
