const express = require('express');
const router  = express.Router();
const { getDb } = require('../db/database');
const { loadSessionUser } = require('../lib/session-user');

const EMAIL_RE      = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_ROLES   = ['admin', 'teacher', 'student'];
const VALID_STATUS  = ['active', 'inactive'];

// ── Auth middleware ──────────────────────────────────────────────
// Re-reads the user from the DB on every request (see lib/session-user.js):
// deleted/deactivated → 401 + session destroyed; role changes apply immediately.
const requireAuth = (req, res, next) => {
  loadSessionUser(req, res, user => {
    if (!user) return res.status(401).json({ error: 'Acceso no autorizado' });
    next();
  });
};

const requireRole = (...roles) => (req, res, next) => {
  if (!req.session.user) return res.status(401).json({ error: 'Acceso no autorizado' });
  if (!roles.includes(req.session.user.role)) {
    return res.status(403).json({ error: 'Permiso insuficiente' });
  }
  next();
};

router.use(requireAuth);

// ── Dashboard ────────────────────────────────────────────────────
router.get('/dashboard', (req, res) => {
  const db = getDb();
  const user = req.session.user;

  const pendingTasks = db.prepare(`
    SELECT COUNT(*) AS n FROM enrollments e
    JOIN progress p ON p.user_id = e.user_id AND p.course_id = e.course_id
    WHERE e.user_id = ? AND p.pct < 100
  `).get(user.id)?.n ?? 0;

  const enrolledCourses = db.prepare(
    'SELECT COUNT(*) AS n FROM enrollments WHERE user_id = ?'
  ).get(user.id)?.n ?? 0;

  res.json({
    notices: [
      { type: 'warning', title: 'Recordatorio', message: 'Fecha límite para entrega de proyectos finales: 15 de Diciembre' },
      { type: 'info',    title: 'Nuevo',        message: 'Ya está disponible el calendario de exámenes finales' }
    ],
    stats: {
      pendingTasks,
      enrolledCourses,
      newAnnouncements: 6,
      upcomingExams: 2,
      availableResources: 15
    }
  });
});

// ── Shared parsing ────────────────────────────────────────────────
// Only canonical positive-integer ids; anything else ("abc", "1.0", " 1") → null.
function parseId(raw) {
  return /^[1-9]\d*$/.test(String(raw)) ? Number(raw) : null;
}

// Whole number from a JSON integer or a digits-only string (HTML forms send
// text): 58 and "58" → 58; "58.0", "5e1", " 58", "-1", 58.5, true, null → null.
function parseWholeNumber(value) {
  if (Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^\d{1,9}$/.test(value)) return Number(value);
  return null;
}

// ── Courses ──────────────────────────────────────────────────────
// Lifecycle: draft → published → archived, forward only; admins may also
// reopen archived → published.
//   draft     visible only to its teacher and admins (404 for everyone else)
//   published visible to everyone; open for enrollment and progress
//   archived  still readable; enrollments and progress are kept but frozen
//             (enroll/leave/progress → 404); listed only for its teacher,
//             admins and enrolled students
const COURSE_LEVELS = ['Principiante', 'Intermedio', 'Avanzado'];
const COURSE_STATUS = ['draft', 'published', 'archived'];
const NEXT_STATUS   = { draft: 'published', published: 'archived', archived: null };

// null if `user` may move a course from `from` to `to`, else the 409 message.
// Everyone: forward one step (or no change). Admins only: archived → published.
function statusChangeError(user, from, to) {
  if (to === from || NEXT_STATUS[from] === to) return null;
  if (user.role === 'admin' && from === 'archived' && to === 'published') return null;
  if (from === 'archived' && to === 'published') {
    return 'Solo un administrador puede volver a publicar un curso archivado';
  }
  return NEXT_STATUS[from]
    ? `Un curso en estado ${from} solo puede pasar a ${NEXT_STATUS[from]}`
    : `Un curso en estado ${from} no puede cambiar de estado`;
}

const canManageCourse = (user, course) =>
  user.role === 'admin' || (user.role === 'teacher' && course.teacher_id === user.id);
const canSeeCourse = (user, course) =>
  course.status !== 'draft' || canManageCourse(user, course);

const selectCourse = db => db.prepare(`
  SELECT c.*, u.name AS teacher_name
  FROM courses c LEFT JOIN users u ON u.id = c.teacher_id
  WHERE c.id = ?
`);

