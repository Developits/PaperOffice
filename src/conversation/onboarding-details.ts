import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Degree, Locale, VisaType } from '../domain/enums.js';
import { buildChecklist } from '../domain/checklist.js';
import { enqueueOutboxMessage, insertRequirements } from '../repositories/records.js';
import { enqueueJob } from '../repositories/ledger.js';
import { encryptField, decryptField } from '../security/encryption.js';
import { hmacToken } from '../security/hmac.js';
import { saveField, storeEstimatedCodiceFiscale } from './contact-fields.js';
import { askContactFieldMessage, t } from './i18n.js';

interface DetailsApp {
  id: string; onboarding_step: string | null; onboarding_pending: Record<string,string>;
  locale: Locale; degree: Degree | null; current_country: string | null; visa_type: VisaType | null; checklist_revision: number;
}
interface DetailsContext { fieldKey: Buffer; keyVersion: number; tokenKey: Buffer; now: string }
const fields = [
  ['CONTACT_EMAIL','email','EMAIL'], ['CONTACT_MOBILE','mobile_number','MOBILE'],
  ['CONTACT_ADDRESS','present_address','ADDRESS'], ['PROGRAM','desired_program','PROGRAM'],
  ['UNIVERSITY','desired_university','UNIVERSITY'], ['CITY','desired_city','CITY'],
] as const;
function question(app: DetailsApp, step: string): string {
  const field = fields.find(f => f[0] === step);
  if (field && ['email','mobile_number','present_address'].includes(field[1])) return askContactFieldMessage(app.locale, field[1] as 'email'|'mobile_number'|'present_address');
  if (step === 'PARENTS') return t(app.locale, 'Which parents hold a residence permit? Reply PARENTS BOTH, PARENTS FATHER, PARENTS MOTHER or PARENTS NEITHER. Neither requires staff review.', 'কোন অভিভাবকের রেসিডেন্স পারমিট আছে? PARENTS BOTH, PARENTS FATHER, PARENTS MOTHER অথবা PARENTS NEITHER লিখুন। কারও না থাকলে কর্মীদের পর্যালোচনা প্রয়োজন।');
  return t(app.locale, `Your desired ${step.toLowerCase()}? Reply ${step} followed by one or multiple choices (separate with semicolons), or ${step} Not decided.`, `আপনার পছন্দের ${step.toLowerCase()}? ${step} লিখে একাধিক পছন্দ সেমিকোলন দিয়ে জানান অথবা ${step} Not decided লিখুন।`);
}
export function isDetailsStep(step: string | null): boolean {
  return ['READY','VISA_V2','VISA_CONFIRM','PARENTS',...fields.map(f => f[0])].includes(step ?? '');
}
export async function handleDetails(client: PoolClient, app: DetailsApp, ctx: DetailsContext, contactId: string, raw: string): Promise<string> {
  const text = raw.toUpperCase();
  const pending = app.onboarding_pending;
  const token = hmacToken(ctx.tokenKey,randomUUID()).slice(0,16);
  if (app.onboarding_step === 'VISA_V2' || app.onboarding_step === 'VISA_CONFIRM') {
    const visas: Record<string,VisaType> = { FAMILY:'ITALY_FAMILY', STUDENT:'ITALY_STUDENT', WORK:'ITALY_WORK', ASYLUM:'ITALY_ASYLUM' };
    if (text === 'OTHER') {
      await client.query(`UPDATE applications SET paused=1,paused_reason='UNSPECIFIED_VISA',visa_type='UNSPECIFIED',revision=revision+1 WHERE id=$1`, [app.id]);
      return t(app.locale, 'Staff will review your residence category.', 'আপনার বসবাসের ধরন কর্মীরা পর্যালোচনা করবেন।');
    }
    if (visas[text]) {
      await client.query(`UPDATE applications SET onboarding_step='VISA_CONFIRM',onboarding_pending=$2,revision=revision+1 WHERE id=$1`, [app.id, JSON.stringify({ visa: visas[text], token })]);
      return t(app.locale, `Residence category: ${text}. Reply CONFIRM_VISA ${token} or correct it.`, `বসবাসের ধরন: ${text}। সঠিক হলে CONFIRM_VISA ${token} লিখুন অথবা সংশোধন করুন।`);
    }
    if (text === `CONFIRM_VISA ${pending['token']?.toUpperCase()}` && pending['visa']) {
      await client.query(`UPDATE applications SET visa_type=$2,onboarding_step='CONTACT_EMAIL',onboarding_pending='{}',revision=revision+1 WHERE id=$1`, [app.id,pending['visa']]);
      return question(app,'CONTACT_EMAIL');
    }
    return t(app.locale, 'Reply STUDENT, FAMILY, WORK, ASYLUM or OTHER.', 'STUDENT, FAMILY, WORK, ASYLUM অথবা OTHER লিখুন।');
  }
  const field = fields.find(f => f[0] === app.onboarding_step || (app.onboarding_step === 'READY' && (text.startsWith(`${f[2]} `) || (text.startsWith('CONFIRM_DETAILS ') && pending['field'] === f[1]))));
  if (app.onboarding_step === 'READY' && !field) return t(app.locale,'You can send documents or update EMAIL, MOBILE, ADDRESS, PROGRAM, UNIVERSITY or CITY.','নথি পাঠাতে পারেন অথবা EMAIL, MOBILE, ADDRESS, PROGRAM, UNIVERSITY বা CITY সংশোধন করতে পারেন।');
  if (text === `CONFIRM_DETAILS ${pending['token']?.toUpperCase()}` && pending['cipher'] && pending['field']) {
    const value = decryptField(pending['cipher'],ctx.fieldKey);
    if (pending['field'] === 'parents') {
      await client.query(`UPDATE applications SET parents_permits=$2,onboarding_pending='{}',revision=revision+1 WHERE id=$1`, [app.id,value]);
    } else {
      await saveField(client, { applicationId:app.id,fieldKey:pending['field'],value,fieldKeyBytes:ctx.fieldKey,now:ctx.now });
      // Each explicit confirmation updates the same permanent row through the existing saga.
      const id = `review:details:${randomUUID()}`;
      await client.query(`INSERT INTO confirmations(id,application_id,contact_id,token_hmac,status,cipher_approved_snapshot,expires_at,created_at,resolved_at) VALUES($1,$2,$3,$4,'CONFIRMED',$5,$6,$6,$6)`, [id,app.id,contactId,hmacToken(ctx.tokenKey,id),encryptField(JSON.stringify({ [pending['field']]:value }),ctx.fieldKey,ctx.keyVersion),ctx.now]);
      const syncId = `sync:${id}`;
      await client.query(`INSERT INTO sync_jobs(id,application_id,confirmation_id,target_revision,state,checkpoint,created_at,updated_at) VALUES($1,$2,$3,1,'QUEUED','UPLOAD_VERIFIED',$4,$4)`, [syncId,app.id,id,ctx.now]);
      await enqueueJob(client,{ id:`job:${syncId}`,idempotencyKey:`sync:${syncId}`,applicationId:app.id,kind:'sync' });
    }
    if (app.onboarding_step === 'READY') {
      await client.query(`UPDATE applications SET onboarding_pending='{}',revision=revision+1 WHERE id=$1`,[app.id]);
      return t(app.locale,'Confirmed update saved; the existing checklist is unchanged.','নিশ্চিত সংশোধন সংরক্ষিত হয়েছে; আগের চেকলিস্ট অপরিবর্তিত।');
    }
    if (app.onboarding_step === 'CONTACT_ADDRESS') {
      const identity=await client.query<{field_key:string;cipher_confirmed_value:string}>(`SELECT field_key,cipher_confirmed_value FROM student_fields WHERE application_id=$1 AND field_key IN ('given_names','surname','date_of_birth','sex','birth_place_code')`,[app.id]);
      const values=new Map(identity.rows.map(r=>[r.field_key,decryptField(r.cipher_confirmed_value,ctx.fieldKey)]));
      const sex=values.get('sex');
      if(sex==='M'||sex==='F') await storeEstimatedCodiceFiscale(client,{applicationId:app.id,fieldKeyBytes:ctx.fieldKey,now:ctx.now,givenName:values.get('given_names')??'',surname:values.get('surname')??'',dateOfBirth:values.get('date_of_birth')??'',birthplaceCode:values.get('birth_place_code')??'',sex});
      else for(const [fieldKey,value] of [['codice_fiscale',''],['codice_fiscale_status','BLANK'],['codice_fiscale_reason','MISSING_CONFIRMED_SEX']]) await saveField(client,{applicationId:app.id,fieldKey:fieldKey!,value:value!,fieldKeyBytes:ctx.fieldKey,now:ctx.now,sourceKind:'DERIVED'});
    }
    const index = fields.findIndex(f => f[0] === app.onboarding_step);
    const parentsNeeded = app.current_country === 'ITA' && ['ITALY_FAMILY','ITALY_STUDENT'].includes(app.visa_type ?? '');
    const next = app.onboarding_step === 'PARENTS' ? 'READY' : fields[index+1]?.[0] ?? (parentsNeeded ? 'PARENTS' : 'READY');
    await client.query(`UPDATE applications SET onboarding_step=$2,onboarding_pending='{}',revision=revision+1 WHERE id=$1`,[app.id,next]);
    if (next !== 'READY') return question(app,next);
    const parents = pending['field'] === 'parents' ? value as 'BOTH'|'FATHER'|'MOTHER'|'NEITHER' : undefined;
    const built = buildChecklist({ degree:app.degree,visaType:app.visa_type,currentCountry:app.current_country ?? '',...(parents ? { parents } : {}) },app.checklist_revision+1);
    if (built.status !== 'READY') throw new Error('ONBOARDING_FILTERS_UNRESOLVED');
    await insertRequirements(client,app.id,built.rules);
    await client.query(`UPDATE applications SET checklist_revision=$2 WHERE id=$1`,[app.id,built.revision]);
    await client.query(`UPDATE requirements SET status='SAVED' WHERE application_id=$1 AND category='PASSPORT' AND active=1 AND EXISTS(SELECT 1 FROM documents WHERE application_id=$1 AND category='PASSPORT' AND state='SAVED')`,[app.id]);
    if (parents === 'NEITHER') await client.query(`UPDATE requirements SET required_parts_json='["STAFF_REVIEW_PENDING"]',exception_reason_code='NEITHER_PARENT_HOLDS_PERMIT',exception_at=$2 WHERE application_id=$1 AND category='PARENTS_TRC' AND active=1`,[app.id,ctx.now]);
    if (app.visa_type === 'ITALY_WORK') await client.query(`UPDATE requirements SET required_parts_json='["STAFF_DEFINED_PENDING"]' WHERE application_id=$1 AND category='SPONSOR_DOCUMENTS' AND active=1`,[app.id]);
    if (parents === 'NEITHER' || app.visa_type === 'ITALY_WORK') {
      const reason = parents === 'NEITHER' ? 'NEITHER_PARENT_HOLDS_PERMIT' : 'SPONSOR_DEFINITION_REQUIRED';
      await client.query(`INSERT INTO audit_events(id,application_id,actor_kind,action,result_code,event_at) VALUES($1,$2,'SYSTEM','STAFF_REQUIREMENTS_REQUIRED',$3,$4)`,[`audit:requirements:${randomUUID()}`,app.id,reason,ctx.now]);
      const admins=await client.query<{contact_id:string}>(`SELECT contact_id FROM admin_principals WHERE role='ADMIN' AND active=1`);
      for(const admin of admins.rows) await enqueueOutboxMessage(client,{
        id:`outbox:staff-requirements:${app.id}:${built.revision}:${admin.contact_id}`,idempotencyKey:`staff-requirements:${app.id}:${built.revision}:${admin.contact_id}`,
        contactId:admin.contact_id,applicationId:app.id,recipientRole:'ADMIN',messageKind:'STAFF_REQUIREMENTS',
        payload:`Case ${app.id}: ${reason}. ${parents === 'NEITHER' ? 'Review parents residence-permit applicability; this mandatory requirement remains blocked.' : 'Define the applicant-specific sponsor document parts using the protected set-sponsor-parts CLI. No AI list is supplied.'}`,
        fieldKey:ctx.fieldKey,keyVersion:ctx.keyVersion,now:ctx.now,
      });
    }
    const staged = await client.query<{ id:string }>(`SELECT id FROM documents WHERE application_id=$1 AND state='STAGED'`,[app.id]);
    for (const doc of staged.rows) await enqueueJob(client,{ id:`job:extract:${doc.id}:onboarded`,idempotencyKey:`extract:${doc.id}:onboarded`,applicationId:app.id,documentId:doc.id,kind:'extract' });
    const labels = (mandatory: boolean) => built.rules.filter(r => r.mandatory === mandatory).map(r => r.category.replace('HSC','12th Grade').replace('SSC','10th Grade').replaceAll('_',' ')).join(', ');
    return t(app.locale, `Your personalized checklist\nMandatory: ${labels(true)}\nOptional: ${labels(false)}\nYou can send the remaining documents in any order.`, `আপনার ব্যক্তিগত চেকলিস্ট\nবাধ্যতামূলক: ${labels(true)}\nঐচ্ছিক: ${labels(false)}\nবাকি নথি যেকোনো ক্রমে পাঠাতে পারেন।`);
  }
  const prefix = field?.[2] ?? 'PARENTS';
  const match = new RegExp(`^${prefix}\\s+(.+)$`,'i').exec(raw);
  const value = match?.[1]?.trim();
  if (value && value.length <= 2000 && (prefix !== 'EMAIL' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) && (prefix !== 'MOBILE' || /^\+?[\d ()-]{6,30}$/.test(value)) && (prefix !== 'PARENTS' || ['BOTH','FATHER','MOTHER','NEITHER'].includes(value.toUpperCase()))) {
    await client.query(`UPDATE applications SET onboarding_pending=$2,revision=revision+1 WHERE id=$1`,[app.id,JSON.stringify({ token, field:field?.[1] ?? 'parents',cipher:encryptField(prefix === 'PARENTS' ? value.toUpperCase() : value,ctx.fieldKey,ctx.keyVersion) })]);
    return t(app.locale, `${prefix}: ${value}. Reply CONFIRM_DETAILS ${token} or send a correction using ${prefix}.`, `${prefix}: ${value}। সঠিক হলে CONFIRM_DETAILS ${token} লিখুন অথবা ${prefix} দিয়ে সংশোধন করুন।`);
  }
  return question(app,app.onboarding_step ?? '');
}
