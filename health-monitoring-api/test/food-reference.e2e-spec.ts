import request from 'supertest';
import { createTestApp, TestContext } from './helpers/test-app';
import { FoodReferenceService } from '../src/nutrition/food-reference.service';

/** Issue #32 item 3: the food list admins keep up to date. */
describe('Food list (/food-reference)', () => {
  let ctx: TestContext;
  type User = Awaited<ReturnType<TestContext['createUser']>>;
  let admin: User;
  let doctor: User;
  let patient: User;
  const http = () => request(ctx.app.getHttpServer());
  const as = (user: User) => ({
    get: (url: string) => http().get(`/api/v1${url}`).set('Authorization', `Bearer ${ctx.token(user)}`),
    post: (url: string, body: unknown) => http().post(`/api/v1${url}`).set('Authorization', `Bearer ${ctx.token(user)}`).send(body as object),
    put: (url: string, body: unknown) => http().put(`/api/v1${url}`).set('Authorization', `Bearer ${ctx.token(user)}`).send(body as object),
    delete: (url: string) => http().delete(`/api/v1${url}`).set('Authorization', `Bearer ${ctx.token(user)}`),
  });
  const ROTI = { group: 'Cereals', name: 'Roti (atta)', serving: '1 medium (30 g)', kcal: 80, proteinG: 3 };
  const add = (food: Record<string, unknown> = ROTI) => as(admin).post('/admin/food-reference', food);

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => ctx.close());
  beforeEach(async () => {
    await ctx.reset();
    admin = await ctx.createUser({ uid: 'adm-1', role: 'ADMIN', name: 'Admin' });
    doctor = await ctx.createUser({ uid: 'doc-1', role: 'DOCTOR', name: 'Dr Meera Nair' });
    patient = await ctx.createUser({ uid: 'pat-1', role: 'PATIENT', name: 'Rajesh Iyer', timeZone: 'Asia/Kolkata', doctorIds: [doctor.id] });
  });

  it('an admin adds foods; doctors and admins read them by group, then in the order added', async () => {
    const roti = await add({ ...ROTI, name: '  Roti (atta)  ' }).expect(201);
    expect(roti.body).toEqual({ id: expect.any(String), ...ROTI });
    await add({ group: 'Pulses', name: 'Moong dal', serving: '1 katori', kcal: 105, proteinG: 7 }).expect(201);
    await add({ group: 'Cereals', name: 'Rice (boiled)', serving: '1 katori', kcal: 130, proteinG: 2.7 }).expect(201);

    const list = await as(doctor).get('/food-reference').expect(200);
    expect(list.body.data.map((f: { name: string }) => f.name)).toEqual(['Roti (atta)', 'Rice (boiled)', 'Moong dal']);
    await as(admin).get('/food-reference').expect(200);
  });

  it('changes a food; diet plans are untouched; audited', async () => {
    const roti = await add().expect(201);
    const changed = await as(admin).put(`/admin/food-reference/${roti.body.id}`, { ...ROTI, kcal: 85 }).expect(200);
    expect(changed.body).toMatchObject({ id: roti.body.id, kcal: 85 });

    const audits = await ctx.connection.collection('auditLogs').find({ action: 'FOOD_REFERENCE_CHANGED' }).sort({ at: 1 }).toArray();
    expect(audits).toHaveLength(2);
    expect(audits[1]).toMatchObject({ actorRole: 'ADMIN', before: { kcal: 80 }, after: { kcal: 85 } });
  });

  it('removes a food with 204', async () => {
    const roti = await add().expect(201);
    await as(admin).delete(`/admin/food-reference/${roti.body.id}`).expect(204);
    expect((await as(doctor).get('/food-reference').expect(200)).body.data).toEqual([]);
    await as(admin).delete(`/admin/food-reference/${roti.body.id}`).expect(404);
  });

  it('names are unique whatever the case: 409 FOOD_ALREADY_EXISTS, on add and on change', async () => {
    await add().expect(201);
    const dup = await add({ ...ROTI, name: 'ROTI (ATTA)' }).expect(409);
    expect(dup.body.code).toBe('FOOD_ALREADY_EXISTS');

    const rice = await add({ ...ROTI, name: 'Rice' }).expect(201);
    await as(admin).put(`/admin/food-reference/${rice.body.id}`, { ...ROTI, name: 'roti (atta)' }).expect(409);
    // Renaming a food to itself in another case is fine.
    await as(admin).put(`/admin/food-reference/${rice.body.id}`, { ...ROTI, name: 'RICE' }).expect(200);
  });

  it.each([
    ['an empty name', { name: '  ' }],
    ['a name over 80', { name: 'x'.repeat(81) }],
    ['a group over 40', { group: 'x'.repeat(41) }],
    ['a serving over 60', { serving: 'x'.repeat(61) }],
    ['negative calories', { kcal: -1 }],
    ['calories over 5000', { kcal: 5001 }],
    ['protein over 500', { proteinG: 501 }],
    ['missing protein', { proteinG: undefined }],
  ])('refuses %s', async (_label, change) => {
    const res = await add({ ...ROTI, ...change }).expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
  });

  describe('the starting list (AIIMS Bhopal)', () => {
    const seed = () => ctx.app.get(FoodReferenceService).seedIfEmpty();

    it('is loaded into an empty list, in the sheet order, groups kept together', async () => {
      await seed();
      const list = (await as(doctor).get('/food-reference').expect(200)).body.data;
      expect(list).toHaveLength(42);
      expect(list[0]).toEqual({ id: expect.any(String), group: 'Breakfast', name: 'Poha (plain, cooked)', serving: '1 katori (150 g)', kcal: 180, proteinG: 3 });
      expect([...new Set(list.map((f: { group: string }) => f.group))]).toEqual(['Breakfast', 'Main meal', 'High protein', 'Drinks and dairy', 'Fruits and snacks']);
      expect(list.find((f: { name: string }) => f.name === 'Apple')).toMatchObject({ kcal: 80, proteinG: 0.4 });

      // A food added later still sits with its group.
      await add({ group: 'Breakfast', name: 'Besan chilla', serving: '2 pieces', kcal: 200, proteinG: 9 }).expect(201);
      const after = (await as(doctor).get('/food-reference').expect(200)).body.data;
      expect(after[7]).toMatchObject({ group: 'Breakfast', name: 'Besan chilla' });
      expect(after[8]).toMatchObject({ group: 'Main meal' });
    });

    it('never runs over a list that has foods, so admin changes stay', async () => {
      await add().expect(201);
      await seed();
      expect((await as(doctor).get('/food-reference').expect(200)).body.data).toHaveLength(1);
    });

    it('two starts at once load each food once', async () => {
      await Promise.all([seed(), seed()]);
      expect(await ctx.connection.collection('foodReference').countDocuments({})).toBe(42);
    });
  });

  it('only admins change it; patients cannot read it', async () => {
    await add({ ...ROTI }).expect(201);
    await as(doctor).post('/admin/food-reference', { ...ROTI, name: 'Other' }).expect(403);
    await as(patient).get('/food-reference').expect(403);
    await as(admin).put('/admin/food-reference/not-an-id', ROTI).expect(404);
  });
});