// Validates the editable fields present in `body`. Returns { values } with the
// normalised fields to write, or { error } (→ 400). Unknown fields are ignored.
function validateCourseFields(body, { requireTitle }) {
  const v = {};
  const has = k => body[k] !== undefined;

  if (has('title') || requireTitle) {
    if (typeof body.title !== 'string' || body.title.trim().length < 3 || body.title.trim().length > 120) {
      return { error: 'title debe tener entre 3 y 120 caracteres' };
    }
    v.title = body.title.trim();
  }
  if (has('description')) {
    if (body.description !== null && (typeof body.description !== 'string' || body.description.length > 2000)) {
      return { error: 'description debe ser texto de hasta 2000 caracteres' };
    }
    v.description = body.description === null ? null : body.description.trim();
  }
  if (has('category')) {
    if (typeof body.category !== 'string' || body.category.trim().length < 2 || body.category.trim().length > 50) {
      return { error: 'category debe tener entre 2 y 50 caracteres' };
    }
    v.category = body.category.trim();
  }
  if (has('level')) {
    if (!COURSE_LEVELS.includes(body.level)) {
      return { error: `level inválido. Valores permitidos: ${COURSE_LEVELS.join(', ')}` };
    }
    v.level = body.level;
  }
  for (const [field, max] of [['duration_h', 10000], ['price', 1000000]]) {
    if (!has(field)) continue;
    const n = parseWholeNumber(body[field]);
    if (n === null || n < 0 || n > max) return { error: `${field} debe ser un número entero entre 0 y ${max}` };
    v[field] = n;
  }
  if (has('status')) {
    if (!COURSE_STATUS.includes(body.status)) {
      return { error: `status inválido. Valores permitidos: ${COURSE_STATUS.join(', ')}` };
    }
    v.status = body.status;
  }
  return { values: v };
}

// teacher_id in the body: teachers may only name themselves (403 otherwise);
// admins must name an active teacher (400 otherwise). Every course has an owner.
// Returns { teacherId } (undefined = not provided) or { status, error }.
function resolveTeacherId(db, user, body) {
  if (body.teacher_id === undefined) return { teacherId: undefined };
  const id = parseWholeNumber(body.teacher_id);
  if (user.role === 'teacher') {
    return id === user.id
      ? { teacherId: id }
      : { status: 403, error: 'Un profesor solo puede asignarse cursos a sí mismo' };
  }
  const teacher = id && db.prepare(
    "SELECT id FROM users WHERE id = ? AND role = 'teacher' AND status = 'active'"
  ).get(id);
  return teacher ? { teacherId: teacher.id } : { status: 400, error: 'teacher_id debe ser un profesor activo' };
}

// List: published courses for everyone, plus drafts/archived the user manages,
// plus archived courses the user is enrolled in.
router.get('/courses', (req, res) => {
  const db   = getDb();
  const user = req.session.user;

  const rows = db.prepare(`
    SELECT
      c.id, c.title, c.description, c.category, c.level, c.duration_h, c.price,
      c.status, c.teacher_id,
      u.name AS teacher_name,
      COALESCE(p.pct, 0) AS progress,
      CASE WHEN e.id IS NOT NULL THEN 1 ELSE 0 END AS enrolled
    FROM courses c
    LEFT JOIN users u        ON u.id = c.teacher_id
    LEFT JOIN enrollments e  ON e.course_id = c.id AND e.user_id = @uid
    LEFT JOIN progress p     ON p.course_id = c.id AND p.user_id = @uid
    WHERE c.status = 'published'
       OR @isAdmin
       OR (@isTeacher AND c.teacher_id = @uid)
       OR (c.status = 'archived' AND e.id IS NOT NULL)
    ORDER BY c.id
  `).all({ uid: user.id, isAdmin: +(user.role === 'admin'), isTeacher: +(user.role === 'teacher') });

  res.json(rows);
});

// ── Single course ─────────────────────────────────────────────────
router.get('/courses/:id', (req, res) => {
  const id     = parseId(req.params.id);
  const course = id && selectCourse(getDb()).get(id);
  if (!course || !canSeeCourse(req.session.user, course)) {
    return res.status(404).json({ error: 'Curso no encontrado' });
  }
  res.json(course);
});

