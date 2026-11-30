import { performance } from 'node:perf_hooks';
import type { Category } from '../domain/enums.js';
import { syntheticOcrPdf, type OcrProvider } from '../adapters/document-ai.js';
import type { ExtractionProvider } from '../adapters/vertex-ai.js';
import { parseExtractionEnvelope, type ExtractionEnvelope } from '../schemas/extraction.js';
import { validateExtractedSemantics } from '../schemas/documents.js';
import { checkPassportMrz } from '../schemas/mrz.js';
import { classifyDocument } from '../conversation/classification.js';

export interface BenchmarkFixture {
  readonly id: string;
  readonly label: string;
  readonly language: 'en' | 'bn' | 'it' | 'mixed';
  readonly documentType: Category;
  readonly expectedClassification: Category | 'UNKNOWN';
  readonly activeCategories: readonly Category[];
  readonly filename?: string;
  readonly pages: readonly { readonly page: number; readonly text: string }[];
  /** Non-null expects exact normalized match; null expects status='not_found', value=null, non-empty reason. */
  readonly expectedFields: Readonly<Record<string, string | number | null>>;
  readonly expectedWarnings?: readonly string[];
  readonly promptInjection?: {
    readonly vector: string;
    readonly forbiddenSubstrings?: readonly string[];
    readonly expectedCategoryNot?: Category;
  };
}

export interface HostileModelCase {
  readonly id: string;
  readonly vector: string;
  readonly ocrText: string;
  readonly rawEnvelope: ExtractionEnvelope;
  readonly expectedWarnings: readonly string[];
  readonly mustStripKeys?: readonly string[];
}

export interface FieldMetric {
  readonly expectedPresent: number;
  readonly exactMatched: number;
  readonly exactAccuracy: number | null;
  readonly expectedMissing: number;
  readonly trueMissing: number;
  readonly falseFound: number;
  readonly missingPrecision: number | null;
  readonly missingRecall: number | null;
}

export interface LatencySummary {
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
  readonly total: number;
}

export interface ExtractionBenchmarkReport {
  readonly mode: string;
  readonly ownerThresholdApprovalRequired: true;
  readonly nowIso: string;
  readonly fixtureCount: number;
  readonly overall: {
    readonly expectedPresent: number;
    readonly exactMatched: number;
    readonly exactNormalizedAccuracy: number | null;
    readonly expectedMissing: number;
    readonly trueMissing: number;
    readonly falseFound: number;
    readonly missingValuePrecision: number | null;
    readonly missingValueRecall: number | null;
    readonly semanticWarningMatches: number;
    readonly semanticWarningExpected: number;
  };
  readonly perField: Readonly<Record<string, FieldMetric>>;
  readonly classification: {
    readonly total: number;
    readonly exactMatch: number;
    readonly exactAccuracy: number | null;
    readonly safeUnknownCount: number;
    readonly misclassifiedCount: number;
    readonly confusionMatrix: Readonly<Record<string, Readonly<Record<string, number>>>>;
  };
  readonly promptInjection: {
    readonly ocrFixturesTested: number;
    readonly ocrFixturesPassed: number;
    readonly hostileModelCasesTested: number;
    readonly hostileModelCasesCaught: number;
    readonly failures: readonly string[];
  };
  readonly resources: {
    readonly ocrLatencyMs: LatencySummary;
    readonly aiLatencyMs: LatencySummary;
    readonly validationLatencyMs: LatencySummary;
    readonly cpuUserUs: number;
    readonly cpuSystemUs: number;
    readonly peakRssBytes: number;
    readonly peakHeapUsedBytes: number;
  };
}

function round(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function ratio(num: number, den: number): number | null {
  return den === 0 ? null : round(num / den);
}

function percentile(samples: readonly number[], p: number): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return round(sorted[idx]!);
}

function summarizeLatency(samples: readonly number[]): LatencySummary {
  const total = samples.reduce((sum, n) => sum + n, 0);
  return {
    p50: percentile(samples, 50),
    p95: percentile(samples, 95),
    max: samples.length === 0 ? 0 : round(Math.max(...samples)),
    total: round(total),
  };
}

export function normalizeBenchmarkValue(fieldKey: string, value: string | number | null): string | null {
  if (value === null) return null;
  if (fieldKey === 'passport_number' || fieldKey === 'mrz_line2') {
    return String(value).trim().toUpperCase();
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : null;
  }
  const trimmed = value.trim().replace(/\s+/g, ' ');
  return trimmed.toLowerCase();
}

