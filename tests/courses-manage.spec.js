/**
 * LUMINA LMS — API TESTS: course management (POST/PATCH /api/courses)
 *
 * Contract:
 *   POST  /api/courses      teachers and admins (students 403). A teacher's course
 *                           is always their own (teacher_id of someone else → 403);
 *                           an admin must name an active teacher (400 otherwise):
 *                           no unowned courses. Always created as draft.
 *                           Invalid fields → 400.
 *   PATCH /api/courses/:id  owner teacher or admin. Order: role 403 → missing, or
 *                           a draft you can't see, 404 → not owner 403 → invalid
 *                           fields 400 → status change not allowed 409.
 *   Lifecycle               draft → published → archived, forward only (else 409);
 *                           admins (not teachers) may also reopen archived → published.
 *   Visibility              draft: only its teacher and admins (404 for everyone
 *                           else, in GET /api/courses/:id and the list).
 *                           archived: enrollments and progress are kept.
 *
 * Every test creates its own teachers/students/courses through the API.
 */
const { test, expect } = require('@playwright/test');
const { PASSWORD, SEED_ADMIN, loginAs, createUser, createCourse } = require('./helpers/api');

let admin;
let owned; // APIRequestContexts to dispose

test.beforeEach(async ({ baseURL }) => {
  admin = await loginAs(baseURL, SEED_ADMIN);
  owned = [];
});

test.afterEach(async () => {
  for (const ctx of owned) await ctx.dispose();
  await admin.dispose();
});

async function user(baseURL, role) {
  const u = await createUser(baseURL, admin, role);
  owned.push(u.ctx);
  return u;
}

const listIds = async ctx => (await (await ctx.get('/api/courses')).json()).map(c => c.id);
const getCourse = (ctx, id) => ctx.get(`/api/courses/${id}`);

