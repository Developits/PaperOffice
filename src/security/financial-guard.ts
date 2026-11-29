import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Pool } from 'pg';
import { reservePaidRequest } from '../repositories/financial-guard.js';

// Operator-attested worst-case EUR quote, NOT a price discovered from Google.
const quoteSchema = z.object({
  scope: z.string().min(1).max(1000), currency: z.literal('EUR'),
  upperBoundCents: z.number().int().min(1).max(500),
  evidence: z.string().trim().min(1).max(1000),
  validUntil: z.iso.datetime(),
  maxRequestBytes: z.number().int().positive().max(32 * 1024 ** 2),
  maxPages: z.number().int().positive().max(15),
  maxInputTokens: z.number().int().positive(),
  maxOutputTokens: z.number().int().positive(),
  // Legacy operator tokenizer attestation, or the pinned provider's full context.
  utf8BytesBoundInputTokens: z.boolean(),
  inputTokenBound: z.literal('GEMINI_3_1_FLASH_LITE_FULL_CONTEXT').optional(),
  includesAllBillableUsage: z.literal(true),
}).strict().refine(q => q.inputTokenBound !== undefined
  ? !q.utf8BytesBoundInputTokens && q.maxInputTokens >= 1_048_576
    && q.scope === 'https://aiplatform.eu.rep.googleapis.com/v1/projects/clever-rite-515818-b7/locations/eu/publishers/google/models/gemini-3.1-flash-lite:generateContent'
  : q.utf8BytesBoundInputTokens, 'FINANCIAL_INPUT_TOKEN_BOUND_REQUIRED');
export type PaidQuote = z.infer<typeof quoteSchema>;
export interface PaidBounds { requestBytes: number; pages: number; outputTokens: number }
export class FinancialGuard {
  private readonly quotes: PaidQuote[];
  constructor(private readonly pool: Pool, quotes: unknown, private readonly limitCents = 500, private readonly runId?: string) {
    this.quotes = z.array(quoteSchema).parse(quotes);
  }
  quote(scope: string, bounds: PaidBounds): PaidQuote {
    const q = this.quotes.find(q => q.scope === scope);
    if (!q || Date.parse(q.validUntil) <= Date.now()
        || bounds.requestBytes > q.maxRequestBytes || bounds.pages > q.maxPages
        || bounds.outputTokens > q.maxOutputTokens
        || (bounds.outputTokens > 0 && q.utf8BytesBoundInputTokens && bounds.requestBytes > q.maxInputTokens)) throw new Error('FINANCIAL_TRUSTED_QUOTE_REQUIRED');
    return q;
  }
  async freeze(): Promise<void> {
    await this.pool.query(`INSERT INTO financial_control(singleton,frozen,freeze_reason)
      VALUES(true,true,'PROVIDER_BOUND_EXCEEDED') ON CONFLICT(singleton)
      DO UPDATE SET frozen=true,freeze_reason=COALESCE(financial_control.freeze_reason,'PROVIDER_BOUND_EXCEEDED')`);
  }
  async authorize(scope: string, bounds: PaidBounds): Promise<void> {
    const q = this.quote(scope, bounds);
    await reservePaidRequest(this.pool, { id: randomUUID(), cents: q.upperBoundCents, scope,
      evidence: q.evidence, quoteSnapshot: q, quoteValidUntil: q.validUntil, limitCents: this.limitCents,
      ...(this.runId !== undefined ? { runId: this.runId } : {}) });
    // Delayed commit acknowledgement is not permission to use an expired quote.
    this.quote(scope, bounds);
  }
}
