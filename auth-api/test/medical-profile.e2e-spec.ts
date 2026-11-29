import request from 'supertest';
import { DateTime } from 'luxon';
import { Types } from 'mongoose';
import { createTestApp, TestContext, TestUser } from './helpers/test-app';

describe('Medical profile', () => {
  let t: TestContext;
  let admin: TestUser;
  let doctor: TestUser;
  let otherDoctor: TestUser;
  let patient: TestUser;
  const api = () => request(t.app.getHttpServer());
  const mine = '/api/v1/patients/me/medical-profile';
  const theirs = () => `/api/v1/patients/${patient.id}/medical-profile`;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => t.close());
  beforeEach(async () => {
    await t.reset();
    admin = await t.seed({ role: 'ADMIN', name: 'Admin' });
    doctor = await t.seed({ role: 'DOCTOR', name: 'Dr Meera Nair' });
    otherDoctor = await t.seed({ role: 'DOCTOR', name: 'Dr Other' });
    patient = await t.seed({ role: 'PATIENT', name: 'Rajesh Iyer', doctorIds: [doctor.id] });
  });

  describe("doctors' notes (issue #23)", () => {
    const NOTE = 'Discussed stopping aspirin 5 days before surgery.';

    it('a doctor writes and reads them; the patient never sees them, not even after their own save', async () => {
      const saved = await api().patch(theirs()).set('Authorization', t.auth(doctor)).send({ version: 0, clinicalNotes: ` ${NOTE} ` }).expect(200);
      expect(saved.body.clinicalNotes).toBe(NOTE);
      const read = await api().get(theirs()).set('Authorization', t.auth(otherDoctor)).expect(200);
      expect(read.body.clinicalNotes).toBe(NOTE);

      const own = await api().get(mine).set('Authorization', t.auth(patient)).expect(200);
      expect(own.body).not.toHaveProperty('clinicalNotes');
      expect(JSON.stringify(own.body)).not.toContain('aspirin');

      const ownSave = await api().patch(mine).set('Authorization', t.auth(patient)).send({ version: 1, heightCm: 170 }).expect(200);
      expect(ownSave.body).not.toHaveProperty('clinicalNotes');
      // Still there for the doctors.
      expect((await api().get(theirs()).set('Authorization', t.auth(doctor)).expect(200)).body.clinicalNotes).toBe(NOTE);
    });

    it('a patient cannot write them', async () => {
      const res = await api().patch(mine).set('Authorization', t.auth(patient)).send({ version: 0, clinicalNotes: 'mine' }).expect(403);
      expect(res.body.code).toBe('FORBIDDEN_ROLE');
      expect(await t.connection.collection('medicalProfiles').countDocuments({})).toBe(0);
    });

    it('up to 2000 characters, and audited', async () => {
      await api().patch(theirs()).set('Authorization', t.auth(doctor)).send({ version: 0, clinicalNotes: 'x'.repeat(2001) }).expect(400);
      await api().patch(theirs()).set('Authorization', t.auth(doctor)).send({ version: 0, clinicalNotes: NOTE }).expect(200);
      const audit = await t.connection.collection('auditLogs').findOne({ action: 'MEDICAL_PROFILE_UPDATED' });
      expect(audit).toMatchObject({ actorRole: 'DOCTOR', after: { clinicalNotes: NOTE } });
    });
  });

  describe('advice for the patient (issue #27)', () => {
    const ADVICE = 'Walk 20 minutes after lunch.';

    it('a doctor writes it trimmed; the patient sees it, while the doctors’ notes stay hidden', async () => {
      const saved = await api()
        .patch(theirs())
        .set('Authorization', t.auth(doctor))
        .send({ version: 0, patientAdvice: ` ${ADVICE} `, clinicalNotes: 'Private note.' })
        .expect(200);
      expect(saved.body.patientAdvice).toBe(ADVICE);
      expect((await api().get(theirs()).set('Authorization', t.auth(otherDoctor)).expect(200)).body.patientAdvice).toBe(ADVICE);

      const own = await api().get(mine).set('Authorization', t.auth(patient)).expect(200);
      expect(own.body.patientAdvice).toBe(ADVICE);
      expect(own.body).not.toHaveProperty('clinicalNotes');
    });

    it('is null until written', async () => {
      expect((await api().get(mine).set('Authorization', t.auth(patient)).expect(200)).body.patientAdvice).toBeNull();
    });

    it('a patient cannot write it, not even blank', async () => {
      for (const patientAdvice of ['mine', '', null]) {
        const res = await api().patch(mine).set('Authorization', t.auth(patient)).send({ version: 0, patientAdvice }).expect(403);
        expect(res.body.code).toBe('FORBIDDEN_ROLE');
      }
      expect(await t.connection.collection('medicalProfiles').countDocuments({})).toBe(0);
      // Their own other fields still save
      await api().patch(mine).set('Authorization', t.auth(patient)).send({ version: 0, heightCm: 170 }).expect(200);
    });

    it('blank or null clears it', async () => {
      await api().patch(theirs()).set('Authorization', t.auth(doctor)).send({ version: 0, patientAdvice: ADVICE }).expect(200);
      const blank = await api().patch(theirs()).set('Authorization', t.auth(doctor)).send({ version: 1, patientAdvice: '   ' }).expect(200);
      expect(blank.body.patientAdvice).toBeNull();
      await api().patch(theirs()).set('Authorization', t.auth(doctor)).send({ version: 2, patientAdvice: ADVICE }).expect(200);
      const cleared = await api().patch(theirs()).set('Authorization', t.auth(doctor)).send({ version: 3, patientAdvice: null }).expect(200);
      expect(cleared.body.patientAdvice).toBeNull();
    });

    it('up to 2000 characters, and audited', async () => {
      await api().patch(theirs()).set('Authorization', t.auth(doctor)).send({ version: 0, patientAdvice: 'x'.repeat(2001) }).expect(400);
      await api().patch(theirs()).set('Authorization', t.auth(doctor)).send({ version: 0, patientAdvice: ADVICE }).expect(200);
      const audit = await t.connection.collection('auditLogs').findOne({ action: 'MEDICAL_PROFILE_UPDATED' });
      expect(audit).toMatchObject({ actorRole: 'DOCTOR', after: { patientAdvice: ADVICE } });
    });
  });

  describe('advice history (issue #29)', () => {
    const history = (as: TestUser, path = `${theirs()}/advice-history`) => api().get(path).set('Authorization', t.auth(as));
    const write = (version: number, patientAdvice: string | null, as: TestUser = doctor) =>
      api().patch(theirs()).set('Authorization', t.auth(as)).send({ version, patientAdvice }).expect(200);

    it('keeps every save, newest first, for doctors and the patient, including a clear', async () => {
      await write(0, 'Walk 10 minutes.');
      await write(1, 'Walk 20 minutes.', otherDoctor);
      await write(2, null);

      const res = await history(doctor).expect(200);
      expect(res.body.items).toEqual([
        { advice: null, at: expect.stringMatching(/\+05:30$/), by: { name: 'Dr Meera Nair' } },
        { advice: 'Walk 20 minutes.', at: expect.any(String), by: { name: 'Dr Other' } },
        { advice: 'Walk 10 minutes.', at: expect.any(String), by: { name: 'Dr Meera Nair' } },
      ]);
      const own = await history(patient, `${mine}/advice-history`).expect(200);
      expect(own.body).toEqual(res.body);
    });

    it('only advice saves count; other edits and unchanged re-sends add nothing', async () => {
      await write(0, 'Walk 10 minutes.');
      await api().patch(theirs()).set('Authorization', t.auth(doctor)).send({ version: 1, heightCm: 170 }).expect(200);
      await write(2, 'Walk 10 minutes.');
      expect((await history(doctor).expect(200)).body.items).toHaveLength(1);
    });

    it('advice saved before history was kept is the first entry, with no name', async () => {
      await t.connection.collection('medicalProfiles').insertOne({
        patientId: new Types.ObjectId(patient.id),
        patientAdvice: 'Old advice.',
        version: 1,
        updatedBy: { id: new Types.ObjectId(doctor.id), role: 'DOCTOR' },
        createdAt: new Date('2026-11-20T05:00:00Z'),
        updatedAt: new Date('2026-11-20T05:00:00Z'),
      });
      expect((await history(patient, `${mine}/advice-history`).expect(200)).body.items).toEqual([
        { advice: 'Old advice.', at: '2026-11-20T10:30:00+05:30', by: null },
      ]);

      await write(1, 'New advice.');
      expect((await history(doctor).expect(200)).body.items).toEqual([
        { advice: 'New advice.', at: expect.any(String), by: { name: 'Dr Meera Nair' } },
        { advice: 'Old advice.', at: '2026-11-20T10:30:00+05:30', by: null },
      ]);
    });

    it('empty before any advice; a doctor read is audited; patients see only their own', async () => {
      expect((await history(doctor).expect(200)).body).toEqual({ items: [] });
      expect(await t.connection.collection('auditLogs').countDocuments({ action: 'MEDICAL_PROFILE_VIEWED' })).toBe(1);
      await history(patient).expect(403);
      await history(admin).expect(403);
    });
  });

  it('is empty with version 0 before the first save', async () => {
    const res = await api().get(mine).set('Authorization', t.auth(patient)).expect(200);
    expect(res.body).toMatchObject({ patientId: patient.id, dateOfBirth: null, comorbidities: null, version: 0, updatedBy: null });
  });

  it('the patient saves it; version goes 0 -> 1 -> 2', async () => {
    const first = await api()
      .patch(mine)
      .set('Authorization', t.auth(patient))
      .send({
        version: 0,
        dateOfBirth: '1962-04-18',
        sex: 'MALE',
        heightCm: 172,
        bloodGroup: 'B+',
        comorbidities: [' Type 2 diabetes '],
        emergencyContact: { name: 'Sunita Iyer', relation: 'Wife', phone: '+919812345678' },
      })
      .expect(200);
    expect(first.body).toMatchObject({
      version: 1,
      dateOfBirth: '1962-04-18',
      comorbidities: ['Type 2 diabetes'],
      emergencyContact: { name: 'Sunita Iyer', relation: 'Wife', phone: '+919812345678' },
      updatedBy: { id: patient.id, role: 'PATIENT' },
    });
    expect(first.body.updatedAt).toMatch(/\+05:30$/);

    const second = await api().patch(mine).set('Authorization', t.auth(patient)).send({ version: 1, heightCm: null }).expect(200);
    expect(second.body).toMatchObject({ version: 2, heightCm: null, sex: 'MALE' });

    const audits = await t.connection.collection('auditLogs').find({ action: 'MEDICAL_PROFILE_UPDATED' }).sort({ at: 1 }).toArray();
    expect(audits).toHaveLength(2);
    expect(audits[1]).toMatchObject({ before: { heightCm: 172 }, after: { heightCm: null } });
    expect(String(audits[1].patientId)).toBe(patient.id);
  });

  it('409 CONCURRENT_UPDATE when the version is stale', async () => {
    await api().patch(mine).set('Authorization', t.auth(patient)).send({ version: 0, sex: 'MALE' }).expect(200);
    const res = await api().patch(mine).set('Authorization', t.auth(patient)).send({ version: 0, sex: 'OTHER' }).expect(409);
    expect(res.body.code).toBe('CONCURRENT_UPDATE');
    await api().patch(theirs()).set('Authorization', t.auth(doctor)).send({ version: 5, sex: 'OTHER' }).expect(409);
  });

  it('re-sending unchanged values keeps the version and writes no audit', async () => {
    await api().patch(mine).set('Authorization', t.auth(patient)).send({ version: 0, allergies: ['Penicillin'] }).expect(200);
    const res = await api().patch(mine).set('Authorization', t.auth(patient)).send({ version: 1, allergies: ['Penicillin'] }).expect(200);
    expect(res.body.version).toBe(1);
    expect(await t.connection.collection('auditLogs').countDocuments({ action: 'MEDICAL_PROFILE_UPDATED' })).toBe(1);
  });

  it('a linked doctor reads (audited) and edits it', async () => {
    await api().patch(mine).set('Authorization', t.auth(patient)).send({ version: 0, diagnosis: 'Colorectal cancer' }).expect(200);

    const read = await api().get(theirs()).set('Authorization', t.auth(doctor)).expect(200);
    expect(read.body.diagnosis).toBe('Colorectal cancer');
    const viewed = await t.connection.collection('auditLogs').findOne({ action: 'MEDICAL_PROFILE_VIEWED' });
    expect(viewed).toMatchObject({ actorRole: 'DOCTOR', resourceId: patient.id });

    const edit = await api()
      .patch(theirs())
      .set('Authorization', t.auth(doctor))
      .send({ version: 1, plannedSurgery: 'Right hemicolectomy', plannedSurgeryDate: '2026-11-20' })
      .expect(200);
    expect(edit.body).toMatchObject({ version: 2, updatedBy: { id: doctor.id, role: 'DOCTOR' } });
  });

  it('a doctor sets the programme dates; they come back on the next read', async () => {
    const edit = await api()
      .patch(theirs())
      .set('Authorization', t.auth(doctor))
      .send({ version: 0, programmeStartDate: '2026-10-23', programmeLengthDays: 28 })
      .expect(200);
    expect(edit.body).toMatchObject({ version: 1, programmeStartDate: '2026-10-23', programmeLengthDays: 28 });

    const read = await api().get(mine).set('Authorization', t.auth(patient)).expect(200);
    expect(read.body).toMatchObject({ programmeStartDate: '2026-10-23', programmeLengthDays: 28 });
  });

  describe('doctor onboarding', () => {
    // The patient's own today (seeded patients are in Asia/Kolkata).
    const today = () => DateTime.now().setZone('Asia/Kolkata').startOf('day');
    const iso = (d: DateTime) => d.toISODate()!;

    it('a doctor saves the onboarding fields; BMI, age and days to surgery are worked out', async () => {
      const res = await api()
        .patch(theirs())
        .set('Authorization', t.auth(doctor))
        .send({
          version: 0,
          dateOfBirth: iso(today().minus({ years: 64, days: 1 })),
          sex: 'MALE',
          heightCm: 172,
          onboardingWeightKg: 68.5,
          chemotherapy: true,
          radiotherapy: false,
          lastChemoDate: iso(today().minus({ days: 20 })),
          chemoSchedule: ' FOLFOX, every 2 weeks ',
          anaemia: false,
          medications: ['Metformin 500 mg twice daily'],
          conditions: ['HTN', 'DM', 'OTHER'],
          otherConditions: 'Hypothyroidism',
          plannedSurgeryDate: iso(today().plus({ days: 10 })),
        })
        .expect(200);

      expect(res.body).toMatchObject({
        version: 1,
        onboardingWeightKg: 68.5,
        chemotherapy: true,
        radiotherapy: false,
        chemoSchedule: 'FOLFOX, every 2 weeks',
        anaemia: false,
        conditions: ['HTN', 'DM', 'OTHER'],
        otherConditions: 'Hypothyroidism',
        age: 64,
        bmi: 23.2,
        daysToSurgery: 10,
        updatedBy: { id: doctor.id, role: 'DOCTOR' },
      });

      // The patient sees the same on their own read.
      const mineRead = await api().get(mine).set('Authorization', t.auth(patient)).expect(200);
      expect(mineRead.body).toMatchObject({ age: 64, bmi: 23.2, daysToSurgery: 10, chemotherapy: true });

      const audit = await t.connection.collection('auditLogs').findOne({ action: 'MEDICAL_PROFILE_UPDATED' });
      expect(audit?.after).toMatchObject({ onboardingWeightKg: 68.5, conditions: ['HTN', 'DM', 'OTHER'] });
    });

    it('calculated values are null until their inputs are set, and follow later changes', async () => {
      const empty = await api().get(theirs()).set('Authorization', t.auth(doctor)).expect(200);
      expect(empty.body).toMatchObject({ age: null, bmi: null, daysToSurgery: null });

      await api()
        .patch(theirs())
        .set('Authorization', t.auth(doctor))
        .send({ version: 0, heightCm: 175, onboardingWeightKg: 70, plannedSurgeryDate: iso(today().minus({ days: 3 })) })
        .expect(200);
      const cleared = await api()
        .patch(theirs())
        .set('Authorization', t.auth(doctor))
        .send({ version: 1, onboardingWeightKg: null })
        .expect(200);
      expect(cleared.body).toMatchObject({ bmi: null, daysToSurgery: -3 });
    });

    it('calculated values cannot be written', async () => {
      const res = await api().patch(theirs()).set('Authorization', t.auth(doctor)).send({ version: 0, bmi: 22 }).expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
    });

    it('the patient list shows each patient\'s surgery date and days to surgery', async () => {
      const noProfile = await t.seed({ role: 'PATIENT', name: 'Anil Kumar', doctorIds: [doctor.id] });
      await api()
        .patch(theirs())
        .set('Authorization', t.auth(doctor))
        .send({ version: 0, plannedSurgeryDate: iso(today().plus({ days: 14 })) })
        .expect(200);

      const list = await api().get('/api/v1/patients').set('Authorization', t.auth(doctor)).expect(200);
      const byId = new Map(list.body.data.map((p: { id: string }) => [p.id, p]));
      expect(byId.get(patient.id)).toMatchObject({ plannedSurgeryDate: iso(today().plus({ days: 14 })), daysToSurgery: 14 });
      expect(byId.get(noProfile.id)).toMatchObject({ plannedSurgeryDate: null, daysToSurgery: null });

      const one = await api().get(`/api/v1/patients/${patient.id}`).set('Authorization', t.auth(doctor)).expect(200);
      expect(one.body).toMatchObject({ daysToSurgery: 14 });
    });

    it('400 for a last chemo date in the future', async () => {
      const res = await api()
        .patch(theirs())
        .set('Authorization', t.auth(doctor))
        .send({ version: 0, lastChemoDate: iso(today().plus({ days: 1 })) })
        .expect(400);
      expect(res.body.details[0]).toMatchObject({ field: 'lastChemoDate', code: 'OUT_OF_RANGE' });
    });
  });

  it('any doctor may read and edit it, linked or not; an admin and the patient get 403 on the doctor route', async () => {
    await api().get(theirs()).set('Authorization', t.auth(otherDoctor)).expect(200);
    await api().patch(theirs()).set('Authorization', t.auth(otherDoctor)).send({ version: 0, sex: 'MALE' }).expect(200);
    expect(await t.connection.collection('auditLogs').countDocuments({ action: 'MEDICAL_PROFILE_VIEWED' })).toBe(1);
    await api().get(theirs()).set('Authorization', t.auth(admin)).expect(403);
    await api().get(theirs()).set('Authorization', t.auth(patient)).expect(403);
    await api().get('/api/v1/patients/6700aa01e4b0f1a2b3c4d999/medical-profile').set('Authorization', t.auth(otherDoctor)).expect(404);
  });

  it('admins and doctors cannot use the /me route', async () => {
    await api().get(mine).set('Authorization', t.auth(admin)).expect(403);
    await api().get(mine).set('Authorization', t.auth(doctor)).expect(403);
  });

  it('a failed audit write fails the doctor read with 500, returning no data', async () => {
    const spy = jest
      .spyOn(t.connection.models.AuditLog, 'create')
      .mockRejectedValueOnce(new Error('audit store down') as never);
    const res = await api().get(theirs()).set('Authorization', t.auth(doctor)).expect(500);
    expect(res.body).toMatchObject({ code: 'INTERNAL', message: 'Unexpected server error' });
    expect(res.body).not.toHaveProperty('diagnosis');
    spy.mockRestore();
  });

  describe('validation', () => {
    const bad: [string, Record<string, unknown>][] = [
      ['missing version', { sex: 'MALE' }],
      ['future birth date', { version: 0, dateOfBirth: '2999-01-01' }],
      ['impossible date', { version: 0, dateOfBirth: '1990-02-30' }],
      ['age over 120', { version: 0, dateOfBirth: '1850-01-01' }],
      ['unknown sex', { version: 0, sex: 'M' }],
      ['height out of range', { version: 0, heightCm: 20 }],
      ['unknown blood group', { version: 0, bloodGroup: 'C+' }],
      ['too many allergies', { version: 0, allergies: Array.from({ length: 21 }, (_, i) => `a${i}`) }],
      ['bad emergency phone', { version: 0, emergencyContact: { name: 'S', relation: 'Wife', phone: '123' } }],
      ['unknown field', { version: 0, weightKg: 70 }],
      ['diagnosis too long', { version: 0, diagnosis: 'x'.repeat(501) }],
      ['impossible programme start', { version: 0, programmeStartDate: '2026-02-30' }],
      ['programme of 0 days', { version: 0, programmeLengthDays: 0 }],
      ['programme over a year', { version: 0, programmeLengthDays: 366 }],
      ['programme length not whole', { version: 0, programmeLengthDays: 7.5 }],
      ['onboarding weight too low', { version: 0, onboardingWeightKg: 10 }],
      ['onboarding weight too high', { version: 0, onboardingWeightKg: 300 }],
      ['onboarding weight not a number', { version: 0, onboardingWeightKg: '70' }],
      ['chemotherapy not yes/no', { version: 0, chemotherapy: 'yes' }],
      ['anaemia not yes/no', { version: 0, anaemia: 1 }],
      ['impossible last chemo date', { version: 0, lastChemoDate: '2026-02-30' }],
      ['chemo schedule too long', { version: 0, chemoSchedule: 'x'.repeat(501) }],
      ['unknown condition', { version: 0, conditions: ['ASTHMA'] }],
      ['condition twice', { version: 0, conditions: ['HTN', 'HTN'] }],
      ['conditions not a list', { version: 0, conditions: 'HTN' }],
      ['other conditions too long', { version: 0, otherConditions: 'x'.repeat(201) }],
    ];

    it.each(bad)('400 for %s', async (_label, body) => {
      const res = await api().patch(mine).set('Authorization', t.auth(patient)).send(body).expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.details.length).toBeGreaterThan(0);
    });
  });
});