// ─────────────────────────────────────────────────────────────────────────────
test.describe('Create: POST /api/courses', () => {

  test('teacher creates a draft they own, with defaults', async ({ baseURL }) => {
    const t = await user(baseURL, 'teacher');
    const res = await t.ctx.post('/api/courses', { data: { title: '  Álgebra I  ' } });
    expect(res.status()).toBe(201);
    const c = await res.json();
    expect(c).toMatchObject({
      title: 'Álgebra I', status: 'draft', teacher_id: t.id, teacher_name: 'Spec teacher',
      category: 'General', level: 'Principiante', duration_h: 0, price: 0, description: null,
    });
    expect(typeof c.id).toBe('number');
    expect((await getCourse(t.ctx, c.id)).status()).toBe(200);
  });

  test('all fields, numbers as JSON or as form text', async ({ baseURL }) => {
    const t = await user(baseURL, 'teacher');
    const json = await t.ctx.post('/api/courses', { data: {
      title: 'Redes', description: 'TCP/IP', category: 'Tecnología', level: 'Avanzado', duration_h: 40, price: 299,
    } });
    expect(json.status()).toBe(201);
    expect(await json.json()).toMatchObject({ description: 'TCP/IP', category: 'Tecnología', level: 'Avanzado', duration_h: 40, price: 299 });

    const form = await t.ctx.post('/api/courses', { form: { title: 'Redes II', duration_h: '12', price: '0' } });
    expect(form.status()).toBe(201);
    expect(await form.json()).toMatchObject({ duration_h: 12, price: 0 });
  });

  test('invalid fields → 400, nothing created', async ({ baseURL }) => {
    const t = await user(baseURL, 'teacher');
    // Only this teacher's courses: other workers publish courses concurrently.
    const ownCount = async () => (await (await t.ctx.get('/api/courses')).json()).filter(c => c.teacher_id === t.id).length;
    expect(await ownCount()).toBe(0);
    const invalid = [
      ['missing title',      {}],
      ['short title',        { title: 'ab' }],
      ['blank title',        { title: '    ' }],
      ['title not a string', { title: 12345 }],
      ['unknown level',      { title: 'Valid', level: 'Experto' }],
      ['negative price',     { title: 'Valid', price: -1 }],
      ['fractional hours',   { title: 'Valid', duration_h: 12.5 }],
      ['hours as "12.5"',    { title: 'Valid', duration_h: '12.5' }],
      ['short category',     { title: 'Valid', category: 'x' }],
      ['bogus status',       { title: 'Valid', status: 'bogus' }],
      ['created published',  { title: 'Valid', status: 'published' }],
      ['created archived',   { title: 'Valid', status: 'archived' }],
    ];
    for (const [label, data] of invalid) {
      const res = await t.ctx.post('/api/courses', { data });
      expect(res.status(), label).toBe(400);
      expect(await res.json(), label).toHaveProperty('error');
    }
    expect(await ownCount()).toBe(0);
  });

  test('students cannot create courses (403)', async ({ baseURL }) => {
    const s = await user(baseURL, 'student');
    expect((await s.ctx.post('/api/courses', { data: { title: 'Nope' } })).status()).toBe(403);
  });

  test('teacher cannot create a course for another teacher (403); naming themselves is fine', async ({ baseURL }) => {
    const t1 = await user(baseURL, 'teacher');
    const t2 = await user(baseURL, 'teacher');
    expect((await t1.ctx.post('/api/courses', { data: { title: 'Para otro', teacher_id: t2.id } })).status()).toBe(403);

    const own = await t1.ctx.post('/api/courses', { data: { title: 'Propio', teacher_id: t1.id } });
    expect(own.status()).toBe(201);
    expect((await own.json()).teacher_id).toBe(t1.id);
  });

  test('admin must create for an active teacher; no teacher, inactive teacher or non-teacher → 400', async ({ baseURL }) => {
    const t        = await user(baseURL, 'teacher');
    const inactive = await user(baseURL, 'teacher');
    const s        = await user(baseURL, 'student');
    expect((await admin.patch(`/api/users/${inactive.id}`, { data: { status: 'inactive' } })).status()).toBe(200);

    const forTeacher = await admin.post('/api/courses', { data: { title: 'Asignado', teacher_id: t.id } });
    expect(forTeacher.status()).toBe(201);
    const c = await forTeacher.json();
    expect(c).toMatchObject({ teacher_id: t.id, status: 'draft' });
    // …and that teacher now owns it.
    expect((await t.ctx.patch(`/api/courses/${c.id}`, { data: { price: 10 } })).status()).toBe(200);

    const refused = [
      ['no teacher_id',    { title: 'Sin profesor' }],
      ['null teacher_id',  { title: 'Sin profesor', teacher_id: null }],
      ['inactive teacher', { title: 'Inactivo', teacher_id: inactive.id }],
      ['student',          { title: 'Estudiante', teacher_id: s.id }],
      ['admin (self)',     { title: 'Admin', teacher_id: (await (await admin.get('/auth/check')).json()).user.id }],
      ['missing user',     { title: 'Nadie', teacher_id: 999999 }],
      ['malformed',        { title: 'Mal', teacher_id: 'abc' }],
    ];
    for (const [label, data] of refused) {
      expect((await admin.post('/api/courses', { data })).status(), label).toBe(400);
    }
    // Nothing got created for any of them.
    const titles = (await (await admin.get('/api/courses')).json()).map(x => x.title);
    for (const [, data] of refused) expect(titles).not.toContain(data.title);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
test.describe('Draft visibility', () => {

  test('draft is visible only to its teacher and admins', async ({ baseURL }) => {
    const owner = await user(baseURL, 'teacher');
    const other = await user(baseURL, 'teacher');
    const s     = await user(baseURL, 'student');
    const draft = await createCourse(owner.ctx, { status: 'draft' });

    for (const [label, ctx] of [['owner', owner.ctx], ['admin', admin]]) {
      expect((await getCourse(ctx, draft.id)).status(), label).toBe(200);
      expect(await listIds(ctx), label).toContain(draft.id);
    }
    for (const [label, ctx] of [['other teacher', other.ctx], ['student', s.ctx]]) {
      const res = await getCourse(ctx, draft.id);
      expect(res.status(), label).toBe(404);
      expect(await res.json(), label).toEqual({ error: 'Curso no encontrado' }); // same as a missing course
      expect(await listIds(ctx), label).not.toContain(draft.id);
    }
  });

  test('publishing makes it visible and open for enrollment', async ({ baseURL }) => {
    const owner = await user(baseURL, 'teacher');
    const s     = await user(baseURL, 'student');
    const draft = await createCourse(owner.ctx, { status: 'draft' });
    expect((await s.ctx.post(`/api/enroll/${draft.id}`)).status()).toBe(404);

    expect((await owner.ctx.patch(`/api/courses/${draft.id}`, { data: { status: 'published' } })).status()).toBe(200);

    expect((await getCourse(s.ctx, draft.id)).status()).toBe(200);
    expect(await listIds(s.ctx)).toContain(draft.id);
    expect((await s.ctx.post(`/api/enroll/${draft.id}`)).status()).toBe(200);
  });

  test('GET /api/courses/:id: malformed and missing ids → 404', async () => {
    for (const id of ['999999', 'abc', '1.0']) {
      expect((await getCourse(admin, id)).status(), id).toBe(404);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
test.describe('Edit: PATCH /api/courses/:id', () => {

  test('owner can edit their course; changes persist', async ({ baseURL }) => {
    const t = await user(baseURL, 'teacher');
    const c = await createCourse(t.ctx, { status: 'published' });

    const res = await t.ctx.patch(`/api/courses/${c.id}`, { data: { title: 'Renombrado', price: '150', level: 'Intermedio', description: null } });
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ id: c.id, title: 'Renombrado', price: 150, level: 'Intermedio', description: null, status: 'published' });
    expect(await (await getCourse(t.ctx, c.id)).json()).toMatchObject({ title: 'Renombrado', price: 150 });
  });

  test("another teacher: 403 on a published/archived course, 404 on a draft they can't see", async ({ baseURL }) => {
    const owner = await user(baseURL, 'teacher');
    const other = await user(baseURL, 'teacher');
    const published = await createCourse(owner.ctx, { status: 'published' });
    const archived  = await createCourse(owner.ctx, { status: 'archived' });
    const draft     = await createCourse(owner.ctx, { status: 'draft' });

    expect((await other.ctx.patch(`/api/courses/${published.id}`, { data: { title: 'Hijacked' } })).status()).toBe(403);
    expect((await other.ctx.patch(`/api/courses/${archived.id}`,  { data: { title: 'Hijacked' } })).status()).toBe(403);
    expect((await other.ctx.patch(`/api/courses/${draft.id}`,     { data: { title: 'Hijacked' } })).status()).toBe(404);

    for (const c of [published, archived, draft]) {
      expect((await (await getCourse(owner.ctx, c.id)).json()).title).toBe(c.title);
    }
  });

  test('seed teacher cannot edit seed courses of another teacher (403)', async ({ baseURL }) => {
    // Course 1 belongs to carlos@usb.edu; profesor@gmail.com is a different teacher.
    const profesor = await loginAs(baseURL, { email: 'profesor@gmail.com', password: PASSWORD });
    owned.push(profesor);
    expect((await profesor.patch('/api/courses/1', { data: { title: 'Hijacked' } })).status()).toBe(403);
  });

  test('students cannot edit (403), even for a missing course', async ({ baseURL }) => {
    const s = await user(baseURL, 'student');
    expect((await s.ctx.patch('/api/courses/1', { data: { title: 'Nope' } })).status()).toBe(403);
    expect((await s.ctx.patch('/api/courses/999999', { data: { title: 'Nope' } })).status()).toBe(403);
  });

  test('admin can edit any course, including drafts', async ({ baseURL }) => {
    const t = await user(baseURL, 'teacher');
    const draft = await createCourse(t.ctx, { status: 'draft' });
    const res = await admin.patch(`/api/courses/${draft.id}`, { data: { title: 'Editado por admin' } });
    expect(res.status()).toBe(200);
    expect((await res.json()).title).toBe('Editado por admin');
  });

  test('ownership: teacher cannot hand a course to someone else; admin can reassign', async ({ baseURL }) => {
    const t1 = await user(baseURL, 'teacher');
    const t2 = await user(baseURL, 'teacher');
    const c  = await createCourse(t1.ctx, { status: 'published' });

    expect((await t1.ctx.patch(`/api/courses/${c.id}`, { data: { teacher_id: t2.id } })).status()).toBe(403);

    const reassign = await admin.patch(`/api/courses/${c.id}`, { data: { teacher_id: t2.id } });
    expect(reassign.status()).toBe(200);
    expect((await reassign.json()).teacher_id).toBe(t2.id);

    expect((await t1.ctx.patch(`/api/courses/${c.id}`, { data: { price: 1 } })).status()).toBe(403);
    expect((await t2.ctx.patch(`/api/courses/${c.id}`, { data: { price: 1 } })).status()).toBe(200);
  });

  test('admin cannot reassign to an inactive teacher or a non-teacher (400)', async ({ baseURL }) => {
    const t        = await user(baseURL, 'teacher');
    const inactive = await user(baseURL, 'teacher');
    const s        = await user(baseURL, 'student');
    expect((await admin.patch(`/api/users/${inactive.id}`, { data: { status: 'inactive' } })).status()).toBe(200);
    const c = await createCourse(t.ctx, { status: 'published' });

    for (const [label, teacher_id] of [['inactive teacher', inactive.id], ['student', s.id], ['null', null]]) {
      expect((await admin.patch(`/api/courses/${c.id}`, { data: { teacher_id } })).status(), label).toBe(400);
    }
    expect((await (await getCourse(admin, c.id)).json()).teacher_id).toBe(t.id);
  });

  test('invalid or empty updates → 400, course unchanged', async ({ baseURL }) => {
    const t = await user(baseURL, 'teacher');
    const c = await createCourse(t.ctx, { status: 'draft', price: 50 });
    const invalid = [
      ['empty body',          {}],
      ['only unknown fields', { foo: 'bar', id: 1 }],
      ['short title',         { title: 'x' }],
      ['bad level',           { level: 'Experto' }],
      ['negative price',      { price: -5 }],
      ['bogus status',        { status: 'deleted' }],
      ['valid + invalid',     { title: 'Bien', price: 'gratis' }],
    ];
    for (const [label, data] of invalid) {
      expect((await t.ctx.patch(`/api/courses/${c.id}`, { data })).status(), label).toBe(400);
    }
    expect(await (await getCourse(t.ctx, c.id)).json()).toMatchObject({ title: c.title, price: 50, status: 'draft' });
  });

  test('missing or malformed course id → 404', async () => {
    for (const id of ['999999', 'abc']) {
      expect((await admin.patch(`/api/courses/${id}`, { data: { title: 'Whatever' } })).status(), id).toBe(404);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
test.describe('Lifecycle: draft → published → archived', () => {

  test('teacher: forward steps work; skipping or going back → 409; same status is a no-op', async ({ baseURL }) => {
    const t = await user(baseURL, 'teacher');
    const c = await createCourse(t.ctx, { status: 'draft' });
    const setStatus = status => t.ctx.patch(`/api/courses/${c.id}`, { data: { status } });

    expect((await setStatus('archived')).status(), 'draft → archived (skip)').toBe(409);
    expect((await setStatus('draft')).status(), 'draft → draft').toBe(200);
    expect((await setStatus('published')).status(), 'draft → published').toBe(200);
    expect((await setStatus('draft')).status(), 'published → draft').toBe(409);
    expect((await setStatus('archived')).status(), 'published → archived').toBe(200);
    expect((await setStatus('published')).status(), 'archived → published').toBe(409);
    expect((await setStatus('draft')).status(), 'archived → draft').toBe(409);

    expect((await (await getCourse(t.ctx, c.id)).json()).status).toBe('archived');
  });

  test('admin can reopen archived → published; other backward moves stay 409 for admins too', async ({ baseURL }) => {
    const t  = await user(baseURL, 'teacher');
    const s  = await user(baseURL, 'student');
    const c  = await createCourse(t.ctx, { status: 'published' });
    expect((await s.ctx.post(`/api/enroll/${c.id}`)).status()).toBe(200);
    expect((await s.ctx.patch(`/api/progress/${c.id}`, { data: { pct: 35 } })).status()).toBe(200);
    const setStatus = (ctx, status) => ctx.patch(`/api/courses/${c.id}`, { data: { status } });

    expect((await setStatus(t.ctx, 'archived')).status()).toBe(200);
    const teacherTry = await setStatus(t.ctx, 'published');
    expect(teacherTry.status(), 'teacher cannot reopen').toBe(409);
    expect((await teacherTry.json()).error).toMatch(/administrador/);

    expect((await setStatus(admin, 'draft')).status(), 'archived → draft').toBe(409);
    expect((await setStatus(admin, 'published')).status(), 'admin reopens').toBe(200);
    expect((await setStatus(admin, 'draft')).status(), 'published → draft').toBe(409);

    // Reopened with the enrollment and progress intact, and open for progress again.
    const row = (await (await s.ctx.get('/api/courses')).json()).find(x => x.id === c.id);
    expect(row).toMatchObject({ status: 'published', enrolled: 1, progress: 35 });
    expect((await s.ctx.patch(`/api/progress/${c.id}`, { data: { pct: 50 } })).status()).toBe(200);
  });

  test('a rejected status change does not apply the other fields either', async ({ baseURL }) => {
    const t = await user(baseURL, 'teacher');
    const c = await createCourse(t.ctx, { status: 'published' });
    expect((await t.ctx.patch(`/api/courses/${c.id}`, { data: { status: 'draft', title: 'No debería' } })).status()).toBe(409);
    expect((await (await getCourse(t.ctx, c.id)).json()).title).toBe(c.title);
  });

  test('archiving keeps enrollments and progress; the course stays visible to enrolled students', async ({ baseURL }) => {
    const t  = await user(baseURL, 'teacher');
    const s1 = await user(baseURL, 'student');
    const s2 = await user(baseURL, 'student'); // not enrolled
    const c  = await createCourse(t.ctx, { status: 'published' });
    expect((await s1.ctx.post(`/api/enroll/${c.id}`)).status()).toBe(200);
    expect((await s1.ctx.patch(`/api/progress/${c.id}`, { data: { pct: 60 } })).status()).toBe(200);

    expect((await t.ctx.patch(`/api/courses/${c.id}`, { data: { status: 'archived' } })).status()).toBe(200);

    const row = (await (await s1.ctx.get('/api/courses')).json()).find(x => x.id === c.id);
    expect(row).toMatchObject({ status: 'archived', enrolled: 1, progress: 60 });
    expect((await getCourse(s1.ctx, c.id)).status()).toBe(200);

    // Closed for changes (see courses-api.spec.js): no enroll / leave / progress.
    expect((await s2.ctx.post(`/api/enroll/${c.id}`)).status()).toBe(404);
    expect((await s1.ctx.delete(`/api/enroll/${c.id}`)).status()).toBe(404);
    // Out of the catalogue for students who weren't enrolled, but still readable.
    expect(await listIds(s2.ctx)).not.toContain(c.id);
    expect((await getCourse(s2.ctx, c.id)).status()).toBe(200);
    // Its teacher still lists it.
    expect(await listIds(t.ctx)).toContain(c.id);
  });
});