// ── Create course (teachers: own; admins: for an active teacher) ──
router.post('/courses', requireRole('teacher', 'admin'), (req, res) => {
  const db   = getDb();
  const user = req.session.user;
  const body = req.body || {};

  const owner = resolveTeacherId(db, user, body);
  if (owner.error) return res.status(owner.status).json({ error: owner.error });

  const { values, error } = validateCourseFields(body, { requireTitle: true });
  if (error) return res.status(400).json({ error });
  if (values.status && values.status !== 'draft') {
    return res.status(400).json({ error: 'Los cursos se crean como borrador (status: draft)' });
  }

  if (user.role === 'admin' && owner.teacherId === undefined) {
    return res.status(400).json({ error: 'teacher_id es obligatorio: indica un profesor activo' });
  }
  const teacherId = user.role === 'teacher' ? user.id : owner.teacherId;
  const info = db.prepare(`
    INSERT INTO courses (title, description, teacher_id, category, level, duration_h, price, status)
    VALUES (@title, @description, @teacher_id, @category, @level, @duration_h, @price, 'draft')
  `).run({
    title:       values.title,
    description: values.description ?? null,
    teacher_id:  teacherId,
    category:    values.category ?? 'General',
    level:       values.level ?? 'Principiante',
    duration_h:  values.duration_h ?? 0,
    price:       values.price ?? 0
  });

  res.status(201).json(selectCourse(db).get(info.lastInsertRowid));
});

// ── Edit course (owner teacher or admin) ──────────────────────────
// Order: role 403 → not found / draft not visible 404 → not owner 403
//        → invalid fields 400 → status change not allowed 409.
// For routes behind requireRole('teacher', 'admin'): returns the course if the
// user manages it; otherwise sends 404 (missing, or a draft they can't see) or
// 403 (visible but not theirs) and returns null.
function loadManagedCourse(db, req, res) {
  const user   = req.session.user;
  const id     = parseId(req.params.id);
  const course = id && selectCourse(db).get(id);
  if (!course || !canSeeCourse(user, course)) {
    res.status(404).json({ error: 'Curso no encontrado' });
    return null;
  }
  if (!canManageCourse(user, course)) {
    res.status(403).json({ error: 'Solo el profesor del curso o un administrador pueden gestionarlo' });
    return null;
  }
  return course;
}

router.patch('/courses/:id', requireRole('teacher', 'admin'), (req, res) => {
  const db     = getDb();
  const user   = req.session.user;
  const body   = req.body || {};
  const course = loadManagedCourse(db, req, res);
  if (!course) return;

  const owner = resolveTeacherId(db, user, body);
  if (owner.error) return res.status(owner.status).json({ error: owner.error });

  const { values, error } = validateCourseFields(body, { requireTitle: false });
  if (error) return res.status(400).json({ error });
  if (owner.teacherId !== undefined) values.teacher_id = owner.teacherId;
  if (Object.keys(values).length === 0) return res.status(400).json({ error: 'No hay campos válidos para actualizar' });

  const statusError = values.status && statusChangeError(user, course.status, values.status);
  if (statusError) return res.status(409).json({ error: statusError });

  const sets = Object.keys(values).map(k => `${k} = @${k}`).join(', ');
  db.prepare(`UPDATE courses SET ${sets} WHERE id = @id`).run({ ...values, id: course.id });

  res.json(selectCourse(db).get(course.id));
});

// ── Teacher views ─────────────────────────────────────────────────
// Progress of an enrolled student = their progress row, or 0 if they have none
// yet. Only enrolled students count; progress rows without an enrollment (legacy
// data from before enrollment was enforced) are ignored.
const round1 = n => (n === null ? null : Math.round(n * 10) / 10);

