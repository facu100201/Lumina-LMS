/**
 * LUMINA LMS — API TESTS: teacher views
 *
 *   GET /api/teacher/courses           the teacher's own courses (every status) with
 *                                      enrolled_count and avg_progress. Admins must
 *                                      pass ?teacher_id (400 without, 404 if not a
 *                                      teacher); a teacher passing another id → 403.
 *   GET /api/courses/:id/students      enrolled students with their progress; owner
 *                                      or admin only (403), drafts you can't see 404.
 *
 * Definitions checked here: every enrolled student counts, active or not; a
 * student with no progress row counts as 0; progress rows without an enrollment
 * (left the course, or legacy data) don't count; avg_progress is rounded to one
 * decimal and is null when nobody is enrolled.
 *
 * Counts and averages are compared with what is actually stored, read straight
 * from the test DB (tests/helpers/db.js) — and that stored data is itself
 * checked against the values this spec wrote, so a bug can't hide in both.
 */
const { test, expect } = require('@playwright/test');
const { PASSWORD, SEED_ADMIN, loginAs, createUser, createCourse } = require('./helpers/api');
const { withDb, storedEnrollments } = require('./helpers/db');

// ── Expected values from the stored rows ─────────────────────────────────────
function statsFromDb(courseId) {
  const rows = storedEnrollments(courseId);
  const n = rows.length;
  const sum = rows.reduce((acc, r) => acc + (r.pct ?? 0), 0);
  return { enrolled_count: n, avg_progress: n ? Math.round((sum / n) * 10) / 10 : null };
}

// ── Shared classroom, built once per worker through the API ──────────────────
let admin, teacher, otherTeacher, s1, s2, s3, s4;
let A, B, C, D; // courses owned by `teacher`
const all = [];

test.beforeAll(async ({}, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  admin = await loginAs(baseURL, SEED_ADMIN);
  teacher      = await createUser(baseURL, admin, 'teacher');
  otherTeacher = await createUser(baseURL, admin, 'teacher');
  [s1, s2, s3, s4] = [
    await createUser(baseURL, admin, 'student'), await createUser(baseURL, admin, 'student'),
    await createUser(baseURL, admin, 'student'), await createUser(baseURL, admin, 'student'),
  ];
  all.push(admin, teacher.ctx, otherTeacher.ctx, s1.ctx, s2.ctx, s3.ctx, s4.ctx);

  const enroll   = async (s, c) => expect((await s.ctx.post(`/api/enroll/${c.id}`)).status()).toBe(200);
  const progress = async (s, c, pct) => expect((await s.ctx.patch(`/api/progress/${c.id}`, { data: { pct } })).status()).toBe(200);

  A = await createCourse(teacher.ctx, { status: 'published' });
  B = await createCourse(teacher.ctx, { status: 'published' });
  C = await createCourse(teacher.ctx, { status: 'draft' });
  D = await createCourse(teacher.ctx, { status: 'published' });

  // A: 30, 45 and one student without any progress row (counts as 0) → 25
  for (const s of [s1, s2, s3]) await enroll(s, A);
  await progress(s1, A, 30);
  await progress(s2, A, 45);
  // s4 joins A, records 90, then leaves (enrollment and progress deleted)…
  await enroll(s4, A);
  await progress(s4, A, 90);
  expect((await s4.ctx.delete(`/api/enroll/${A.id}`)).status()).toBe(200);
  // …and a legacy progress row without enrollment appears (as the old bug left them).
  withDb(db => db.prepare('INSERT INTO progress (user_id, course_id, pct) VALUES (?, ?, 100)').run(s4.id, A.id),
         { readonly: false });

  // B: 10, 20, 40 → 23.333… → 23.3
  for (const s of [s1, s2, s3]) await enroll(s, B);
  await progress(s1, B, 10);
  await progress(s2, B, 20);
  await progress(s3, B, 40);

  // D: one student at 60, then archived — the enrollment is kept
  await enroll(s1, D);
  await progress(s1, D, 60);
  expect((await teacher.ctx.patch(`/api/courses/${D.id}`, { data: { status: 'archived' } })).status()).toBe(200);

  // s2 is deactivated: still enrolled, still counts.
  expect((await admin.patch(`/api/users/${s2.id}`, { data: { status: 'inactive' } })).status()).toBe(200);
});

