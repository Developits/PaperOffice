import { formatReviewPreview } from '../../src/conversation/i18n.js';
import { buildDriveFilename } from '../../src/domain/sheet-mapping.js';
import { fieldKeyToSheetHeader } from '../../src/domain/sheet-mapping.js';
import { documentUrlHeader } from '../../src/adapters/google.mock.js';
import type { VisaType } from '../../src/domain/enums.js';
import { expect, it } from 'vitest';
import { buildChecklist } from '../../src/domain/checklist.js';

it('uses grade labels in student reviews and saved filenames', () => {
  expect(formatReviewPreview('en','HSC_CERT','token',{})).toContain('12th Grade Certificate');
  expect(formatReviewPreview('bn','SSC_TRANSCRIPT','token',{})).toContain('10th Grade Transcript');
  expect(buildDriveFilename({fullName:'Synthetic',category:'HSC_APOSTILLE'})).toContain('12th Grade Apostille');
});

it.each([
  ['BGD','OUTSIDE_ITALY',[],[]],
  ['DEU','OUTSIDE_ITALY',['APPLICANT_VISA'],['APPLICANT_TRC']],
  ['ITA','ITALY_STUDENT',['APPLICANT_VISA','PARENTS_TRC'],['APPLICANT_TRC','HOUSE_CONTRACT']],
  ['ITA','ITALY_FAMILY',['APPLICANT_VISA','PARENTS_TRC'],['APPLICANT_TRC','HOUSE_CONTRACT']],
  ['ITA','ITALY_WORK',['APPLICANT_VISA','SPONSOR_DOCUMENTS'],['APPLICANT_TRC','HOUSE_CONTRACT']],
  ['ITA','ITALY_ASYLUM',['APPLICANT_TRC','ASYLUM_APPLICATION'],['HOUSE_CONTRACT']],
] as const)('residence %s with %s has exact mandatory extras', (country,visa,extra,optionalExtra) => {
  for (const degree of ['BACHELOR','MASTER'] as const) {
    const result = buildChecklist({ degree, currentCountry:country, visaType:visa as VisaType });
    if (result.status !== 'READY') throw new Error('expected checklist');
    const mandatory = result.rules.filter(r=>r.mandatory).map(r=>r.category).sort();
    expect(mandatory).toEqual(['PASSPORT','OWN_PICTURE','HSC_CERT','HSC_TRANSCRIPT','HSC_APOSTILLE','SSC_CERT','SSC_TRANSCRIPT','SSC_APOSTILLE',...(degree === 'MASTER' ? ['BACHELOR_CERT','BACHELOR_TRANSCRIPT','BACHELOR_SYLLABUS'] : []),...extra].sort());
    expect(result.rules.filter(r=>!r.mandatory).map(r=>r.category).sort()).toEqual(['FATHER_NID','MOTHER_NID','CV','IELTS_LANGUAGE','MOI','RECOMMENDATION','JOB_EXPERIENCE','AWARDS',...optionalExtra].sort());
  }
});

it('keeps unspecified parents and sponsor requirements blocked for staff definition', () => {
  const parents = buildChecklist({ degree:'BACHELOR',currentCountry:'ITA',visaType:'ITALY_FAMILY',parents:'NEITHER' });
  if (parents.status !== 'READY') throw new Error('expected checklist');
  expect(parents.rules.find(r=>r.category==='PARENTS_TRC')?.requiredParts).toEqual(['STAFF_REVIEW_PENDING']);
  const work = buildChecklist({ degree:'MASTER',currentCountry:'ITA',visaType:'ITALY_WORK' });
  if (work.status !== 'READY') throw new Error('expected checklist');
  expect(work.rules.find(r=>r.category==='SPONSOR_DOCUMENTS')?.requiredParts).toEqual(['STAFF_DEFINED_PENDING']);
});

it('maps new preferences and file links to staff columns', () => {
  expect(fieldKeyToSheetHeader('desired_program')).toBe('Desired Program');
  expect(fieldKeyToSheetHeader('desired_university')).toBe('Desired University');
  expect(fieldKeyToSheetHeader('desired_city')).toBe('Desired City');
  expect(documentUrlHeader('BACHELOR_SYLLABUS')).toBe('Bachelor Syllabus URL');
  expect(documentUrlHeader('SPONSOR_DOCUMENTS')).toBe('Sponsor Documents URL(s)');
});

it('uses current residence and new optional/common/master rules', () => {
  const result = buildChecklist({ degree: 'MASTER', visaType: 'OUTSIDE_ITALY', currentCountry: 'BGD' });
  if (result.status !== 'READY') throw new Error('expected checklist');
  const mandatory = result.rules.filter(r => r.mandatory).map(r => r.category);
  expect(mandatory).toEqual(expect.arrayContaining(['HSC_APOSTILLE', 'SSC_APOSTILLE', 'BACHELOR_SYLLABUS']));
  expect(mandatory).not.toContain('CV');
  expect(result.rules.map(r => r.category)).not.toContain('APPLICANT_VISA');
  expect(result.rules.map(r => r.category)).not.toContain('BACHELOR_APOSTILLE');
});