// GET /api/teacher/courses — the teacher's own courses (all statuses) with
// enrolled_count and avg_progress (0–100, 1 decimal; null with no students).
// Admins must pass ?teacher_id=<id> (any teacher, active or not).
router.get('/teacher/courses', requireRole('teacher', 'admin'), (req, res) => {
  const db   = getDb();
  const user = req.session.user;
  const raw  = req.query.teacher_id;

  let teacherId;
  if (user.role === 'teacher') {
    if (raw !== undefined && parseId(raw) !== user.id) {
      return res.status(403).json({ error: 'Solo puedes ver tus propios cursos' });
    }
    teacherId = user.id;
  } else {
    if (raw === undefined) return res.status(400).json({ error: 'teacher_id es obligatorio para administradores' });
    teacherId = parseId(raw);
    if (!teacherId) return res.status(400).json({ error: 'teacher_id inválido' });
    if (!db.prepare("SELECT 1 FROM users WHERE id = ? AND role = 'teacher'").get(teacherId)) {
      return res.status(404).json({ error: 'Profesor no encontrado' });
    }
  }

  const rows = db.prepare(`
    SELECT
      c.id, c.title, c.description, c.category, c.level, c.duration_h, c.price,
      c.status, c.created_at,
      COUNT(e.id) AS enrolled_count,
      AVG(CASE WHEN e.id IS NOT NULL THEN COALESCE(p.pct, 0) END) AS avg_progress
    FROM courses c
    LEFT JOIN enrollments e ON e.course_id = c.id
    LEFT JOIN progress p    ON p.course_id = e.course_id AND p.user_id = e.user_id
    WHERE c.teacher_id = ?
    GROUP BY c.id
    ORDER BY c.id
  `).all(teacherId);

  res.json(rows.map(r => ({ ...r, avg_progress: round1(r.avg_progress) })));
});

// GET /api/courses/:id/students — enrolled students with their progress.
// Owner teacher or admin; same checks as PATCH /api/courses/:id.
router.get('/courses/:id/students', requireRole('teacher', 'admin'), (req, res) => {
  const db     = getDb();
  const course = loadManagedCourse(db, req, res);
  if (!course) return;

  const rows = db.prepare(`
    SELECT
      u.id, u.name, u.email, u.status,
      e.enrolled_at,
      COALESCE(p.pct, 0) AS progress,
      p.updated_at       AS progress_updated_at
    FROM enrollments e
    JOIN users u         ON u.id = e.user_id
    LEFT JOIN progress p ON p.course_id = e.course_id AND p.user_id = e.user_id
    WHERE e.course_id = ?
    ORDER BY u.name COLLATE NOCASE, u.id
  `).all(course.id);

  res.json(rows);
});

// ── Enrollment & progress ─────────────────────────────────────────
// Check order: role (enroll/leave only) → course exists & published (404)
// → enrollment state (409 / 404 / 403) → payload (400).

function findPublishedCourse(db, rawId) {
  const id = parseId(rawId);
  return id && db.prepare("SELECT id FROM courses WHERE id = ? AND status = 'published'").get(id);
}

function isEnrolled(db, userId, courseId) {
  return !!db.prepare('SELECT 1 FROM enrollments WHERE user_id = ? AND course_id = ?').get(userId, courseId);
}

const COURSE_NOT_FOUND = { error: 'Curso no encontrado' };
const NOT_ENROLLED     = { error: 'No estás inscrito en este curso' };

// ── Progress ──────────────────────────────────────────────────────
router.patch('/progress/:courseId', (req, res) => {
  const db     = getDb();
  const user   = req.session.user;
  const course = findPublishedCourse(db, req.params.courseId);
  if (!course) return res.status(404).json(COURSE_NOT_FOUND);
  if (!isEnrolled(db, user.id, course.id)) return res.status(403).json(NOT_ENROLLED);

  // Whole number 0–100, as a JSON integer or digits-only string ("58" from forms).
  const pct = parseWholeNumber(req.body?.pct);
  if (pct === null || pct < 0 || pct > 100) {
    return res.status(400).json({ error: 'pct debe ser un número entero entre 0 y 100' });
  }

  db.transaction(() => {
    db.prepare(`
      INSERT INTO progress (user_id, course_id, pct, updated_at)
      VALUES (?, ?, ?, datetime('now'))
      ON CONFLICT(user_id, course_id) DO UPDATE SET pct = excluded.pct, updated_at = excluded.updated_at
    `).run(user.id, course.id, pct);

    if (pct === 100) {
      db.prepare('INSERT INTO activity_log (user_id, action, detail) VALUES (?, ?, ?)')
        .run(user.id, 'complete', `Completó curso #${course.id}`);
    }
  })();

  res.json({ success: true, pct });
});

// ── Enroll / leave (students only) ────────────────────────────────
router.post('/enroll/:courseId', requireRole('student'), (req, res) => {
  const db     = getDb();
  const user   = req.session.user;
  const course = findPublishedCourse(db, req.params.courseId);
  if (!course) return res.status(404).json(COURSE_NOT_FOUND);
  if (isEnrolled(db, user.id, course.id)) {
    return res.status(409).json({ error: 'Ya estás inscrito en este curso' });
  }

  db.transaction(() => {
    db.prepare('INSERT INTO enrollments (user_id, course_id) VALUES (?, ?)').run(user.id, course.id);
    db.prepare('INSERT INTO activity_log (user_id, action, detail) VALUES (?, ?, ?)')
      .run(user.id, 'enroll', `Inscripción en curso #${course.id}`);
  })();

  res.json({ success: true });
});