test.afterAll(async () => {
  for (const ctx of all) await ctx.dispose();
});

// The values this spec wrote, to check the stored data against.
const WRITTEN = () => ({
  [A.id]: { enrolled_count: 3, avg_progress: 25 },
  [B.id]: { enrolled_count: 3, avg_progress: 23.3 },
  [C.id]: { enrolled_count: 0, avg_progress: null },
  [D.id]: { enrolled_count: 1, avg_progress: 60 },
});

const teacherCourses = async (ctx, query = '') => ctx.get(`/api/teacher/courses${query}`);

// ─────────────────────────────────────────────────────────────────────────────
test.describe('GET /api/teacher/courses', () => {

  test('stored data matches what the spec wrote (guards the checks below)', () => {
    for (const [id, expected] of Object.entries(WRITTEN())) {
      expect(statsFromDb(Number(id)), `course ${id}`).toEqual(expected);
    }
    // The legacy row really is stored, so ignoring it is actually tested.
    const legacy = withDb(db => db.prepare('SELECT pct FROM progress WHERE user_id = ? AND course_id = ?').get(s4.id, A.id));
    expect(legacy).toEqual({ pct: 100 });
  });

  test('teacher gets exactly their own courses, every status, with stored counts and averages', async () => {
    const res = await teacherCourses(teacher.ctx);
    expect(res.status()).toBe(200);
    const rows = await res.json();

    expect(rows.map(r => r.id)).toEqual([A.id, B.id, C.id, D.id]);
    expect(rows.map(r => r.status)).toEqual(['published', 'published', 'draft', 'archived']);
    for (const r of rows) {
      expect({ enrolled_count: r.enrolled_count, avg_progress: r.avg_progress }, `course ${r.id}`)
        .toEqual(statsFromDb(r.id));
      expect(r.title).toBeTruthy();
    }
  });

  test('seed teacher: every course matches the stored seed data', async ({ baseURL }) => {
    const profesor = await loginAs(baseURL, { email: 'profesor@gmail.com', password: PASSWORD });
    try {
      const rows = await (await teacherCourses(profesor)).json();
      const ownedInDb = withDb(db => db.prepare(
        "SELECT c.id FROM courses c JOIN users u ON u.id = c.teacher_id WHERE u.email = 'profesor@gmail.com' ORDER BY c.id"
      ).all().map(r => r.id));

      expect(rows.map(r => r.id)).toEqual(ownedInDb);
      expect(rows.some(r => r.enrolled_count > 0), 'seed has enrollments to average').toBe(true);
      for (const r of rows) {
        expect({ enrolled_count: r.enrolled_count, avg_progress: r.avg_progress }, `course ${r.id}`)
          .toEqual(statsFromDb(r.id));
      }
    } finally {
      await profesor.dispose();
    }
  });

  test('admin passes ?teacher_id and gets the same result as the teacher', async () => {
    const asTeacher = await (await teacherCourses(teacher.ctx)).json();
    const asAdmin   = await teacherCourses(admin, `?teacher_id=${teacher.id}`);
    expect(asAdmin.status()).toBe(200);
    expect(await asAdmin.json()).toEqual(asTeacher);
  });

  test('admin: missing teacher_id → 400, malformed → 400, not a teacher → 404', async () => {
    expect((await teacherCourses(admin)).status()).toBe(400);
    expect((await teacherCourses(admin, '?teacher_id=abc')).status()).toBe(400);
    expect((await teacherCourses(admin, `?teacher_id=${s1.id}`)).status()).toBe(404);
    expect((await teacherCourses(admin, '?teacher_id=999999')).status()).toBe(404);
  });

  test("teacher: own teacher_id is fine, someone else's → 403; other teacher sees none of these", async () => {
    expect((await teacherCourses(teacher.ctx, `?teacher_id=${teacher.id}`)).status()).toBe(200);
    expect((await teacherCourses(teacher.ctx, `?teacher_id=${otherTeacher.id}`)).status()).toBe(403);
    expect((await teacherCourses(otherTeacher.ctx, `?teacher_id=${teacher.id}`)).status()).toBe(403);

    const theirs = await (await teacherCourses(otherTeacher.ctx)).json();
    expect(theirs).toEqual([]);
  });

  test('students → 403', async () => {
    expect((await teacherCourses(s1.ctx)).status()).toBe(403);
    expect((await teacherCourses(s1.ctx, `?teacher_id=${teacher.id}`)).status()).toBe(403);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
test.describe('GET /api/courses/:id/students', () => {
  const students = (ctx, id) => ctx.get(`/api/courses/${id}/students`);

  test('owner sees every enrolled student with their stored progress', async () => {
    const res = await students(teacher.ctx, A.id);
    expect(res.status()).toBe(200);
    const rows = await res.json();

    // Exactly the enrolled students (s4 left; its legacy progress row is ignored).
    const stored = storedEnrollments(A.id);
    expect(rows.map(r => r.id).sort((a, b) => a - b)).toEqual(stored.map(r => r.user_id));
    for (const r of rows) {
      const pct = stored.find(x => x.user_id === r.id).pct;
      expect(r.progress, `student ${r.id}`).toBe(pct ?? 0);
    }
    // …and those are the values this spec wrote.
    const byId = Object.fromEntries(rows.map(r => [r.id, r]));
    expect(byId[s1.id]).toMatchObject({ progress: 30, status: 'active', email: s1.email });
    expect(byId[s2.id]).toMatchObject({ progress: 45, status: 'inactive' });
    expect(byId[s3.id]).toMatchObject({ progress: 0, progress_updated_at: null });
    expect(byId[s4.id]).toBeUndefined();
    for (const r of rows) expect(typeof r.enrolled_at).toBe('string');
  });

  test("the list agrees with the course's enrolled_count and avg_progress", async () => {
    const summary = await (await teacherCourses(teacher.ctx)).json();
    for (const course of [A, B, C, D]) {
      const rows = await (await students(teacher.ctx, course.id)).json();
      const s = summary.find(x => x.id === course.id);
      expect(rows.length, `course ${course.id}`).toBe(s.enrolled_count);
      const avg = rows.length ? Math.round((rows.reduce((a, r) => a + r.progress, 0) / rows.length) * 10) / 10 : null;
      expect(avg, `course ${course.id}`).toBe(s.avg_progress);
    }
  });

  test('archived course keeps its students; draft without students is an empty list', async () => {
    const archived = await (await students(teacher.ctx, D.id)).json();
    expect(archived.map(r => [r.id, r.progress])).toEqual([[s1.id, 60]]);
    const draft = await students(teacher.ctx, C.id);
    expect(draft.status()).toBe(200);
    expect(await draft.json()).toEqual([]);
  });

  test('admin can see any course’s students', async () => {
    const res = await students(admin, B.id);
    expect(res.status()).toBe(200);
    expect((await res.json()).map(r => r.progress).sort((a, b) => a - b)).toEqual([10, 20, 40]);
  });

  test("another teacher: 403 on published/archived, 404 on a draft they can't see", async () => {
    expect((await students(otherTeacher.ctx, A.id)).status()).toBe(403);
    expect((await students(otherTeacher.ctx, D.id)).status()).toBe(403);
    expect((await students(otherTeacher.ctx, C.id)).status()).toBe(404);
  });

  test('students → 403, even one enrolled in the course', async () => {
    expect((await students(s1.ctx, A.id)).status()).toBe(403);
    expect((await students(s3.ctx, B.id)).status()).toBe(403);
  });

  test('missing or malformed course → 404', async () => {
    for (const id of ['999999', 'abc', '1.0']) {
      expect((await students(admin, id)).status(), id).toBe(404);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
test.describe('GET /api/stats uses the same average', () => {

  // Over every enrollment in the DB, same rules as statsFromDb().
  function globalAvgFromDb() {
    const rows = withDb(db => db.prepare(`
      SELECT p.pct FROM enrollments e
      LEFT JOIN progress p ON p.user_id = e.user_id AND p.course_id = e.course_id
    `).all());
    const sum = rows.reduce((acc, r) => acc + (r.pct ?? 0), 0);
    return rows.length ? Math.round((sum / rows.length) * 10) / 10 : null;
  }

  test('avgProgress matches the stored enrollments (legacy rows ignored, missing progress = 0)', async () => {
    // Other workers enroll concurrently: compare only against a DB snapshot that
    // didn't change around the API call, retrying until one is stable.
    await expect(async () => {
      const before = globalAvgFromDb();
      const body = await (await admin.get('/api/stats')).json();
      const after = globalAvgFromDb();
      expect(before).toBe(after);
      expect(body.avgProgress).toBe(before);
    }).toPass({ timeout: 10_000 });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
test.describe('Teachers who own courses cannot be deleted or change role (409)', () => {

  test('delete / demote / promote → 409 while they own courses; deactivating is allowed', async ({ baseURL }) => {
    const t = await createUser(baseURL, admin, 'teacher');
    all.push(t.ctx);
    const draft    = await createCourse(t.ctx, { status: 'draft' });
    const archived = await createCourse(t.ctx, { status: 'archived' });

    const attempts = [
      ['delete',             () => admin.delete(`/api/users/${t.id}`)],
      ['demote to student',  () => admin.patch(`/api/users/${t.id}`, { data: { role: 'student' } })],
      ['promote to admin',   () => admin.patch(`/api/users/${t.id}`, { data: { role: 'admin' } })],
      ['role + rename',      () => admin.patch(`/api/users/${t.id}`, { data: { role: 'student', name: 'No debería' } })],
    ];
    for (const [label, call] of attempts) {
      const res = await call();
      expect(res.status(), label).toBe(409);
      expect((await res.json()).error, label).toMatch(/2 curso/);
    }
    const me = (await (await admin.get('/api/users')).json()).find(u => u.id === t.id);
    expect(me).toMatchObject({ role: 'teacher', status: 'active', name: 'Spec teacher' });
    for (const c of [draft, archived]) {
      expect((await (await admin.get(`/api/courses/${c.id}`)).json()).teacher_id).toBe(t.id);
    }

    // Same-role updates and deactivation are fine: the courses keep their owner.
    expect((await admin.patch(`/api/users/${t.id}`, { data: { role: 'teacher', name: 'Renamed Teacher' } })).status()).toBe(200);
    expect((await admin.patch(`/api/users/${t.id}`, { data: { status: 'inactive' } })).status()).toBe(200);
    expect((await (await admin.get(`/api/courses/${draft.id}`)).json()).teacher_id).toBe(t.id);
  });

  test('after an admin reassigns every course, the teacher can be deleted', async ({ baseURL }) => {
    const t    = await createUser(baseURL, admin, 'teacher');
    const heir = await createUser(baseURL, admin, 'teacher');
    all.push(t.ctx, heir.ctx);
    const c1 = await createCourse(t.ctx, { status: 'published' });
    const c2 = await createCourse(t.ctx, { status: 'draft' });

    expect((await admin.patch(`/api/courses/${c1.id}`, { data: { teacher_id: heir.id } })).status()).toBe(200);
    const stillOne = await admin.delete(`/api/users/${t.id}`);
    expect(stillOne.status()).toBe(409);
    expect((await stillOne.json()).error).toMatch(/1 curso/);

    expect((await admin.patch(`/api/courses/${c2.id}`, { data: { teacher_id: heir.id } })).status()).toBe(200);
    expect((await admin.delete(`/api/users/${t.id}`)).status()).toBe(200);

    const owners = withDb(db => db.prepare('SELECT teacher_id FROM courses WHERE id IN (?, ?)').all(c1.id, c2.id));
    expect(owners).toEqual([{ teacher_id: heir.id }, { teacher_id: heir.id }]);
  });

  test('a teacher without courses can be demoted or deleted', async ({ baseURL }) => {
    const t1 = await createUser(baseURL, admin, 'teacher');
    const t2 = await createUser(baseURL, admin, 'teacher');
    all.push(t1.ctx, t2.ctx);
    expect((await admin.patch(`/api/users/${t1.id}`, { data: { role: 'student' } })).status()).toBe(200);
    expect((await admin.delete(`/api/users/${t2.id}`)).status()).toBe(200);
  });

  test('no course in the DB is left without an owning teacher', () => {
    const orphans = withDb(db => db.prepare(`
      SELECT c.id FROM courses c LEFT JOIN users u ON u.id = c.teacher_id
      WHERE c.teacher_id IS NULL OR u.role IS NOT 'teacher'
    `).all());
    expect(orphans).toEqual([]);
  });
});