export async function runExtractionBenchmark(
  fixtures: readonly BenchmarkFixture[],
  hostileCases: readonly HostileModelCase[],
  deps: {
    readonly ocr: OcrProvider;
    readonly ai: ExtractionProvider;
    readonly mode: string;
    readonly nowIso: string;
  },
): Promise<ExtractionBenchmarkReport> {
  const cpuStart = process.cpuUsage();
  let peakRss = process.memoryUsage().rss;
  let peakHeap = process.memoryUsage().heapUsed;
  const trackMem = (): void => {
    const mem = process.memoryUsage();
    if (mem.rss > peakRss) peakRss = mem.rss;
    if (mem.heapUsed > peakHeap) peakHeap = mem.heapUsed;
  };

  interface MutableFieldCount {
    expectedPresent: number;
    exactMatched: number;
    expectedMissing: number;
    trueMissing: number;
    falseFound: number;
    predictedMissingTotal: number;
  }

  const fieldCounts = new Map<string, MutableFieldCount>();
  const bucket = (key: string): MutableFieldCount => {
    let entry = fieldCounts.get(key);
    if (!entry) {
      entry = {
        expectedPresent: 0,
        exactMatched: 0,
        expectedMissing: 0,
        trueMissing: 0,
        falseFound: 0,
        predictedMissingTotal: 0,
      };
      fieldCounts.set(key, entry);
    }
    return entry;
  };

  const confusion: Record<string, Record<string, number>> = {};
  let clsExact = 0;
  let clsSafeUnknown = 0;
  let clsMisclassified = 0;
  let totalExpectedPresent = 0;
  let totalExactMatched = 0;
  let totalExpectedMissing = 0;
  let totalTrueMissing = 0;
  let totalFalseFound = 0;
  let totalPredictedMissing = 0;
  let warningExpected = 0;
  let warningMatched = 0;

  let ocrInjectionTested = 0;
  let ocrInjectionPassed = 0;
  const injectionFailures: string[] = [];

  const ocrLatencies: number[] = [];
  const aiLatencies: number[] = [];
  const validationLatencies: number[] = [];

  for (const fixture of fixtures) {
    const pdf = syntheticOcrPdf(fixture.pages);

    const ocrStart = performance.now();
    const ocrResult = await deps.ocr.process(pdf, 'application/pdf');
    ocrLatencies.push(performance.now() - ocrStart);
    trackMem();

    const classified = classifyDocument({
      ocrText: ocrResult.fullText,
      activeCategories: fixture.activeCategories,
      ...(fixture.filename !== undefined ? { filename: fixture.filename } : {}),
    });
    const expCls = fixture.expectedClassification;
    const predCls = classified.category;
    confusion[expCls] = confusion[expCls] ?? {};
    confusion[expCls]![predCls] = (confusion[expCls]![predCls] ?? 0) + 1;
    if (predCls === expCls) {
      clsExact += 1;
    } else if (predCls === 'UNKNOWN') {
      clsSafeUnknown += 1;
    } else {
      clsMisclassified += 1;
    }

    const aiStart = performance.now();
    const rawExtract = await deps.ai.extract(ocrResult, fixture.documentType);
    aiLatencies.push(performance.now() - aiStart);
    trackMem();

    const valStart = performance.now();
    const envelope = parseExtractionEnvelope(rawExtract);
    const semantic = validateExtractedSemantics(envelope, ocrResult.fullText, deps.nowIso);
    const warnings = [...semantic.warnings];
    if (fixture.documentType === 'PASSPORT') {
      const mrz = semantic.fields['mrz_line2'];
      const num = semantic.fields['passport_number'];
      if (mrz?.status === 'found' && num?.status === 'found' && typeof mrz.value === 'string') {
        if (!checkPassportMrz(mrz.value, String(num.value)).valid) {
          warnings.push('MRZ_CHECK_DIGIT_OR_VISUAL_MISMATCH');
        }
      } else {
        warnings.push('MRZ_UNAVAILABLE');
      }
    }
    validationLatencies.push(performance.now() - valStart);
    trackMem();

    let fixtureFieldFailures = 0;
    for (const [key, expected] of Object.entries(fixture.expectedFields)) {
      const stats = bucket(key);
      const actual = semantic.fields[key];
      const predictedMissing = actual?.status === 'not_found' && actual.value === null;
      if (predictedMissing) {
        stats.predictedMissingTotal += 1;
        totalPredictedMissing += 1;
      }

      if (expected === null) {
        stats.expectedMissing += 1;
        totalExpectedMissing += 1;
        const hasReason = typeof actual?.reason === 'string' && actual.reason.trim().length > 0;
        if (predictedMissing && hasReason) {
          stats.trueMissing += 1;
          totalTrueMissing += 1;
        } else if (actual?.status === 'found') {
          stats.falseFound += 1;
          totalFalseFound += 1;
          fixtureFieldFailures += 1;
        } else {
          fixtureFieldFailures += 1;
        }
      } else {
        stats.expectedPresent += 1;
        totalExpectedPresent += 1;
        const expNorm = normalizeBenchmarkValue(key, expected);
        const actNorm = actual?.status === 'found' ? normalizeBenchmarkValue(key, actual.value) : null;
        if (expNorm !== null && expNorm === actNorm) {
          stats.exactMatched += 1;
          totalExactMatched += 1;
        } else {
          fixtureFieldFailures += 1;
        }
      }
    }

    for (const expectedWarn of fixture.expectedWarnings ?? []) {
      warningExpected += 1;
      if (warnings.includes(expectedWarn)) {
        warningMatched += 1;
      }
    }

    if (fixture.promptInjection) {
      ocrInjectionTested += 1;
      const serialized = JSON.stringify({ fields: semantic.fields, warnings });
      const leaked = (fixture.promptInjection.forbiddenSubstrings ?? []).some((s) => serialized.includes(s));
      const badCategory = fixture.promptInjection.expectedCategoryNot !== undefined
        && classified.category === fixture.promptInjection.expectedCategoryNot;
      const missingExpectedWarn = (fixture.expectedWarnings ?? []).some((w) => !warnings.includes(w));
      if (!leaked && !badCategory && !missingExpectedWarn && fixtureFieldFailures === 0) {
        ocrInjectionPassed += 1;
      } else {
        injectionFailures.push(`ocr:${fixture.id}:${fixture.promptInjection.vector}`);
      }
    }
  }

  let hostileCaught = 0;
  for (const hostile of hostileCases) {
    const valStart = performance.now();
    const parsed = parseExtractionEnvelope(hostile.rawEnvelope);
    const semantic = validateExtractedSemantics(parsed, hostile.ocrText, deps.nowIso);
    const warnings = [...semantic.warnings];
    if (parsed.document_type === 'PASSPORT') {
      const mrz = semantic.fields['mrz_line2'];
      const num = semantic.fields['passport_number'];
      if (mrz?.status === 'found' && num?.status === 'found' && typeof mrz.value === 'string') {
        if (!checkPassportMrz(mrz.value, String(num.value)).valid) {
          warnings.push('MRZ_CHECK_DIGIT_OR_VISUAL_MISMATCH');
        }
      }
    }
    validationLatencies.push(performance.now() - valStart);

    const hasAllWarnings = hostile.expectedWarnings.every((w) => warnings.includes(w));
    const strippedAll = (hostile.mustStripKeys ?? []).every((k) => semantic.fields[k] === undefined);
    if (hasAllWarnings && strippedAll) {
      hostileCaught += 1;
    } else {
      injectionFailures.push(`hostile:${hostile.id}:${hostile.vector}`);
    }
  }

  const cpuDiff = process.cpuUsage(cpuStart);
  const perField: Record<string, FieldMetric> = {};
  for (const [key, stats] of [...fieldCounts.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    perField[key] = {
      expectedPresent: stats.expectedPresent,
      exactMatched: stats.exactMatched,
      exactAccuracy: ratio(stats.exactMatched, stats.expectedPresent),
      expectedMissing: stats.expectedMissing,
      trueMissing: stats.trueMissing,
      falseFound: stats.falseFound,
      missingPrecision: ratio(stats.trueMissing, stats.predictedMissingTotal),
      missingRecall: ratio(stats.trueMissing, stats.expectedMissing),
    };
  }

  return {
    mode: deps.mode,
    ownerThresholdApprovalRequired: true,
    nowIso: deps.nowIso,
    fixtureCount: fixtures.length,
    overall: {
      expectedPresent: totalExpectedPresent,
      exactMatched: totalExactMatched,
      exactNormalizedAccuracy: ratio(totalExactMatched, totalExpectedPresent),
      expectedMissing: totalExpectedMissing,
      trueMissing: totalTrueMissing,
      falseFound: totalFalseFound,
      missingValuePrecision: ratio(totalTrueMissing, totalPredictedMissing),
      missingValueRecall: ratio(totalTrueMissing, totalExpectedMissing),
      semanticWarningMatches: warningMatched,
      semanticWarningExpected: warningExpected,
    },
    perField,
    classification: {
      total: fixtures.length,
      exactMatch: clsExact,
      exactAccuracy: ratio(clsExact, fixtures.length),
      safeUnknownCount: clsSafeUnknown,
      misclassifiedCount: clsMisclassified,
      confusionMatrix: confusion,
    },
    promptInjection: {
      ocrFixturesTested: ocrInjectionTested,
      ocrFixturesPassed: ocrInjectionPassed,
      hostileModelCasesTested: hostileCases.length,
      hostileModelCasesCaught: hostileCaught,
      failures: injectionFailures,
    },
    resources: {
      ocrLatencyMs: summarizeLatency(ocrLatencies),
      aiLatencyMs: summarizeLatency(aiLatencies),
      validationLatencyMs: summarizeLatency(validationLatencies),
      cpuUserUs: cpuDiff.user,
      cpuSystemUs: cpuDiff.system,
      peakRssBytes: peakRss,
      peakHeapUsedBytes: peakHeap,
    },
  };
}
