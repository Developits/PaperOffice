import { writeFile } from 'node:fs/promises';
import { MockDocumentAi } from '../src/adapters/document-ai.js';
import { MockVertexAi } from '../src/adapters/vertex-ai.js';
import { runExtractionBenchmark } from '../src/benchmarks/extraction-benchmark.js';
import {
  HOSTILE_MODEL_ADVERSARIAL_CASES,
  SYNTHETIC_BENCHMARK_FIXTURES,
} from '../tests/fixtures/synthetic/extraction-benchmark-corpus.js';

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outPath = outIdx >= 0 ? args[outIdx + 1] : undefined;

const report = await runExtractionBenchmark(
  SYNTHETIC_BENCHMARK_FIXTURES,
  HOSTILE_MODEL_ADVERSARIAL_CASES,
  {
    ocr: new MockDocumentAi(),
    ai: new MockVertexAi(),
    mode: 'offline-synthetic-mock',
    nowIso: '2026-11-30T00:00:00.000Z',
  },
);

const json = `${JSON.stringify(report, null, 2)}\n`;
if (outPath) {
  await writeFile(outPath, json, 'utf8');
}
process.stdout.write(json);
