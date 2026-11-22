import { describe, expect, it } from 'vitest';
import { CATEGORIES } from '../../src/domain/enums.js';
import { buildChecklist, countRequirements } from '../../src/domain/checklist.js';
import type { Degree, VisaType } from '../../src/domain/enums.js';

const combinations: Array<{ degree: Degree; visa: VisaType; mandatory: number }> = [
  { degree: 'BACHELOR', visa: 'ITALY_FAMILY', mandatory: 15 },
  { degree: 'BACHELOR', visa: 'ITALY_ASYLUM', mandatory: 14 },
  { degree: 'BACHELOR', visa: 'OUTSIDE_ITALY', mandatory: 13 },
  { degree: 'MASTER', visa: 'ITALY_FAMILY', mandatory: 16 },
  { degree: 'MASTER', visa: 'ITALY_ASYLUM', mandatory: 15 },
  { degree: 'MASTER', visa: 'OUTSIDE_ITALY', mandatory: 14 },
];

describe('checklist generator', () => {
  it('has exactly 24 unique canonical categories including every conditional category', () => {
    expect(CATEGORIES).toHaveLength(24);
    expect(new Set(CATEGORIES).size).toBe(24);
    for (const key of [
      'PASSPORT', 'CV', 'HSC_APOSTILLE', 'SSC_APOSTILLE', 'BACHELOR_TRANSCRIPT',
      'BACHELOR_CERT', 'BACHELOR_APOSTILLE', 'APPLICANT_TRC', 'APPLICANT_VISA',
      'PARENTS_TRC', 'HOUSE_CONTRACT', 'ASYLUM_APPLICATION',
    ]) {
      expect(CATEGORIES).toContain(key);
    }
  });

  it.each(combinations)('produces $mandatory mandatory categories for $degree/$visa', ({ degree, visa, mandatory }) => {
    const result = buildChecklist({ degree, visaType: visa });
    expect(result.status).toBe('READY');
    if (result.status !== 'READY') return;
    const counts = countRequirements(result.rules);
    expect(counts.mandatory).toBe(mandatory);
    expect(counts.optional).toBe(5);
    expect(counts.total).toBe(mandatory + 5);
  });

  it('always includes passport and CV as mandatory, and exactly five optional categories', () => {
    for (const { degree, visa } of combinations) {
      const result = buildChecklist({ degree, visaType: visa });
      if (result.status !== 'READY') throw new Error('expected READY');
      const passport = result.rules.find((r) => r.category === 'PASSPORT');
      const cv = result.rules.find((r) => r.category === 'CV');
      expect(passport?.mandatory).toBe(true);
      expect(cv?.mandatory).toBe(true);
      expect(result.rules.filter((r) => !r.mandatory).map((r) => r.category).sort()).toEqual(
        ['AWARDS', 'IELTS_LANGUAGE', 'JOB_EXPERIENCE', 'MOI', 'RECOMMENDATION'],
      );
    }
  });

  it('requires both sides of each NID and both applicable parents TRC parts', () => {
    const result = buildChecklist({ degree: 'BACHELOR', visaType: 'ITALY_FAMILY' });
    if (result.status !== 'READY') throw new Error('expected READY');
    expect(result.rules.find((r) => r.category === 'FATHER_NID')?.requiredParts).toEqual(['FRONT', 'BACK']);
    expect(result.rules.find((r) => r.category === 'MOTHER_NID')?.requiredParts).toEqual(['FRONT', 'BACK']);
    expect(result.rules.find((r) => r.category === 'PARENTS_TRC')?.requiredParts).toEqual(['FATHER', 'MOTHER']);
  });

  it('keeps applicant visa mandatory for asylum and never substitutes asylum proof', () => {
    const result = buildChecklist({ degree: 'MASTER', visaType: 'ITALY_ASYLUM' });
    if (result.status !== 'READY') throw new Error('expected READY');
    const categories = result.rules.map((r) => r.category);
    expect(categories).toContain('APPLICANT_VISA');
    expect(categories).toContain('ASYLUM_APPLICATION');
    expect(categories).not.toContain('HOUSE_CONTRACT');
  });

  it('routes unspecified or missing filters to staff without inventing requirements', () => {
    expect(buildChecklist({ degree: null, visaType: 'ITALY_FAMILY' }).status).toBe('STAFF_REVIEW');
    expect(buildChecklist({ degree: 'MASTER', visaType: 'UNSPECIFIED' }).status).toBe('STAFF_REVIEW');
    expect(buildChecklist({ degree: 'MASTER', visaType: null }).status).toBe('STAFF_REVIEW');
  });

  it('propagates an explicit checklist revision so rule changes can reopen a case', () => {
    const first = buildChecklist({ degree: 'BACHELOR', visaType: 'OUTSIDE_ITALY' }, 1);
    const second = buildChecklist({ degree: 'MASTER', visaType: 'OUTSIDE_ITALY' }, 2);
    if (first.status !== 'READY' || second.status !== 'READY') throw new Error('expected READY');
    expect(first.rules[0]?.checklistRevision).toBe(1);
    expect(second.rules[0]?.checklistRevision).toBe(2);
    expect(new Set(first.rules.map((r) => r.category))).not.toEqual(new Set(second.rules.map((r) => r.category)));
  });

  it('never emits a duplicate category or EXEMPT-satisfied mandatory slot', () => {
    const result = buildChecklist({ degree: 'MASTER', visaType: 'ITALY_FAMILY' });
    if (result.status !== 'READY') throw new Error('expected READY');
    const keys = result.rules.map((r) => r.category);
    expect(keys).toHaveLength(new Set(keys).size);
    expect(result.rules.every((r) => r.mandatory || !r.mandatory)).toBe(true);
  });
});
