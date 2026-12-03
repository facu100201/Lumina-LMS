/**
 * LUMINA LMS — API TESTS: enrollment and progress
 *
 * Each test creates its own fresh student via the admin API, so it never
 * mutates the shared seed users (estudiante@, etc.) that other spec files rely
 * on while running in parallel workers. Draft/archived courses are created
 * through the course API (see courses-manage.spec.js for that API's own specs).
 *
 * Contract:
 *   POST   /api/enroll/:id    students only (403); course missing/unpublished → 404;
 *                             already enrolled → 409
 *   DELETE /api/enroll/:id    students only (403); course missing/unpublished → 404;
 *                             not enrolled → 404; also deletes the progress row
 *   PATCH  /api/progress/:id  course missing/unpublished → 404; not enrolled → 403;
 *                             pct must be a whole number 0–100, as a JSON integer
 *                             or a digits-only string ("58"); anything else → 400
 */
const { test, expect, request: pwRequest } = require('@playwright/test');
const { PASSWORD, SEED_ADMIN, loginAs, createUser, createCourse } = require('./helpers/api');

const MISSING_COURSE_ID = 999;

// Shared per worker, only ever used for requests that must be refused.
let teacher;           // { id, email, ctx } — owns the courses below
let draftCourse;
let archivedCourse;
let NOT_FOUND_IDS;     // every way of pointing at a course that isn't published

test.beforeAll(async ({}, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  const admin = await loginAs(baseURL, SEED_ADMIN);
  teacher = await createUser(baseURL, admin, 'teacher');
  await admin.dispose();

  draftCourse    = await createCourse(teacher.ctx, { status: 'draft' });
  archivedCourse = await createCourse(teacher.ctx, { status: 'archived' });
  NOT_FOUND_IDS = [
    ['non-existent',  MISSING_COURSE_ID],
    ['draft',         draftCourse.id],
    ['archived',      archivedCourse.id],
    ['non-numeric',   'abc'],
    ['non-canonical', '1.0'],
  ];
});

test.afterAll(async () => {
  await teacher?.ctx.dispose();
});

// A published course with `student` enrolled at `pct`, then archived by its teacher.
async function archivedWithEnrollment(student, pct = 40) {
  const course = await createCourse(teacher.ctx, { status: 'published' });
  expect((await student.ctx.post(`/api/enroll/${course.id}`)).status()).toBe(200);
  expect((await student.ctx.patch(`/api/progress/${course.id}`, { data: { pct } })).status()).toBe(200);
  expect((await teacher.ctx.patch(`/api/courses/${course.id}`, { data: { status: 'archived' } })).status()).toBe(200);
  return course;
}

async function courseRow(ctx, courseId) {
  const res = await ctx.get('/api/courses');
  expect(res.status()).toBe(200);
  return (await res.json()).find(c => c.id === courseId);
}

async function firstPublishedCourseId(ctx) {
  const res = await ctx.get('/api/courses');
  expect(res.status()).toBe(200);
  const published = (await res.json()).filter(c => c.status === 'published');
  expect(published.length).toBeGreaterThan(0);
  return published[0].id;
}

let admin;
let student;
let others = []; // extra contexts to dispose

test.beforeEach(async ({ baseURL }) => {
  admin   = await loginAs(baseURL, SEED_ADMIN);
  student = await createUser(baseURL, admin, 'student');
});

test.afterEach(async () => {
  for (const ctx of others) await ctx.dispose();
  others = [];
  await student?.ctx.dispose();
  await admin?.dispose();
});