// Leaving also deletes the student's progress: re-enrolling starts from 0.
router.delete('/enroll/:courseId', requireRole('student'), (req, res) => {
  const db     = getDb();
  const user   = req.session.user;
  const course = findPublishedCourse(db, req.params.courseId);
  if (!course) return res.status(404).json(COURSE_NOT_FOUND);
  if (!isEnrolled(db, user.id, course.id)) return res.status(404).json(NOT_ENROLLED);

  db.transaction(() => {
    db.prepare('DELETE FROM enrollments WHERE user_id = ? AND course_id = ?').run(user.id, course.id);
    db.prepare('DELETE FROM progress    WHERE user_id = ? AND course_id = ?').run(user.id, course.id);
    db.prepare('INSERT INTO activity_log (user_id, action, detail) VALUES (?, ?, ?)')
      .run(user.id, 'unenroll', `Baja del curso #${course.id}`);
  })();

  res.json({ success: true });
});

// ── Calendar ──────────────────────────────────────────────────────
router.get('/calendar', (_req, res) => {
  res.json([
    { date: '2025-06-15', title: 'Inicio de Clases',      type: 'academic'   },
    { date: '2025-06-20', title: 'Examen Matemáticas',     type: 'exam'       },
    { date: '2025-06-25', title: 'Entrega Proyecto Web',   type: 'assignment' }
  ]);
});

// ── Schedule ──────────────────────────────────────────────────────
router.get('/schedule', (_req, res) => {
  res.json([
    { time: '08:00–09:30', monday: 'Matemáticas',   tuesday: '',             wednesday: 'Matemáticas', thursday: '',             friday: 'Lab Math'     },
    { time: '09:30–11:00', monday: '',              tuesday: 'Programación', wednesday: '',            thursday: 'Programación', friday: 'Programación' }
  ]);
});

// ── Admin: user CRUD ──────────────────────────────────────────────

// Call before deleting, deactivating or demoting `target`. Returns
// { status, error } if the change must be refused, otherwise null.
// The requester is always an active admin (requireAuth + requireRole), so the
// last active admin can only be targeted by themselves; that case gets 409
// (more specific) rather than the generic self-change 400.
function checkAdminRemoval(db, actorId, target) {
  if (target.role !== 'admin' || target.status !== 'active') return null;

  const activeAdmins = db.prepare(
    "SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active'"
  ).get().n;
  if (activeAdmins <= 1) {
    return { status: 409, error: 'No se puede eliminar, desactivar ni degradar al último administrador activo' };
  }
  if (target.id === actorId) {
    return { status: 400, error: 'No puedes eliminar, desactivar ni degradar tu propia cuenta' };
  }
  return null;
}

// A teacher who still owns courses (any status) can't be deleted or change
// role: their courses would be left without a valid owner. Admins reassign
// the courses first (PATCH /api/courses/:id { teacher_id }). Deactivating is
// allowed — the courses keep their owner.
function checkTeacherRemoval(db, target) {
  if (target.role !== 'teacher') return null;
  const n = db.prepare('SELECT COUNT(*) AS n FROM courses WHERE teacher_id = ?').get(target.id).n;
  if (n === 0) return null;
  return {
    status: 409,
    error: `El profesor tiene ${n} curso(s) asignado(s); reasígnalos antes de eliminarlo o cambiar su rol`
  };
}

router.get('/users', requireRole('admin'), (req, res) => {
  const db   = getDb();
  const rows = db.prepare(`
    SELECT id, name, email, role, status, created_at FROM users ORDER BY id
  `).all();
  res.json(rows);
});

router.post('/users', requireRole('admin'), async (req, res) => {
  const { name, email, password, role = 'student' } = req.body;
  if (!name || !email || !password) return res.status(400).json({ error: 'name, email y password son requeridos' });
  if (typeof name !== 'string' || name.trim().length < 2) return res.status(400).json({ error: 'El nombre debe tener al menos 2 caracteres' });
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Formato de email inválido' });
  if (typeof password !== 'string' || password.length < 8) return res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres' });
  if (!VALID_ROLES.includes(role)) return res.status(400).json({ error: `Rol inválido. Valores permitidos: ${VALID_ROLES.join(', ')}` });

  const db   = getDb();
  const hash = await require('bcryptjs').hash(password, 10);
  try {
    const info = db.prepare('INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)').run(name, email.toLowerCase(), hash, role);
    res.status(201).json({ success: true, id: info.lastInsertRowid });
  } catch {
    res.status(409).json({ error: 'El email ya existe' });
  }
});

