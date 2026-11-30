import { buildLocalizedStatusSummary } from '../../src/jobs/batch.js';
import { handleInboundMessage } from '../../src/conversation/messages.js';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import * as fields from '../../src/conversation/contact-fields.js';
let pool: Pool;
beforeAll(async()=> { pool=await migratedPool(); });
afterAll(async()=> { await pool.end(); });
beforeEach(async()=> { await resetDomainData(pool); });
it('accepts only staff-defined sponsor part codes through the real handler',async()=> {
  const key=randomBytes(32); const now='2026-11-30T00:00:00Z';
  const ctx={waHmacKey:key,fieldKey:key,tokenKey:key,keyVersion:1,now};
  const send=(id:string,text:string)=>handleInboundMessage(pool,ctx,{kind:'message',messageId:id,from:'sponsor-student',timestamp:now,type:'text',text});
  const first=await send('sponsor-start','START');
  await pool.query(`UPDATE applications SET status='COLLECTING',onboarding_version=2,onboarding_step='READY',visa_type='ITALY_WORK' WHERE id=$1`,[first.applicationId]);
  await pool.query(`INSERT INTO requirements(id,application_id,category,mandatory,checklist_revision,status,required_parts_json) VALUES('sponsor-req',$1,'SPONSOR_DOCUMENTS',1,1,'MISSING','["SPONSOR_A","SPONSOR_B"]')`,[first.applicationId]);
  await pool.query(`INSERT INTO documents(id,application_id,state,created_at,updated_at) VALUES('sponsor-doc',$1,'NEEDS_CLASSIFICATION',now(),now())`,[first.applicationId]);
  await pool.query(`INSERT INTO document_parts(id,document_id,part_code,created_at) VALUES('sponsor-part','sponsor-doc','SINGLE',now())`);
  await send('sponsor-type','TYPE SPONSOR_DOCUMENTS SPONSOR_A');
  expect((await pool.query(`SELECT part_code FROM document_parts WHERE id='sponsor-part'`)).rows[0].part_code).toBe('SPONSOR_A');
});

it('lets staff define only an applicant-specific sponsor set with an audit reason',async()=> {
  expect('defineSponsorRequirements' in fields).toBe(true);
  const define = (fields as unknown as { defineSponsorRequirements: (pool:Pool,id:string,parts:readonly string[],reason:string)=>Promise<void> }).defineSponsorRequirements;
  await pool.query(`INSERT INTO applications(id,status,locale,visa_type,onboarding_version,last_activity_at,created_at,updated_at) VALUES('work-app','COLLECTING','en','ITALY_WORK',2,now(),now(),now())`);
  await pool.query(`INSERT INTO requirements(id,application_id,category,mandatory,checklist_revision,status,required_parts_json) VALUES('sponsor-req','work-app','SPONSOR_DOCUMENTS',1,1,'MISSING','["STAFF_DEFINED_PENDING"]')`);
  await expect(define(pool,'work-app',[],'reason')).rejects.toThrow();
  await expect(define(pool,'work-app',['STAFF_DEFINED_PENDING'],'reason')).rejects.toThrow();
  await expect(define(pool,'work-app',['SPONSOR_A'],'')).rejects.toThrow();
  await define(pool,'work-app',['SPONSOR_A','SPONSOR_B'],'APPLICANT_SPECIFIC_STAFF_REVIEW');
  expect((await pool.query(`SELECT required_parts_json,status FROM requirements WHERE id='sponsor-req'`)).rows[0]).toEqual({ required_parts_json:['SPONSOR_A','SPONSOR_B'],status:'MISSING' });
  expect(await buildLocalizedStatusSummary(pool,'work-app','en')).toContain('SPONSOR_A');
  expect(await buildLocalizedStatusSummary(pool,'work-app','en')).toContain('SPONSOR_B');
  expect((await pool.query(`SELECT sponsor_parts FROM applications WHERE id='work-app'`)).rows[0].sponsor_parts).toEqual(['SPONSOR_A','SPONSOR_B']);
  expect((await pool.query(`SELECT action FROM audit_events WHERE application_id='work-app'`)).rows[0].action).toBe('SPONSOR_REQUIREMENTS_DEFINED');
});
