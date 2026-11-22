import { z } from 'zod';
import { CATEGORIES } from '../domain/enums.js';

export const FIELD_STATUSES = ['found', 'not_found', 'conflict'] as const;

export const ExtractedFieldSchema = z.object({
  raw: z.string().nullable(),
  value: z.union([z.string(), z.number(), z.null()]),
  status: z.enum(FIELD_STATUSES),
  page: z.number().int().nullable(),
  evidence: z.string().nullable(),
  reason: z.string().nullable().optional(),
});

export const ExtractionEnvelopeSchema = z.object({
  schema_version: z.string().min(1),
  document_type: z.string().min(1),
  fields: z.record(z.string(), ExtractedFieldSchema),
  warnings: z.array(z.string()),
});

export type ExtractedField = z.infer<typeof ExtractedFieldSchema>;
export type ExtractionEnvelope = z.infer<typeof ExtractionEnvelopeSchema>;

export function isKnownDocumentType(value: string): boolean {
  return (CATEGORIES as readonly string[]).includes(value) || value === 'UNKNOWN';
}

export function parseExtractionEnvelope(input: unknown): ExtractionEnvelope {
  const parsed = ExtractionEnvelopeSchema.parse(input);
  if (!isKnownDocumentType(parsed.document_type)) throw new Error('UNKNOWN_DOCUMENT_TYPE');
  return parsed;
}

export function notFound(reason: string): ExtractedField {
  return { raw: null, value: null, status: 'not_found', page: null, evidence: null, reason };
}
