// Student Courses — "Mis Cursos Activos"
// Lista las inscripciones del usuario (GET /api/courses, enrolled = 1) con su
// progreso real. Incluye cursos archivados: la inscripción y el progreso se conservan.
document.addEventListener('DOMContentLoaded', function() {
    loadStudentCourses();
});

let enrolledCourses = [];

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
}

const CATEGORY_ICONS = {
    'Tecnología': 'code',
    'Ciencias':   'calculator',
    'Diseño':     'palette',
    'Negocios':   'chart-line',
    'Idiomas':    'language'
};

// Color de cabecera + etiqueta según estado del curso y progreso.
function courseState(course) {
    if (course.status === 'archived') return { color: 'secondary', label: 'Archivado' };
    if (course.progress === 100)      return { color: 'success',   label: 'Completado' };
    if (course.progress > 0)          return { color: 'info',      label: 'En Progreso' };
    return { color: 'warning', label: 'Sin empezar' };
}

function showStatus(container, html, role = 'status') {
    container.innerHTML = `<div class="col-12"><div class="card"><div class="card-body text-center py-5" role="${role}">${html}</div></div></div>`;
}

async function loadStudentCourses() {
    const container = document.getElementById('coursesContainer');
    if (!container) return;
    showStatus(container, 'Cargando tus cursos…');

    let rows;
    try {
        const res = await fetch('/api/courses', { credentials: 'include', headers: { Accept: 'application/json' } });
        if (res.status === 401) {
            window.location.href = '/html/login.html';
            return;
        }
        const body = await res.json().catch(() => null);
        if (!res.ok) throw new Error((body && body.error) || `Error ${res.status}`);
        rows = body;
    } catch (error) {
        showStatus(container, `No se pudieron cargar tus cursos: ${escapeHtml(error.message)}`, 'alert');
        return;
    }

    enrolledCourses = rows.filter(c => c.enrolled === 1);

    if (enrolledCourses.length === 0) {
        showStatus(container, `
            <p class="mb-3">Aún no estás inscrito en ningún curso.</p>
            <a href="courses.html" class="btn btn-primary btn-sm"><i class="fas fa-search me-1"></i>Ver catálogo</a>`);
        return;
    }

    container.innerHTML = enrolledCourses.map(course => {
        const { color, label } = courseState(course);
        const icon = CATEGORY_ICONS[course.category] || 'book';
        return `
            <div class="col-lg-4">
                <div class="card h-100 student-course" data-course-id="${course.id}">
                    <div class="card-header bg-${color} text-white">
                        <h5 class="mb-0">
                            <i class="fas fa-${icon} me-2"></i><span class="student-course-title">${escapeHtml(course.title)}</span>
                        </h5>
                    </div>
                    <div class="card-body">
                        <div class="mb-3">
                            <small class="text-muted">Profesor:</small>
                            <p class="mb-1"><strong>${escapeHtml(course.teacher_name || 'Sin profesor asignado')}</strong></p>
                        </div>
                        <div class="progress mb-3" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${course.progress}">
                            <div class="progress-bar bg-${color}" style="width: ${course.progress}%"></div>
                        </div>
                        <div class="d-flex justify-content-between align-items-center mb-3">
                            <span class="text-muted">Progreso: <strong class="student-course-progress">${course.progress}%</strong></span>
                            <span class="badge bg-${color} student-course-state">${label}</span>
                        </div>
                    </div>
                    <div class="card-footer">
                        <div class="d-flex gap-2">
                            <button class="btn btn-primary btn-sm" data-details="${course.id}">
                                <i class="fas fa-eye me-1"></i>Ver Detalles
                            </button>
                            <a class="btn btn-outline-secondary btn-sm" href="courses.html">
                                <i class="fas fa-th-large me-1"></i>Catálogo
                            </a>
                        </div>
                    </div>
                </div>
            </div>
        `;
    }).join('');

    container.querySelectorAll('[data-details]').forEach(btn => {
        btn.addEventListener('click', () => showCourseDetails(Number(btn.dataset.details)));
    });
}

// Panel de detalles con datos reales del curso. Tareas y materiales aún no
// existen en la API, así que se indica en lugar de mostrar datos inventados.
function showCourseDetails(courseId) {
    const course = enrolledCourses.find(c => c.id === courseId);
    const container = document.getElementById('courseDetailsContainer');
    if (!course || !container) return;

    document.getElementById('courseTitle').textContent = course.title;
    document.getElementById('courseMeta').textContent =
        `${course.description || 'Sin descripción.'} · ${course.level} · ${course.duration_h} horas · ` +
        `Progreso ${course.progress}%${course.status === 'archived' ? ' · Curso archivado (solo lectura)' : ''}`;
    document.getElementById('assignmentsList').innerHTML = `
        <div class="list-group-item text-muted">Este curso todavía no tiene tareas publicadas.</div>`;
    document.getElementById('materialsList').innerHTML = `
        <div class="list-group-item text-muted">Este curso todavía no tiene materiales publicados.</div>`;
    container.style.display = 'block';
    container.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function hideCourseDetails() {
    const container = document.getElementById('courseDetailsContainer');
    if (container) container.style.display = 'none';
}

window.showCourseDetails = showCourseDetails;
window.hideCourseDetails = hideCourseDetails;
