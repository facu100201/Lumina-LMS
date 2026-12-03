// ==================== //
// PANEL DE PROFESOR (html/docente.html)
// ==================== //
// Cursos del profesor con inscritos y progreso medio (GET /api/teacher/courses),
// crear borradores (POST /api/courses), publicar/archivar (PATCH /api/courses/:id)
// y ver los estudiantes de un curso (GET /api/courses/:id/students).
// Todo lo que viene de la API se escapa: títulos, nombres y emails son de usuarios.
(function () {
    const STATUS = {
        draft:     { label: 'Borrador',  badge: 'badge-draft' },
        published: { label: 'Publicado', badge: 'badge-good' },
        archived:  { label: 'Archivado', badge: 'badge-archived' }
    };
    const CATEGORY_STYLE = {
        'Tecnología': ['indigo', 'code'],
        'Ciencias':   ['sky', 'flask'],
        'Diseño':     ['amber', 'palette'],
        'Negocios':   ['emerald', 'chart-line'],
        'Idiomas':    ['sky', 'language']
    };

    let courses = [];
    let selectedCourseId = null;
    const rowErrors = {};          // courseId → mensaje de error de la API
    const $ = id => document.getElementById(id);

    function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, ch => (
            { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
        ));
    }

    class ApiError extends Error {
        constructor(message, status) { super(message); this.status = status; }
    }

    async function api(method, url, data) {
        let res;
        try {
            res = await fetch(url, {
                method,
                credentials: 'include',
                headers: data ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
                body: data ? JSON.stringify(data) : undefined
            });
        } catch (_) {
            throw new ApiError('No se pudo conectar con el servidor. Intenta nuevamente.', 0);
        }
        const body = await res.json().catch(() => null);
        if (res.status === 401) {
            window.location.href = '/html/login.html';
            throw new ApiError((body && body.error) || 'Sesión no válida', 401);
        }
        if (!res.ok) throw new ApiError((body && body.error) || `Error ${res.status}`, res.status);
        return body;
    }

    const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    const fmtAvg = avg => (avg === null ? '—' : `${avg}%`);

    // ── Carga ────────────────────────────────────────────────────
    async function loadUser() {
        const data = await (await fetch('/auth/check', { credentials: 'include' })).json();
        if (!data.authenticated) {
            window.location.href = '/html/login.html';
            throw new ApiError('Sesión no válida', 401);
        }
        // El nombre de la barra lateral (.user-info) lo pinta auth-guard.js.
        const name = data.user.name || data.user.email;
        const setText = (id, value) => { const el = $(id); if (el) el.textContent = value; };
        setText('userAvatar', name.charAt(0).toUpperCase());
        setText('welcome', `Bienvenido de nuevo, ${name}`);
    }

    async function loadCourses() {
        courses = await api('GET', '/api/teacher/courses');
        render();
    }

    // ── Pintado ──────────────────────────────────────────────────
    function render() {
        renderKpis();
        renderCourseList();
        renderProgress();
    }

    function renderKpis() {
        const published = courses.filter(c => c.status === 'published');
        const drafts    = courses.filter(c => c.status === 'draft');
        const archived  = courses.filter(c => c.status === 'archived');
        const enrollments = courses.reduce((sum, c) => sum + c.enrolled_count, 0);
        const withStudents = courses.filter(c => c.enrolled_count > 0).length;

        $('kpiPublished').textContent = published.length;
        $('kpiPublishedSub').textContent = plural(archived.length, 'archivado', 'archivados');
        $('kpiDrafts').textContent = drafts.length;
        $('kpiDraftsSub').textContent = 'pendientes de publicar';
        $('kpiEnrollments').textContent = enrollments;
        $('kpiEnrollmentsSub').textContent = `en ${plural(withStudents, 'curso', 'cursos')}`;
        $('kpiHours').textContent = `${published.reduce((sum, c) => sum + c.duration_h, 0)}h`;
    }

    function renderCourseList() {
        const box = $('teacherCourses');
        if (courses.length === 0) {
            box.innerHTML = '<div class="panel-empty">Aún no tienes cursos. Usa «Crear Curso» para empezar un borrador.</div>';
            return;
        }
        box.innerHTML = courses.map(c => {
            const [color, icon] = CATEGORY_STYLE[c.category] || ['indigo', 'book'];
            const st = STATUS[c.status] || STATUS.draft;
            const students = c.enrolled_count
                ? `${plural(c.enrolled_count, 'estudiante', 'estudiantes')} &bull; Promedio ${fmtAvg(c.avg_progress)}`
                : 'Sin estudiantes';
            const action = c.status === 'draft'
                ? '<button class="row-btn primary" data-do="publish">Publicar</button>'
                : c.status === 'published'
                    ? '<button class="row-btn warn" data-do="archive">Archivar</button>'
                    : '';
            const err = rowErrors[c.id];
            return `
                <div class="course-row${c.id === selectedCourseId ? ' selected' : ''}" data-course-id="${c.id}">
                    <div class="course-thumb ${color}"><i class="fas fa-${icon}"></i></div>
                    <div class="course-body">
                        <div class="course-name">${escapeHtml(c.title)}</div>
                        <div class="course-meta">${students} &bull; ${c.duration_h} h &bull; ${escapeHtml(c.level)}</div>
                        <div class="course-row-error" role="alert" ${err ? '' : 'hidden'}>${escapeHtml(err || '')}</div>
                    </div>
                    <span class="course-badge ${st.badge}">${st.label}</span>
                    <div class="course-actions">
                        ${action}
                        <button class="row-btn" data-do="students">Estudiantes</button>
                    </div>
                </div>`;
        }).join('');

        box.querySelectorAll('[data-do]').forEach(btn => {
            const id = Number(btn.closest('.course-row').dataset.courseId);
            const course = courses.find(c => c.id === id);
            btn.addEventListener('click', () => {
                if (btn.dataset.do === 'publish')  changeStatus(course, 'published', btn);
                if (btn.dataset.do === 'archive')  changeStatus(course, 'archived', btn);
                if (btn.dataset.do === 'students') showStudents(course);
            });
        });
    }

    function renderProgress() {
        const box = $('courseProgress');
        const withStudents = courses.filter(c => c.enrolled_count > 0);
        if (withStudents.length === 0) {
            box.innerHTML = '<div class="panel-empty">Todavía no hay estudiantes inscritos en tus cursos.</div>';
            return;
        }
        box.innerHTML = withStudents.map(c => `
            <div class="prog-item" data-course-id="${c.id}">
                <div class="prog-head">
                    <span class="prog-name">${escapeHtml(c.title)}</span>
                    <span class="prog-pct">${fmtAvg(c.avg_progress)}</span>
                </div>
                <div class="prog-track"><div class="prog-fill${c.status === 'archived' ? ' am' : ''}" style="width:${c.avg_progress || 0}%"></div></div>
            </div>`).join('');
    }

    // ── Acciones ─────────────────────────────────────────────────
    function notice(message, isError = false) {
        const box = $('teacherNotice');
        box.textContent = message;
        box.hidden = !message;
        box.classList.toggle('is-error', isError);
        box.setAttribute('role', isError ? 'alert' : 'status');
    }

    async function changeStatus(course, status, btn) {
        const question = status === 'published'
            ? `¿Publicar "${course.title}"? Será visible para los estudiantes y no podrás volver a borrador.`
            : `¿Archivar "${course.title}"? Los estudiantes conservan su inscripción y progreso, pero no podrán avanzar ni inscribirse nuevos.`;
        if (!window.confirm(question)) return;

        btn.closest('.course-actions').querySelectorAll('button').forEach(b => { b.disabled = true; });
        delete rowErrors[course.id];
        notice('');
        let error = null;
        try {
            await api('PATCH', `/api/courses/${course.id}`, { status });
            notice(`"${course.title}" ${status === 'published' ? 'publicado' : 'archivado'}.`);
        } catch (err) {
            if (err.status === 401) return;
            error = err;
            rowErrors[course.id] = err.message;
        }
        await loadCourses().catch(showLoadError);
        // Si el curso ya no está en la lista (p. ej. lo reasignaron), el error va arriba.
        if (error && !courses.some(c => c.id === course.id)) {
            notice(`${course.title}: ${error.message}`, true);
        }
    }

    async function showStudents(course) {
        selectedCourseId = course.id;
        renderCourseList();
        $('studentsTitle').textContent = `Estudiantes — ${course.title}`;
        const box = $('studentList');
        box.innerHTML = '<div class="panel-empty" role="status">Cargando estudiantes…</div>';
        let students;
        try {
            students = await api('GET', `/api/courses/${course.id}/students`);
        } catch (err) {
            if (err.status === 401) return;
            box.innerHTML = `<div class="course-row-error" role="alert" style="margin:14px 20px;">${escapeHtml(err.message)}</div>`;
            return;
        }
        if (selectedCourseId !== course.id) return; // otro curso elegido mientras cargaba
        $('studentsTitle').textContent = `Estudiantes — ${course.title} (${students.length})`;
        if (students.length === 0) {
            box.innerHTML = '<div class="panel-empty">Aún no hay estudiantes inscritos en este curso.</div>';
            return;
        }
        box.innerHTML = students.map(s => {
            const dot = s.progress === 100 ? 'dot-emerald' : s.progress > 0 ? 'dot-indigo' : 'dot-amber';
            return `
                <div class="activity-item student-row" data-student-id="${s.id}">
                    <div class="act-dot ${dot}"></div>
                    <div class="act-body">
                        <div class="act-text"><strong>${escapeHtml(s.name)}</strong> · ${escapeHtml(s.email)}${s.status === 'inactive' ? '<span class="student-tag">Inactivo</span>' : ''}</div>
                        <div class="prog-track" style="margin:6px 0 4px;"><div class="prog-fill" style="width:${s.progress}%"></div></div>
                        <div class="act-time">Progreso <span class="student-progress">${s.progress}%</span> · inscrito el ${escapeHtml((s.enrolled_at || '').slice(0, 10))}</div>
                    </div>
                </div>`;
        }).join('');
    }

    // ── Crear borrador ───────────────────────────────────────────
    function toggleCreateForm(show) {
        const panel = $('createCoursePanel');
        panel.hidden = !show;
        $('createCourseError').hidden = true;
        if (show) panel.querySelector('[name=title]').focus();
    }

    async function submitCreateForm(e) {
        e.preventDefault();
        const form = e.currentTarget;
        const fields = Object.fromEntries(new FormData(form).entries());
        // Solo se envían los campos con valor; la API valida y responde con el error.
        const data = {};
        for (const [k, v] of Object.entries(fields)) {
            if (String(v).trim() !== '') data[k] = v;
        }
        const errBox = $('createCourseError');
        errBox.hidden = true;
        $('createCourseSubmit').disabled = true;
        try {
            const course = await api('POST', '/api/courses', data);
            form.reset();
            toggleCreateForm(false);
            notice(`Borrador "${course.title}" creado.`);
            await loadCourses();
        } catch (err) {
            if (err.status !== 401) {
                errBox.textContent = err.message;
                errBox.hidden = false;
            }
        } finally {
            $('createCourseSubmit').disabled = false;
        }
    }

    function showLoadError(err) {
        if (err.status === 401) return;
        $('teacherCourses').innerHTML =
            `<div class="course-row-error" role="alert" style="margin:14px 20px;">No se pudieron cargar tus cursos: ${escapeHtml(err.message)}</div>`;
    }

    document.addEventListener('DOMContentLoaded', async () => {
        $('createCourseTile').addEventListener('click', (e) => {
            e.preventDefault();
            toggleCreateForm($('createCoursePanel').hidden);
        });
        $('createCourseCancel').addEventListener('click', () => toggleCreateForm(false));
        $('createCourseForm').addEventListener('submit', submitCreateForm);

        try {
            await loadUser();
            await loadCourses();
        } catch (err) {
            showLoadError(err);
        }
    });
})();