// ─────────────────────────────────────────────────────────────────────────────
test.describe('Enroll: POST /api/enroll/:courseId', () => {

  test('enrolling in a non-existent course returns 404, not 409', async () => {
    // Sanity: the course really doesn't exist.
    expect((await student.ctx.get(`/api/courses/${MISSING_COURSE_ID}`)).status()).toBe(404);

    const res = await student.ctx.post(`/api/enroll/${MISSING_COURSE_ID}`);
    expect(res.status()).toBe(404);
  });

  test('draft, archived and malformed course ids → 404', async () => {
    for (const [label, id] of NOT_FOUND_IDS) {
      expect((await student.ctx.post(`/api/enroll/${id}`)).status(), label).toBe(404);
    }
    // Not listed either, so nothing "enrolled" leaked into the catalogue.
    const ids = (await (await student.ctx.get('/api/courses')).json()).map(c => c.id);
    expect(ids).not.toContain(draftCourse.id);
    expect(ids).not.toContain(archivedCourse.id);
  });

  test('control: enrolling in a real course works, enrolling twice is 409', async () => {
    const courseId = await firstPublishedCourseId(student.ctx);

    const first = await student.ctx.post(`/api/enroll/${courseId}`);
    expect(first.status()).toBe(200);
    expect((await courseRow(student.ctx, courseId)).enrolled).toBe(1);

    const again = await student.ctx.post(`/api/enroll/${courseId}`);
    expect(again.status()).toBe(409);
    expect((await courseRow(student.ctx, courseId)).enrolled).toBe(1);
  });

  test('teachers and admins cannot enroll (403), nothing is created', async () => {
    const courseId = await firstPublishedCourseId(teacher.ctx);

    for (const [label, ctx] of [['teacher', teacher.ctx], ['admin', admin]]) {
      const res = await ctx.post(`/api/enroll/${courseId}`);
      expect(res.status(), label).toBe(403);
      expect((await courseRow(ctx, courseId)).enrolled, label).toBe(0);
    }
    // Role is checked before the course lookup.
    expect((await teacher.ctx.post(`/api/enroll/${MISSING_COURSE_ID}`)).status()).toBe(403);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
test.describe('Leave: DELETE /api/enroll/:courseId', () => {

  test('student can leave; progress is removed and re-enrolling starts at 0', async () => {
    const courseId = await firstPublishedCourseId(student.ctx);
    expect((await student.ctx.post(`/api/enroll/${courseId}`)).status()).toBe(200);
    expect((await student.ctx.patch(`/api/progress/${courseId}`, { data: { pct: 60 } })).status()).toBe(200);

    const res = await student.ctx.delete(`/api/enroll/${courseId}`);
    expect(res.status()).toBe(200);
    expect(await courseRow(student.ctx, courseId)).toMatchObject({ enrolled: 0, progress: 0 });

    // No longer enrolled → can't record progress, can't leave again.
    expect((await student.ctx.patch(`/api/progress/${courseId}`, { data: { pct: 70 } })).status()).toBe(403);
    expect((await student.ctx.delete(`/api/enroll/${courseId}`)).status()).toBe(404);

    // Can come back, starting from scratch.
    expect((await student.ctx.post(`/api/enroll/${courseId}`)).status()).toBe(200);
    expect(await courseRow(student.ctx, courseId)).toMatchObject({ enrolled: 1, progress: 0 });
  });

  test('leaving a course you are not enrolled in → 404', async () => {
    const courseId = await firstPublishedCourseId(student.ctx);
    expect((await student.ctx.delete(`/api/enroll/${courseId}`)).status()).toBe(404);
  });

  test('draft, archived and malformed course ids → 404', async () => {
    for (const [label, id] of NOT_FOUND_IDS) {
      expect((await student.ctx.delete(`/api/enroll/${id}`)).status(), label).toBe(404);
    }
  });

  test('archived course stays 404 even for an enrolled student', async () => {
    const course = await archivedWithEnrollment(student);
    expect((await student.ctx.delete(`/api/enroll/${course.id}`)).status()).toBe(404);
    expect((await courseRow(student.ctx, course.id)).enrolled).toBe(1); // still enrolled
  });

  test('teachers and admins cannot use it (403)', async () => {
    const courseId = await firstPublishedCourseId(teacher.ctx);
    expect((await teacher.ctx.delete(`/api/enroll/${courseId}`)).status()).toBe(403);
    expect((await admin.delete(`/api/enroll/${courseId}`)).status()).toBe(403);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
test.describe('Progress: PATCH /api/progress/:courseId', () => {

  test('PATCH /api/progress with non-numeric pct returns 400 and leaves progress unchanged', async () => {
    const courseId = await firstPublishedCourseId(student.ctx);
    expect((await student.ctx.post(`/api/enroll/${courseId}`)).status()).toBe(200);

    // Control: a valid update on the same enrolled course succeeds.
    const ok = await student.ctx.patch(`/api/progress/${courseId}`, { data: { pct: 30 } });
    expect(ok.status()).toBe(200);

    const res = await student.ctx.patch(`/api/progress/${courseId}`, { data: { pct: 'abc' } });
    expect(res.status()).toBe(400);
    expect(await res.json()).toHaveProperty('error');

    expect((await courseRow(student.ctx, courseId)).progress).toBe(30);
  });

  test('anything but a whole number 0–100 → 400, progress unchanged', async () => {
    const courseId = await firstPublishedCourseId(student.ctx);
    expect((await student.ctx.post(`/api/enroll/${courseId}`)).status()).toBe(200);
    expect((await student.ctx.patch(`/api/progress/${courseId}`, { data: { pct: 30 } })).status()).toBe(200);

    const invalid = [
      ['-1',          { pct: -1 }],
      ['101',         { pct: 101 }],
      ['999',         { pct: 999 }],
      ['50.5',        { pct: 50.5 }],
      ['"12abc"',     { pct: '12abc' }],
      ['"58.0"',      { pct: '58.0' }],
      ['" 58"',       { pct: ' 58' }],
      ['""',          { pct: '' }],
      ['"-1"',        { pct: '-1' }],
      ['"101"',       { pct: '101' }],
      ['"5e1"',       { pct: '5e1' }],
      ['null',        { pct: null }],
      ['true',        { pct: true }],
      ['[]',          { pct: [] }],
      ['{}',          { pct: {} }],
      ['missing',     {}],
    ];
    for (const [label, data] of invalid) {
      const res = await student.ctx.patch(`/api/progress/${courseId}`, { data });
      expect(res.status(), `pct ${label}`).toBe(400);
    }

    expect((await courseRow(student.ctx, courseId)).progress).toBe(30);
  });

  test('whole-number strings are accepted: JSON "58" and a form-encoded pct=58', async () => {
    const courseId = await firstPublishedCourseId(student.ctx);
    expect((await student.ctx.post(`/api/enroll/${courseId}`)).status()).toBe(200);

    const json = await student.ctx.patch(`/api/progress/${courseId}`, { data: { pct: '58' } });
    expect(json.status()).toBe(200);
    expect((await json.json()).pct).toBe(58); // normalised to a number
    expect((await courseRow(student.ctx, courseId)).progress).toBe(58);

    // What an HTML <form> sends: application/x-www-form-urlencoded
    const form = await student.ctx.patch(`/api/progress/${courseId}`, { form: { pct: '100' } });
    expect(form.status()).toBe(200);
    expect((await courseRow(student.ctx, courseId)).progress).toBe(100);
  });

  test('boundaries 0 and 100 are accepted and stored', async () => {
    const courseId = await firstPublishedCourseId(student.ctx);
    expect((await student.ctx.post(`/api/enroll/${courseId}`)).status()).toBe(200);

    for (const pct of [100, 0]) {
      const res = await student.ctx.patch(`/api/progress/${courseId}`, { data: { pct } });
      expect(res.status()).toBe(200);
      expect((await res.json()).pct).toBe(pct);
      expect((await courseRow(student.ctx, courseId)).progress).toBe(pct);
    }
  });

  test('student cannot set progress on a course they are not enrolled in', async () => {
    const courseId = await firstPublishedCourseId(student.ctx);
    expect((await courseRow(student.ctx, courseId)).enrolled).toBe(0);

    const res = await student.ctx.patch(`/api/progress/${courseId}`, { data: { pct: 40 } });
    expect(res.status()).toBe(403);

    // Nothing was stored.
    expect((await courseRow(student.ctx, courseId)).progress).toBe(0);
  });

  test('draft, archived and malformed course ids → 404', async () => {
    for (const [label, id] of NOT_FOUND_IDS) {
      const res = await student.ctx.patch(`/api/progress/${id}`, { data: { pct: 10 } });
      expect(res.status(), label).toBe(404);
    }
  });

  test('archived course → 404 even for an enrolled student, progress kept', async () => {
    const course = await archivedWithEnrollment(student, 40);
    const res = await student.ctx.patch(`/api/progress/${course.id}`, { data: { pct: 90 } });
    expect(res.status()).toBe(404);
    expect((await courseRow(student.ctx, course.id)).progress).toBe(40);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
test.describe('Session', () => {
  test('deactivating a user invalidates their existing session', async ({ baseURL }) => {
    // Control: session works while active.
    expect((await student.ctx.get('/api/dashboard')).status()).toBe(200);

    const deact = await admin.patch(`/api/users/${student.id}`, { data: { status: 'inactive' } });
    expect(deact.status()).toBe(200);

    // Control: a fresh login is already refused for inactive users.
    const relogin = await pwRequest.newContext({ baseURL });
    others.push(relogin);
    const r = await relogin.post('/auth/login', { data: { email: student.email, password: PASSWORD } });
    expect(r.status()).toBe(401);

    // The session created before deactivation must stop working.
    expect((await student.ctx.get('/api/dashboard')).status()).toBe(401);
  });
});