router.patch('/users/:id', requireRole('admin'), (req, res) => {
  const db = getDb();
  const { name, role, status } = req.body;
  if (role   && !VALID_ROLES.includes(role))     return res.status(400).json({ error: `Rol inválido. Valores permitidos: ${VALID_ROLES.join(', ')}` });
  if (status && !VALID_STATUS.includes(status))  return res.status(400).json({ error: `Estado inválido. Valores permitidos: ${VALID_STATUS.join(', ')}` });
  if (name   && (typeof name !== 'string' || name.trim().length < 2)) return res.status(400).json({ error: 'El nombre debe tener al menos 2 caracteres' });

  const user = db.prepare('SELECT id, role, status FROM users WHERE id = ?').get(req.params.id);
  if (!user) return res.status(404).json({ error: 'Usuario no encontrado' });

  const removesAdmin = (role && role !== 'admin') || status === 'inactive';
  const blocked = (removesAdmin && checkAdminRemoval(db, req.session.user.id, user))
               || (role && role !== user.role && checkTeacherRemoval(db, user));
  if (blocked) return res.status(blocked.status).json({ error: blocked.error });

  if (name)   db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, req.params.id);
  if (role)   db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, req.params.id);
  if (status) db.prepare('UPDATE users SET status = ? WHERE id = ?').run(status, req.params.id);

  res.json({ success: true });
});

router.delete('/users/:id', requireRole('admin'), (req, res) => {
  const db   = getDb();
  const user = db.prepare('SELECT id, role, status FROM users WHERE id = ?').get(req.params.id);
  if (!user) return res.status(404).json({ error: 'Usuario no encontrado' });

  const blocked = checkAdminRemoval(db, req.session.user.id, user) || checkTeacherRemoval(db, user);
  if (blocked) return res.status(blocked.status).json({ error: blocked.error });

  db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  res.json({ success: true });
});

// ── Admin: stats ──────────────────────────────────────────────────
router.get('/stats', requireRole('admin'), (req, res) => {
  const db = getDb();

  const totalUsers       = db.prepare("SELECT COUNT(*) AS n FROM users WHERE status = 'active'").get().n;
  const totalCourses     = db.prepare("SELECT COUNT(*) AS n FROM courses WHERE status = 'published'").get().n;
  const totalEnrollments = db.prepare('SELECT COUNT(*) AS n FROM enrollments').get().n;

  const byRole = db.prepare(`
    SELECT role, COUNT(*) AS n FROM users WHERE status = 'active' GROUP BY role
  `).all().reduce((acc, r) => { acc[r.role] = r.n; return acc; }, {});

  // Same definition as GET /api/teacher/courses, over all enrollments: a student
  // without a progress row counts as 0; progress rows without an enrollment are
  // ignored; 1 decimal; null when there are no enrollments.
  const avgProgress = db.prepare(`
    SELECT AVG(COALESCE(p.pct, 0)) AS avg
    FROM enrollments e
    LEFT JOIN progress p ON p.user_id = e.user_id AND p.course_id = e.course_id
  `).get().avg;

  const recentActivity = db.prepare(`
    SELECT a.action, a.detail, a.created_at, u.name AS user_name
    FROM activity_log a LEFT JOIN users u ON u.id = a.user_id
    ORDER BY a.id DESC LIMIT 10
  `).all();

  res.json({
    totalUsers,
    totalCourses,
    totalEnrollments,
    byRole,
    avgProgress: round1(avgProgress),
    recentActivity
  });
});

// ── Activity log (admin) ──────────────────────────────────────────
router.get('/activity', requireRole('admin'), (req, res) => {
  const db = getDb();
  const rows = db.prepare(`
    SELECT a.id, a.action, a.detail, a.created_at, u.name AS user_name, u.role AS user_role
    FROM activity_log a LEFT JOIN users u ON u.id = a.user_id
    ORDER BY a.id DESC LIMIT 50
  `).all();
  res.json(rows);
});

module.exports = router;
