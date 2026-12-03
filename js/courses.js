// ==================== //
// VARIABLES GLOBALES
// ==================== //
let selectedCourse = null;

// ==================== //
// DATOS DE CURSOS (API)
// ==================== //
// catalog: cursos publicados de GET /api/courses — lo que muestra la cuadrícula.
// courses: cursos en los que el usuario está inscrito (incluye archivados) —
//          alimenta los KPI y el modal de analytics.
let catalog = [];
let courses = [];
let currentUser = null;      // de /auth/check (el servidor manda)
const cardErrors = {};       // courseId → último error de la API para esa tarjeta
const busyCourses = new Set();

class ApiError extends Error {
    constructor(message, status) { super(message); this.status = status; }
}

// fetch + JSON; 401 → a login (sesión caducada o cuenta desactivada);
// otros errores → ApiError con el mensaje que devolvió la API.
async function apiRequest(method, url) {
    let res;
    try {
        res = await fetch(url, { method, credentials: 'include', headers: { Accept: 'application/json' } });
    } catch (_) {
        throw new ApiError('No se pudo conectar con el servidor. Intenta nuevamente.', 0);
    }
    let body = null;
    try { body = await res.json(); } catch (_) { /* sin cuerpo JSON */ }
    if (res.status === 401) {
        window.location.href = '/html/login.html';
        throw new ApiError((body && body.error) || 'Sesión no válida', 401);
    }
    if (!res.ok) throw new ApiError((body && body.error) || `Error ${res.status}`, res.status);
    return body;
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
}

// Miniatura local (data: SVG) por categoría: las imágenes externas las bloquea la CSP.
const CATEGORY_COLORS = {
    'Tecnología': ['#6366f1', '#0ea5e9'],
    'Ciencias':   ['#10b981', '#0ea5e9'],
    'Diseño':     ['#f43f5e', '#f59e0b'],
    'Negocios':   ['#f59e0b', '#ef4444'],
    'Idiomas':    ['#8b5cf6', '#ec4899']
};
function courseThumbnail(category) {
    const [a, b] = CATEGORY_COLORS[category] || ['#6366f1', '#818cf8'];
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='400' height='250'>` +
        `<defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'>` +
        `<stop offset='0' stop-color='${a}'/><stop offset='1' stop-color='${b}'/></linearGradient></defs>` +
        `<rect width='400' height='250' fill='url(#g)'/>` +
        `<text x='24' y='224' font-family='Inter,Arial,sans-serif' font-size='22' font-weight='600' ` +
        `fill='rgba(255,255,255,.9)'>${escapeHtml(category)}</text></svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

// Fila de la API → forma que usa la UI existente (solo datos reales).
function toUiCourse(row, favorites) {
    const enrolled = row.enrolled === 1;
    return {
        id: row.id,
        title: row.title,
        description: row.description || '',
        category: row.category,
        difficulty: row.level,
        duration: `${row.duration_h} horas`,
        durationHours: row.duration_h,
        instructor: row.teacher_name || 'Sin profesor asignado',
        teacherId: row.teacher_id,
        price: row.price,
        status: row.status,
        enrolled,
        progress: enrolled ? row.progress : 0,
        favorite: favorites.has(row.id),
        tags: [row.category, row.level, row.teacher_name].filter(Boolean),
        thumbnail: courseThumbnail(row.category),
        contents: [],
        tasks: [],
        rating: null
    };
}

async function loadCatalog() {
    const rows = await apiRequest('GET', '/api/courses');
    const favorites = new Set(loadPrefs().favorites || []);
    catalog = rows.filter(r => r.status === 'published').map(r => toUiCourse(r, favorites));
    courses = rows.filter(r => r.enrolled === 1).map(r => toUiCourse(r, favorites));
}

async function loadCurrentUser() {
    const res = await fetch('/auth/check', { credentials: 'include' });
    const data = await res.json();
    if (!data.authenticated) {
        window.location.href = '/html/login.html';
        throw new ApiError('Sesión no válida', 401);
    }
    return data.user;
}

const isStudent = () => currentUser && currentUser.role === 'student';

function averageProgress(list) {
    return list.length ? Math.round(list.reduce((sum, c) => sum + c.progress, 0) / list.length) : 0;
}

// Perfil del profesor (reverso de la tarjeta) con datos reales del catálogo.
function instructorProfile(course) {
    const taught = course.teacherId == null ? [course] : catalog.filter(c => c.teacherId === course.teacherId);
    const categories = [...new Set(taught.map(c => c.category))];
    return {
        name: course.instructor,
        photo: '../img/default-avatar.png',
        title: 'Profesor',
        specialization: categories.join(', '),
        description: `Imparte ${taught.length} curso(s) publicados en Lumina LMS.`,
        skills: [...new Set(taught.map(c => c.difficulty))],
        courses: taught.length
    };
}

// Variables globales
let filteredCourses = [];
let currentFilter = 'all';
let currentView = 'grid';
let currentSearch = '';

// ==================== //
// INICIALIZACIÓN
// ==================== //
document.addEventListener('DOMContentLoaded', function() {
    console.log('DOM cargado, inicializando aplicación...');
    
    // Declarar elementos del DOM después de que esté cargado
    const coursesContainer = document.getElementById('coursesContainer');
    const courseDetailsModal = document.getElementById('courseDetailsModal');
    const quickStartModal = document.getElementById('quickStartModal');
    const courseSearch = document.getElementById('courseSearch');
    const emptyState = document.getElementById('emptyState');
    
    // Verificar que los elementos existan
    if (!coursesContainer) {
        console.error('No se encontró el contenedor de cursos');
        return;
    }
    
    if (!courseSearch) {
        console.error('No se encontró el campo de búsqueda');
    }
    
    if (!emptyState) {
        console.error('No se encontró el estado vacío');
    }
    
    // Hacer las variables accesibles globalmente
    window.coursesContainer = coursesContainer;
    window.courseDetailsModal = courseDetailsModal;
    window.quickStartModal = quickStartModal;
    window.courseSearch = courseSearch;
    window.emptyState = emptyState;
    
    initializeApp();
    setupEventListeners();
    loadAndRender();
});

function initializeApp() {
    // Configurar animaciones
    setupAnimations();
    
    // Preferencias guardadas (vista, filtro, búsqueda, favoritos)
    loadSavedState();
}

// Carga usuario + catálogo desde el servidor y pinta la página.
async function loadAndRender() {
    coursesContainer.innerHTML = '<div class="catalog-status" role="status">Cargando cursos…</div>';
    try {
        currentUser = await loadCurrentUser();
        await loadCatalog();
    } catch (err) {
        if (err.status !== 401) {
            coursesContainer.innerHTML =
                `<div class="catalog-status catalog-status-error" role="alert">No se pudieron cargar los cursos: ${escapeHtml(err.message)}</div>`;
        }
        return;
    }
    applyFilters();
    updateStats();
    updateOverallProgress();
    updateCourseStats();
    animateHeroSection();
    console.log('Aplicación inicializada correctamente');
}

// Tras inscribirse/abandonar: el servidor es la fuente de verdad.
async function reloadCatalog() {
    await loadCatalog();
    applyFilters(false);
    updateStats();
    updateCourseStats();
}

// ==================== //
// EVENT LISTENERS
// ==================== //
function setupEventListeners() {
    // Búsqueda
    if (courseSearch) {
        courseSearch.addEventListener('input', debounce(handleSearch, 300));
    }

    // Filtros
    document.querySelectorAll('.filter-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const filter = e.currentTarget.dataset.filter;
            setFilter(filter);
        });
    });

    // Vista
    document.querySelectorAll('.view-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const view = e.currentTarget.dataset.view;
            setView(view);
        });
    });

    // Modales
    document.addEventListener('click', (e) => {
                if (e.target.classList.contains('course-details-modal')) {
            closeModal(e.target);
        }
    });

    // Teclado
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            closeAllModals();
        }
    });

    // Scroll para animaciones
    window.addEventListener('scroll', debounce(handleScroll, 100));
}

// ==================== //
// RENDERIZADO DE CURSOS
// ==================== //
function renderCourses(animate = true) {
    console.log('Renderizando cursos...', filteredCourses.length);
    
    if (filteredCourses.length === 0) {
        showEmptyState();
        return;
    }

    hideEmptyState();
    coursesContainer.innerHTML = '';

    filteredCourses.forEach((course, index) => {
        const card = createCourseCard(course, index);
        coursesContainer.appendChild(card);
        console.log('Tarjeta creada:', course.title);
    });

    // Animar cards (solo en la carga inicial y al filtrar, no tras cada acción)
    if (animate) animateCards();
    
    // Eliminamos la detección de desbordamiento ya que ahora usamos scroll
}

function createCourseCard(course, index) {
    const card = document.createElement('div');
    card.className = 'course-card';
    card.dataset.courseId = course.id;
    card.style.animationDelay = `${index * 0.1}s`;

    const difficultyColor = getDifficultyColor(course.difficulty);
    const instructor = instructorProfile(course);
    const title = escapeHtml(course.title);
    const busy = busyCourses.has(course.id);
    const error = cardErrors[course.id];

    // Acciones: solo los estudiantes se inscriben (la API responde 403 al resto).
    let actions = '';
    if (isStudent()) {
        actions = course.enrolled
            ? `<button class="btn btn-primary btn-sm" data-action="continue" ${busy ? 'disabled' : ''}>
                   <i class="fas fa-play me-1"></i>Continuar
               </button>
               <button class="btn btn-outline-danger btn-sm" data-action="leave" ${busy ? 'disabled' : ''}>
                   <i class="fas fa-sign-out-alt me-1"></i>Abandonar
               </button>`
            : `<button class="btn btn-primary btn-sm" data-action="enroll" ${busy ? 'disabled' : ''}>
                   <i class="fas fa-plus me-1"></i>Inscribirme
               </button>`;
    }

    card.innerHTML = `
        <div class="card-inner">
            <!-- Frente de la tarjeta -->
            <div class="card-front">
                <div class="course-image">
                    <img src="${course.thumbnail}" alt="${title}">
                    <div class="course-overlay">
                        <button class="continue-btn" data-action="details">
                            ${course.enrolled ? 'Continuar' : 'Ver detalles'}
                        </button>
                    </div>
                </div>
                
                <div class="course-content">
                    <div class="course-header">
                        <div class="course-difficulty" style="color: ${difficultyColor}">
                            <i class="fas fa-signal"></i>
                            ${escapeHtml(course.difficulty)}
                        </div>
                    </div>
                    
                    <div class="course-title">${title}</div>
                    <p class="course-description">${escapeHtml(course.description)}</p>
                    
                    <div class="course-meta">
                        <span class="meta-item">
                            <i class="fas fa-clock"></i>
                            ${escapeHtml(course.duration)}
                        </span>
                        <span class="meta-item instructor-item">
                            <i class="fas fa-user-tie"></i>
                            ${escapeHtml(course.instructor)}
                            <i class="fas fa-info-circle ms-1"></i>
                        </span>
                    </div>

                    <div class="course-progress">
                        <div class="progress-label">${course.enrolled ? 'Progreso del curso' : 'Aún no estás inscrito'}</div>
                        <div class="progress-bar">
                            <div class="progress-fill" style="width: ${course.progress}%"></div>
                        </div>
                        <span class="progress-percentage">${course.enrolled ? course.progress + '%' : '—'}</span>
                    </div>

                    <div class="course-stats">
                        <div class="stat-item">
                            <i class="fas fa-tag"></i>
                            <span>${escapeHtml(course.category)}</span>
                        </div>
                        <div class="stat-item">
                            <i class="fas fa-dollar-sign"></i>
                            <span>${course.price ? course.price : 'Gratis'}</span>
                        </div>
                        <div class="stat-item">
                            <i class="fas fa-user-check"></i>
                            <span class="enrollment-state">${course.enrolled ? 'Inscrito' : 'Disponible'}</span>
                        </div>
                    </div>

                    <div class="course-footer">
                        ${actions}
                        <button class="btn btn-outline-primary btn-sm" data-action="favorite" aria-label="Favorito">
                            <i class="fas fa-heart"></i>
                        </button>
                    </div>
                    <div class="course-action-error" role="alert" ${error ? '' : 'hidden'}>${escapeHtml(error || '')}</div>
                </div>
            </div>

            <!-- Reverso de la tarjeta (Perfil del profesor) -->
            <div class="card-back">
                <div class="instructor-profile">
                    <div class="instructor-header">
                        <div class="instructor-photo">
                            <img src="${instructor.photo}" alt="${escapeHtml(instructor.name)}">
                        </div>
                        <div class="instructor-info">
                            <h3 class="instructor-name">${escapeHtml(instructor.name)}</h3>
                            <p class="instructor-title">${instructor.title}</p>
                        </div>
                    </div>

                    <div class="instructor-description">
                        <p>${escapeHtml(instructor.description)}</p>
                    </div>

                    <div class="instructor-specialization">
                        <h4>Especialización</h4>
                        <p>${escapeHtml(instructor.specialization)}</p>
                    </div>

                    <div class="instructor-skills">
                        <h4>Niveles que imparte</h4>
                        <div class="skills-tags">
                            ${instructor.skills.map(skill => `<span class="skill-tag">${escapeHtml(skill)}</span>`).join('')}
                        </div>
                    </div>

                    <div class="instructor-stats">
                        <div class="instructor-stat">
                            <i class="fas fa-book"></i>
                            <span>${instructor.courses} curso(s)</span>
                        </div>
                    </div>

                    <button class="btn btn-outline-primary btn-sm flip-back-btn">
                        <i class="fas fa-arrow-left me-1"></i>Volver al curso
                    </button>
                </div>
            </div>
        </div>
    `;

    // Botones de acción (no abren el modal)
    card.querySelectorAll('[data-action]').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const action = btn.dataset.action;
            if (action === 'enroll')   enrollInCourse(course);
            if (action === 'leave')    leaveCourse(course);
            if (action === 'favorite') toggleFavorite(course.id);
            if (action === 'continue' || action === 'details') openCourseModal(course);
        });
    });

    // Girar la tarjeta (perfil del profesor). Sin onclick en línea: la CSP los bloquea.
    card.querySelector('.instructor-item').addEventListener('click', (e) => { e.stopPropagation(); flipCard(e.currentTarget); });
    card.querySelector('.flip-back-btn').addEventListener('click', (e) => { e.stopPropagation(); flipCardBack(e.currentTarget); });

    // Clic en la tarjeta abre el modal de detalles
    card.addEventListener('click', (e) => {
        if (!e.target.closest('.instructor-item') && !e.target.closest('.flip-back-btn')) {
            openCourseModal(course);
        }
    });

    return card;
}

// ==================== //
// INSCRIPCIÓN (API)
// ==================== //
async function runCourseAction(course, method, successMessage) {
    if (busyCourses.has(course.id)) return;
    busyCourses.add(course.id);
    delete cardErrors[course.id];
    const card = coursesContainer.querySelector(`.course-card[data-course-id="${course.id}"]`);
    if (card) {
        card.querySelectorAll('.course-footer button').forEach(b => { b.disabled = true; });
        const errBox = card.querySelector('.course-action-error');
        if (errBox) errBox.hidden = true;
    }
    let error = null;
    try {
        await apiRequest(method, `/api/enroll/${course.id}`);
    } catch (err) {
        error = err;
    }
    busyCourses.delete(course.id);
    if (error && error.status === 401) return; // redirigiendo a login
    try {
        await reloadCatalog(); // también tras un error: el estado local puede estar desfasado
    } catch (reloadErr) {
        if (!error) error = reloadErr;
    }
    const alertBox = document.getElementById('catalogAlert');
    if (alertBox) alertBox.hidden = true;
    if (error) {
        cardErrors[course.id] = error.message;
        renderCourses(false);
        // Si el curso ya no está en el catálogo (p. ej. lo archivaron), no hay
        // tarjeta donde mostrar el error: se muestra arriba de la cuadrícula.
        const shown = coursesContainer.querySelector(`.course-card[data-course-id="${course.id}"]`);
        if (!shown && alertBox) {
            alertBox.textContent = `${course.title}: ${error.message}`;
            alertBox.hidden = false;
        }
        showNotification(error.message, 'error');
    } else {
        showNotification(successMessage);
    }
}

function enrollInCourse(course) {
    return runCourseAction(course, 'POST', `Te inscribiste en ${course.title}`);
}

function leaveCourse(course) {
    const ok = window.confirm(`¿Abandonar "${course.title}"? Se borrará tu progreso en este curso.`);
    if (!ok) return;
    return runCourseAction(course, 'DELETE', `Abandonaste ${course.title}`);
}

// ==================== //
// FUNCIONES DE FILTRADO Y BÚSQUEDA
// ==================== //
function handleSearch(e) {
    currentSearch = e.target.value.toLowerCase();
    applyFilters();
}

function setFilter(filter) {
    currentFilter = filter;
    
    // Actualizar botones
    document.querySelectorAll('.filter-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.filter === filter);
    });
    
    applyFilters();
}

function applyFilters(animate = true) {
    filteredCourses = catalog.filter(course => {
        const matchesSearch = course.title.toLowerCase().includes(currentSearch) ||
                            course.description.toLowerCase().includes(currentSearch) ||
                            course.tags.some(tag => tag.toLowerCase().includes(currentSearch));
        
        const matchesFilter = currentFilter === 'all' ||
                            (currentFilter === 'in-progress' && course.progress > 0 && course.progress < 100) ||
                            (currentFilter === 'completed' && course.progress === 100) ||
                            (currentFilter === 'favorites' && course.favorite);
        
        return matchesSearch && matchesFilter;
    });
    
    renderCourses(animate);
}

// ==================== //
// FUNCIONES DE VISTA
// ==================== //
function setView(view) {
    currentView = view;
    
    // Actualizar botones
    document.querySelectorAll('.view-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.view === view);
    });
    
    // Actualizar grid
    coursesContainer.classList.toggle('list-view', view === 'list');
    
    // Re-animar cards
    setTimeout(animateCards, 100);
}

// ==================== //
// MODALES
// ==================== //
function openCourseModal(course) {
    selectedCourse = course;
    
    // Actualizar contenido del modal
    updateModalContent(course);
    
    // Mostrar modal
    courseDetailsModal.classList.add('active');
    document.body.style.overflow = 'hidden';
    
    // Animar entrada
    setTimeout(() => {
        courseDetailsModal.querySelector('.modal-content').style.transform = 'translateY(0) scale(1)';
    }, 10);
}

function updateModalContent(course) {
    // Actualizar información básica
    document.getElementById('modalCourseTitle').textContent = course.title;
    document.getElementById('modalCourseDescription').textContent = course.description;
    document.getElementById('modalCourseDuration').textContent = course.duration;
    document.getElementById('modalCourseDifficulty').textContent = course.difficulty;
    document.getElementById('modalCourseInstructor').textContent = course.instructor;
    
    // Actualizar imagen
    const courseImage = document.getElementById('modalCourseImage');
    if (courseImage) {
        courseImage.src = course.thumbnail;
        courseImage.alt = course.title;
    }
    
    // Datos reales del curso (antes: valores de ejemplo fijos en el HTML)
    const setText = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value; };
    setText('completedLessons', course.enrolled ? `${course.progress}%` : '—');
    setText('timeSpent', course.duration);
    setText('lastActivity', course.enrolled ? 'Inscrito' : 'No inscrito');

    // Actualizar progreso
    updateModalProgress(course);
    
    // Actualizar contenido
    updateModalContentList(course);
    
    // Actualizar notas
    loadCourseNotes(course.id);
}

function updateModalProgress(course) {
    const progressBar = document.getElementById('overallProgressBar');
    const progressText = document.getElementById('overallProgress');
    
    if (progressBar && progressText) {
        progressBar.style.width = `${course.progress}%`;
        progressText.textContent = `${course.progress}%`;
    }
}

function updateModalContentList(course) {
    const contentList = document.getElementById('modalContentList');
    if (!contentList) return;
    
    contentList.innerHTML = '';
    
    course.contents.forEach((content, index) => {
        const li = document.createElement('li');
        li.className = 'content-item';
        li.innerHTML = `
            <div class="content-info">
                <span class="content-number">${index + 1}</span>
                <span class="content-title">${content}</span>
            </div>
            <div class="content-status">
                <i class="fas fa-check-circle completed"></i>
            </div>
        `;
        contentList.appendChild(li);
    });
}

// ==================== //
// FUNCIONES DE PROGRESO
// ==================== //
// "Continuar": abre los detalles del curso. (Antes simulaba progreso en el
// navegador o saltaba a páginas de ejemplo por id; el progreso real vive en la API.)
function continueCourse(courseId) {
    if (!courseId && selectedCourse) {
        courseId = selectedCourse.id;
    }
    const course = catalog.find(c => c.id === courseId) || courses.find(c => c.id === courseId);
    if (course) openCourseModal(course);
}

// KPI de la cabecera: sobre los cursos en los que el estudiante está inscrito.
function updateStats() {
    const totalHours = courses.reduce((sum, c) => sum + c.durationHours, 0);
    const totalProgress = averageProgress(courses);
    const set = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value; };

    set('totalCourses', courses.length);
    set('totalHoursKpi', `${totalHours}h`);
    set('overallProgressKpi', `${totalProgress}%`);
    set('completedCourses', courses.filter(c => c.progress === 100).length);
    set('inProgressCourses', courses.filter(c => c.progress > 0 && c.progress < 100).length);
}

// ==================== //
// FUNCIONES DE ANIMACIÓN
// ==================== //
function animateHeroSection() {
    // Animar partículas
    const particles = document.getElementById('heroParticles');
    if (particles) {
        particles.style.animation = 'particleFloat 20s ease-in-out infinite';
    }
    
    // Animar estadísticas
    animateNumbers();
}

function animateCards() {
    const cards = document.querySelectorAll('.course-card');
    cards.forEach((card, index) => {
        card.style.opacity = '0';
        card.style.transform = 'translateY(20px)';
        
        setTimeout(() => {
            card.style.transition = 'all 0.6s ease';
            card.style.opacity = '1';
            card.style.transform = 'translateY(0)';
        }, index * 100);
    });
}

function animateNumbers() {
    const numbers = document.querySelectorAll('.stat-number');
    numbers.forEach(number => {
        const target = parseInt(number.textContent);
        animateNumber(number, 0, target, 2000);
    });
}

function animateNumber(element, start, end, duration) {
    const startTime = performance.now();
    const startValue = start;
    const endValue = end;
    
    function updateNumber(currentTime) {
        const elapsed = currentTime - startTime;
        const progress = Math.min(elapsed / duration, 1);
        
        const currentValue = Math.round(startValue + (endValue - startValue) * progress);
        element.textContent = currentValue;
        
        if (progress < 1) {
            requestAnimationFrame(updateNumber);
        }
    }
    
    requestAnimationFrame(updateNumber);
}

// ==================== //
// FUNCIONES UTILITARIAS
// ==================== //
function getDifficultyColor(difficulty) {
    const colors = {
        'Principiante': '#10b981',
        'Intermedio': '#f59e0b',
        'Avanzado': '#ef4444'
    };
    return colors[difficulty] || '#6b7280';
}

function debounce(func, wait) {
    let timeout;
    return function executedFunction(...args) {
        const later = () => {
            clearTimeout(timeout);
            func(...args);
        };
        clearTimeout(timeout);
        timeout = setTimeout(later, wait);
    };
}

function showNotification(message) {
    const toast = document.getElementById('addedToCartToast');
    if (toast) {
        toast.querySelector('.toast-body').textContent = message;
        const bsToast = new bootstrap.Toast(toast);
        bsToast.show();
    }
}

function showEmptyState() {
    if (emptyState) {
        emptyState.style.display = 'block';
        coursesContainer.style.display = 'none';
    }
}

function hideEmptyState() {
    if (emptyState) {
        emptyState.style.display = 'none';
        coursesContainer.style.display = 'grid';
    }
}

// ==================== //
// FUNCIONES PÚBLICAS
// ==================== //
window.showQuickStart = function() {
    quickStartModal.classList.add('active');
    document.body.style.overflow = 'hidden';
};

window.showLearningPath = function() {
    // Implementar ruta de aprendizaje
    showNotification('Ruta de aprendizaje en desarrollo');
};



window.continueCourse = continueCourse;
window.openCourseModal = openCourseModal;
window.closeCourseModal = function() {
    closeModal(courseDetailsModal);
};

window.clearFilters = function() {
    currentSearch = '';
    currentFilter = 'all';
    courseSearch.value = '';
    document.querySelectorAll('.filter-btn').forEach(btn => btn.classList.remove('active'));
    document.querySelector('.filter-btn[data-filter="all"]').classList.add('active');
    applyFilters();
};

// ==================== //
// FUNCIONES PARA VOLTEAR TARJETAS
// ==================== //
function flipCard(element) {
    const card = element.closest('.course-card');
    if (card) {
        card.classList.add('flipped');
    }
}

function flipCardBack(element) {
    const card = element.closest('.course-card');
    if (card) {
        card.classList.remove('flipped');
    }
}

// ==================== //
// INICIALIZACIÓN FINAL
// ==================== //
console.log('Courses.js loaded successfully!');

// ==================== //
// FUNCIONES ADICIONALES Y MEJORAS
// ==================== //

// Función para manejar el scroll y animaciones
function handleScroll() {
    const elements = document.querySelectorAll('.course-card, .progress-card, .stat-card');
    
    elements.forEach(element => {
        const elementTop = element.getBoundingClientRect().top;
        const elementVisible = 150;
        
        if (elementTop < window.innerHeight - elementVisible) {
            element.classList.add('animate-in');
        }
    });
}

// Función para configurar animaciones
function setupAnimations() {
    // Agregar clases CSS para animaciones
    const style = document.createElement('style');
    style.textContent = `
        .animate-in {
            animation: fadeInUp 0.6s ease-out forwards;
        }
        
        .course-card.animate-in {
            animation-delay: calc(var(--animation-order) * 0.1s);
        }
        
        @keyframes fadeInUp {
            from {
                opacity: 0;
                transform: translateY(30px);
            }
            to {
                opacity: 1;
                transform: translateY(0);
            }
        }
    `;
    document.head.appendChild(style);
}

// Función para actualizar el progreso general
function updateOverallProgress() {
    const totalProgress = averageProgress(courses);
    const progressBar = document.getElementById('overallProgressBar');
    const progressText = document.getElementById('overallProgress');
    
    if (progressBar && progressText) {
        progressBar.style.width = '0%';
        progressText.textContent = '0%';
        
        setTimeout(() => {
            progressBar.style.width = `${totalProgress}%`;
            progressText.textContent = `${totalProgress}%`;
        }, 500);
    }
}

// Función para actualizar estadísticas de cursos
function updateCourseStats() {
    const completedCourses = courses.filter(c => c.progress === 100).length;
    const inProgressCourses = courses.filter(c => c.progress > 0 && c.progress < 100).length;
    const totalHours = courses.reduce((sum, c) => sum + parseInt(c.duration), 0);
    
    // Actualizar elementos si existen
    const elements = {
        'completedCourses': completedCourses,
        'inProgressCourses': inProgressCourses,
        'completedHours': `${Math.round(totalHours * 0.6)}h`
    };
    
    Object.entries(elements).forEach(([id, value]) => {
        const element = document.getElementById(id);
        if (element) {
            element.textContent = value;
        }
    });
}

// Función para mostrar notificaciones mejoradas
function showNotification(message, type = 'success') {
    const toast = document.getElementById('addedToCartToast');
    if (toast && typeof bootstrap !== 'undefined') {
        const toastBody = toast.querySelector('.toast-body');
        const toastHeader = toast.querySelector('.toast-header');
        
        toastBody.textContent = message;
        
        // Título y color según el tipo (el toast de la página dice "Añadido al
        // carrito" y lleva el color inline, que ganaría a las clases)
        const titles = {
            error:   ['fa-exclamation-circle', 'No se pudo completar', 'var(--rose)'],
            warning: ['fa-exclamation-triangle', 'Atención', 'var(--amber)'],
            success: ['fa-check-circle', 'Listo', 'var(--emerald)']
        };
        const [icon, title, color] = titles[type] || titles.success;
        const titleEl = toastHeader.querySelector('strong');
        if (titleEl) titleEl.innerHTML = `<i class="fas ${icon} me-2"></i>${title}`;
        toastHeader.style.background = color;
        
        const bsToast = new bootstrap.Toast(toast);
        bsToast.show();
    }
}



// Función para mostrar analytics del curso
function showCourseAnalytics() {
    const modal = document.getElementById('analyticsModal');
    if (modal) {
        // Agregar clase active para mostrar el modal (CSS se encarga del posicionamiento)
        modal.classList.add('active');
        
        // Agregar clase al body para prevenir scroll
        document.body.classList.add('analytics-modal-open');
        
        // Inicializar analytics y crear gráficos
        initializeAnalytics();
        
        // Verificar si hay scroll disponible después de un pequeño delay
        setTimeout(() => {
            const contentWrapper = modal.querySelector('.analytics-content-wrapper');
            if (contentWrapper) {
                // Verificar si hay scroll disponible
                const hasScroll = contentWrapper.scrollHeight > contentWrapper.clientHeight;
                
                if (hasScroll) {
                    contentWrapper.classList.add('has-scroll');
                    
                    // Agregar indicadores de scroll
                    contentWrapper.addEventListener('scroll', function() {
                        const isAtTop = this.scrollTop === 0;
                        const isAtBottom = this.scrollTop + this.clientHeight >= this.scrollHeight - 1;
                        
                        this.classList.toggle('scroll-at-top', isAtTop);
                        this.classList.toggle('scroll-at-bottom', isAtBottom);
                    });
                    
                    // Verificar estado inicial
                    const isAtTop = contentWrapper.scrollTop === 0;
                    const isAtBottom = contentWrapper.scrollTop + contentWrapper.clientHeight >= contentWrapper.scrollHeight - 1;
                    
                    contentWrapper.classList.toggle('scroll-at-top', isAtTop);
                    contentWrapper.classList.toggle('scroll-at-bottom', isAtBottom);
                }
            }
        }, 100);
        
        // Prevenir scroll del body
        document.body.style.overflow = 'hidden';
    }
}

// Función para cerrar el modal de analytics
function closeAnalyticsModal() {
    const modal = document.getElementById('analyticsModal');
    if (modal) {
        // Remover clase active para ocultar el modal (CSS se encarga de la animación)
        modal.classList.remove('active');
        
        // Remover clase del body
        document.body.classList.remove('analytics-modal-open');
        
        // Restaurar scroll del body
        document.body.style.overflow = '';
        
        // Limpiar clases de scroll
        const contentWrapper = modal.querySelector('.analytics-content-wrapper');
        if (contentWrapper) {
            contentWrapper.classList.remove('has-scroll', 'scroll-at-top', 'scroll-at-bottom');
        }
    }
}

// Función para detectar si hay scroll disponible
function checkScrollIndicator() {
    const modalBody = document.querySelector('.analytics-modal .modal-body');
    const contentWrapper = document.querySelector('.analytics-modal .analytics-content-wrapper');
    
    if (modalBody && contentWrapper) {
        const hasScroll = contentWrapper.scrollHeight > contentWrapper.clientHeight;
        modalBody.classList.toggle('has-scroll', hasScroll);
        contentWrapper.classList.toggle('has-scroll', hasScroll);
        
        console.log('Scroll disponible:', hasScroll ? 'Sí' : 'No');
        console.log('Altura del contenido:', contentWrapper.scrollHeight);
        console.log('Altura visible:', contentWrapper.clientHeight);
        
        // Si hay scroll, asegurar que la barra sea visible
        if (hasScroll) {
            contentWrapper.style.scrollbarWidth = 'auto';
            contentWrapper.style.scrollbarColor = 'rgba(255, 255, 255, 0.5) rgba(255, 255, 255, 0.1)';
        }
        
        // Agregar listener para detectar cambios en el scroll
        contentWrapper.addEventListener('scroll', function() {
            const isAtTop = contentWrapper.scrollTop === 0;
            const isAtBottom = contentWrapper.scrollTop + contentWrapper.clientHeight >= contentWrapper.scrollHeight;
            
            // Agregar clases para indicar posición del scroll
            contentWrapper.classList.toggle('scroll-at-top', isAtTop);
            contentWrapper.classList.toggle('scroll-at-bottom', isAtBottom);
        });
    }
}

// Función para verificar scroll periódicamente (para casos donde el contenido se carga dinámicamente)
function startScrollMonitoring() {
    const contentWrapper = document.querySelector('.analytics-modal .analytics-content-wrapper');
    if (contentWrapper) {
        // Verificar scroll cada 500ms durante los primeros 5 segundos
        let checkCount = 0;
        const maxChecks = 10;
        const checkInterval = setInterval(() => {
            checkScrollIndicator();
            checkCount++;
            if (checkCount >= maxChecks) {
                clearInterval(checkInterval);
            }
        }, 500);
    }
}

// Función para manejar la tecla ESC
function handleEscapeKey(event) {
    if (event.key === 'Escape') {
        closeAnalyticsModal();
    }
}

// Función para inicializar analytics
function initializeAnalytics() {
    try {
        console.log('Inicializando analytics...');
        
        // Actualizar estadísticas en tiempo real
        updateAnalyticsStats();
        
        // Llenar lista de progreso por curso
        populateCourseProgressList();
        
        // Generar actividad reciente dinámica
        generateRecentActivity();
        
        // Crear gráficos después de un pequeño delay para asegurar que el DOM esté listo
        setTimeout(() => {
            console.log('Creando gráficos...');
            createOverallProgressChart();
            createCourseProgressChart();
            createPerformanceCharts();
            createTimeCharts();
            console.log('Gráficos creados exitosamente');
        }, 200);
        
    } catch (error) {
        console.error('Error inicializando analytics:', error);
    }
}

// Función para configurar tabs de analytics (si se necesitan en el futuro)
function setupAnalyticsTabs() {
    // Esta función se mantiene para futuras implementaciones de tabs
    // Por ahora, el modal de analytics no usa tabs
    console.log('Tabs de analytics configurados (si se necesitan)');
}

// Función para actualizar estadísticas de analytics
function updateAnalyticsStats() {
    try {
        const totalCourses = courses.length;
        const completedCourses = courses.filter(c => c.progress === 100).length;
        const activeCourses = totalCourses - completedCourses;
        const overallProgress = averageProgress(courses);
        
        // Calcular métricas adicionales (no hay calificaciones en la API todavía)
        const averageRating = null;
        const totalHours = courses.reduce((sum, c) => {
            const hours = parseInt(c.duration.split(' ')[0]);
            return sum + (isNaN(hours) ? 0 : hours);
        }, 0);
        
        const completedHours = Math.round((overallProgress / 100) * totalHours);
        const averageTimePerCourse = totalCourses ? totalHours / totalCourses : 0;
        const learningEfficiency = averageTimePerCourse ? Math.round((overallProgress / averageTimePerCourse) * 10) : 0;
        
        // Actualizar números en la vista general
        const overallProgressNumber = document.getElementById('overallProgressNumber');
        const activeCoursesNumber = document.getElementById('activeCoursesNumber');
        const totalHoursElement = document.getElementById('totalHours');
        const averageGradeElement = document.getElementById('averageGrade');
        
        if (overallProgressNumber) overallProgressNumber.textContent = overallProgress + '%';
        if (activeCoursesNumber) activeCoursesNumber.textContent = activeCourses;
        if (totalHoursElement) totalHoursElement.textContent = completedHours + 'h';
        if (averageGradeElement) averageGradeElement.textContent = averageRating == null ? '—' : averageRating.toFixed(1);
        
        // Actualizar progreso general en el hero
        const overallProgressHero = document.getElementById('overallProgress');
        if (overallProgressHero) overallProgressHero.textContent = overallProgress + '%';
        
        const overallProgressBar = document.getElementById('overallProgressBar');
        if (overallProgressBar) overallProgressBar.style.width = overallProgress + '%';
        
        // Actualizar estadísticas del hero
        const totalCoursesHero = document.getElementById('totalCourses');
        if (totalCoursesHero) totalCoursesHero.textContent = totalCourses;
        
        const totalProgressHero = document.getElementById('totalProgress');
        if (totalProgressHero) totalProgressHero.textContent = overallProgress + '%';
        
        const totalHoursHero = document.getElementById('totalHours');
        if (totalHoursHero) totalHoursHero.textContent = completedHours + 'h';
        
        // Actualizar estadísticas adicionales si existen
        updateAdditionalStats({
            totalCourses,
            completedCourses,
            activeCourses,
            overallProgress,
            averageRating,
            totalHours,
            completedHours,
            averageTimePerCourse,
            learningEfficiency
        });
        
    } catch (error) {
        console.error('Error actualizando estadísticas de analytics:', error);
    }
}

// Función para actualizar estadísticas adicionales
function updateAdditionalStats(stats) {
    try {
        // Buscar y actualizar elementos adicionales si existen
        const elements = {
            'completedCoursesNumber': stats.completedCourses,
            'totalHoursTotal': stats.totalHours + 'h',
            'averageTimePerCourse': stats.averageTimePerCourse.toFixed(1) + 'h',
            'learningEfficiency': stats.learningEfficiency + '%',
            'averageRating': stats.averageRating == null ? '—' : stats.averageRating.toFixed(1)
        };
        
        Object.entries(elements).forEach(([id, value]) => {
            const element = document.getElementById(id);
            if (element) element.textContent = value;
        });
        
        // Actualizar badges de rendimiento si existen
        updatePerformanceBadges(stats);
        
    } catch (error) {
        console.error('Error actualizando estadísticas adicionales:', error);
    }
}

// Función para actualizar badges de rendimiento
function updatePerformanceBadges(stats) {
    try {
        // Crear badges de rendimiento dinámicamente
        const performanceContainer = document.querySelector('.performance-grid');
        if (!performanceContainer) return;
        
        // Limpiar contenido existente
        performanceContainer.innerHTML = '';
        
        // Crear cards de rendimiento mejorados
        const performanceCards = [
            {
                icon: 'fas fa-rocket',
                label: 'Velocidad de Aprendizaje',
                value: stats.learningEfficiency + '%',
                color: getPerformanceColor(stats.learningEfficiency),
                description: 'Basado en progreso vs tiempo'
            },
            {
                icon: 'fas fa-brain',
                label: 'Retención',
                value: Math.round(stats.averageRating * 20) + '%',
                color: getPerformanceColor(stats.averageRating * 20),
                description: 'Basado en calificaciones'
            },
            {
                icon: 'fas fa-target',
                label: 'Eficiencia',
                value: Math.round((stats.completedHours / stats.totalHours) * 100) + '%',
                color: getPerformanceColor((stats.completedHours / stats.totalHours) * 100),
                description: 'Tiempo aprovechado'
            },
            {
                icon: 'fas fa-trending-up',
                label: 'Progreso Semanal',
                value: Math.round(stats.overallProgress / 4) + '%',
                color: getPerformanceColor(stats.overallProgress / 4),
                description: 'Promedio semanal'
            }
        ];
        
        performanceCards.forEach(card => {
            const cardElement = document.createElement('div');
            cardElement.className = 'performance-card';
            cardElement.innerHTML = `
                <div class="performance-icon" style="color: ${card.color}">
                    <i class="${card.icon}"></i>
                </div>
                <div class="performance-content">
                    <span class="performance-label">${card.label}</span>
                    <span class="performance-value" style="color: ${card.color}">${card.value}</span>
                    <small class="performance-description">${card.description}</small>
                </div>
            `;
            performanceContainer.appendChild(cardElement);
        });
        
    } catch (error) {
        console.error('Error actualizando badges de rendimiento:', error);
    }
}

// Función para obtener color basado en rendimiento
function getPerformanceColor(score) {
    if (score >= 90) return '#28a745'; // Verde
    if (score >= 80) return '#17a2b8'; // Azul
    if (score >= 70) return '#ffc107'; // Amarillo
    if (score >= 60) return '#fd7e14'; // Naranja
    return '#dc3545'; // Rojo
}

// Función para crear gráfico de progreso general
function createOverallProgressChart() {
    try {
        const canvas = document.getElementById('overallProgressChart');
        if (!canvas) {
            console.log('Canvas de progreso general no encontrado, creando uno nuevo');
            return;
        }
        
        // Configurar canvas
        canvas.width = 200;
        canvas.height = 200;
        
        const ctx = canvas.getContext('2d');
        const progress = averageProgress(courses);
        
        // Dibujar círculo de progreso
        const centerX = canvas.width / 2;
        const centerY = canvas.height / 2;
        const radius = 60;
        
        // Fondo del círculo
        ctx.beginPath();
        ctx.arc(centerX, centerY, radius, 0, 2 * Math.PI);
        ctx.strokeStyle = '#444444';
        ctx.lineWidth = 12;
        ctx.stroke();
        
        // Progreso
        const angle = (progress / 100) * 2 * Math.PI;
        ctx.beginPath();
        ctx.arc(centerX, centerY, radius, -Math.PI / 2, -Math.PI / 2 + angle);
        ctx.strokeStyle = '#007bff';
        ctx.lineWidth = 12;
        ctx.stroke();
        
        // Texto del porcentaje
        ctx.fillStyle = '#333';
        ctx.font = 'bold 20px Arial';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(progress + '%', centerX, centerY);
        
    } catch (error) {
        console.error('Error creando gráfico de progreso general:', error);
    }
}

// Función para crear gráfico de progreso por curso
function createCourseProgressChart() {
    try {
        const canvas = document.getElementById('courseProgressChart');
        if (!canvas) {
            console.log('Canvas de progreso por curso no encontrado');
            return;
        }
        
        // Configurar canvas
        canvas.width = 400;
        canvas.height = 300;
        
        const ctx = canvas.getContext('2d');
        
        // Limpiar canvas
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        
        // Configurar gráfico de barras
        const barWidth = 40;
        const barSpacing = 40;
        const startX = 80;
        const startY = canvas.height - 80;
        const maxHeight = startY - 60;
        
        // Dibujar ejes
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.lineTo(startX, 40);
        ctx.moveTo(startX, startY);
        ctx.lineTo(canvas.width - 20, startY);
        ctx.stroke();
        
        // Dibujar barras
        courses.forEach((course, index) => {
            const x = startX + index * (barWidth + barSpacing);
            const barHeight = (course.progress / 100) * maxHeight;
            const y = startY - barHeight;
            
            // Barra de progreso
            ctx.fillStyle = course.progress === 100 ? '#28a745' : '#007bff';
            ctx.fillRect(x, y, barWidth, barHeight);
            
            // Porcentaje encima de la barra
            ctx.fillStyle = '#ffffff';
            ctx.font = 'bold 12px Arial';
            ctx.textAlign = 'center';
            ctx.fillText(course.progress + '%', x + barWidth / 2, y - 10);
            
            // Etiqueta del curso (dividida en múltiples líneas si es necesario)
            ctx.fillStyle = '#ffffff';
            ctx.font = '10px Arial';
            ctx.textAlign = 'center';
            
            const words = course.title.split(' ');
            const maxWordsPerLine = 2;
            const lineHeight = 12;
            
            for (let i = 0; i < words.length; i += maxWordsPerLine) {
                const line = words.slice(i, i + maxWordsPerLine).join(' ');
                const lineY = startY + 20 + (Math.floor(i / maxWordsPerLine) * lineHeight);
                ctx.fillText(line, x + barWidth / 2, lineY);
            }
        });
        
    } catch (error) {
        console.error('Error creando gráfico de progreso por curso:', error);
    }
}

// Función para crear gráficos de rendimiento
function createPerformanceCharts() {
    try {
        // Gráfico de velocidad de aprendizaje
        const learningSpeedCanvas = document.getElementById('learningSpeedChart');
        if (learningSpeedCanvas) {
            learningSpeedCanvas.width = 150;
            learningSpeedCanvas.height = 100;
            const ctx = learningSpeedCanvas.getContext('2d');
            drawSimpleBarChart(ctx, 85, learningSpeedCanvas.width, learningSpeedCanvas.height);
        }
        
        // Gráfico de retención
        const retentionCanvas = document.getElementById('retentionChart');
        if (retentionCanvas) {
            retentionCanvas.width = 150;
            retentionCanvas.height = 100;
            const ctx = retentionCanvas.getContext('2d');
            drawSimpleBarChart(ctx, 92, retentionCanvas.width, retentionCanvas.height);
        }
    } catch (error) {
        console.error('Error creando gráficos de rendimiento:', error);
    }
}

// Función para crear gráficos de tiempo
function createTimeCharts() {
    try {
        // Gráfico de actividad semanal
        const weeklyCanvas = document.getElementById('weeklyActivityChart');
        if (weeklyCanvas) {
            weeklyCanvas.width = 300;
            weeklyCanvas.height = 200;
            const ctx = weeklyCanvas.getContext('2d');
            drawWeeklyActivityChart(ctx, weeklyCanvas.width, weeklyCanvas.height);
        }
        
        // Gráfico de distribución del tiempo
        const breakdownCanvas = document.getElementById('timeBreakdownChart');
        if (breakdownCanvas) {
            breakdownCanvas.width = 200;
            breakdownCanvas.height = 200;
            const ctx = breakdownCanvas.getContext('2d');
            drawTimeBreakdownChart(ctx, breakdownCanvas.width, breakdownCanvas.height);
        }
    } catch (error) {
        console.error('Error creando gráficos de tiempo:', error);
    }
}

// Función auxiliar para dibujar gráfico de barras simple
function drawSimpleBarChart(ctx, value, width, height) {
    try {
        // Limpiar canvas
        ctx.clearRect(0, 0, width, height);
        
        // Configurar dimensiones
        const barWidth = width * 0.5;
        const maxBarHeight = height * 0.6;
        const barHeight = (value / 100) * maxBarHeight;
        const x = (width - barWidth) / 2;
        const y = height - barHeight - 30;
        
        // Dibujar barra de fondo
        ctx.fillStyle = '#444444';
        ctx.fillRect(x, height - maxBarHeight - 30, barWidth, maxBarHeight);
        
        // Dibujar barra de progreso
        ctx.fillStyle = value >= 80 ? '#28a745' : value >= 60 ? '#ffc107' : '#dc3545';
        ctx.fillRect(x, y, barWidth, barHeight);
        
        // Dibujar borde de la barra
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1;
        ctx.strokeRect(x, y, barWidth, barHeight);
        
        // Dibujar texto del valor
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 14px Arial';
        ctx.textAlign = 'center';
        ctx.fillText(value + '%', width / 2, height - 10);
        
        // Dibujar líneas de referencia
        ctx.strokeStyle = '#666666';
        ctx.lineWidth = 1;
        for (let i = 1; i <= 4; i++) {
            const refY = height - maxBarHeight - 30 + (maxBarHeight / 4) * i;
            ctx.beginPath();
            ctx.moveTo(x - 5, refY);
            ctx.lineTo(x, refY);
            ctx.stroke();
        }
        
    } catch (error) {
        console.error('Error dibujando gráfico de barras simple:', error);
    }
}

// Función para dibujar gráfico de actividad semanal
function drawWeeklyActivityChart(ctx, width, height) {
    try {
        // Limpiar canvas
        ctx.clearRect(0, 0, width, height);
        
        // Datos de actividad semanal (simulados)
        const weeklyData = [65, 78, 82, 75, 90, 85, 70];
        const days = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
        
        // Configurar dimensiones
        const barWidth = (width - 100) / weeklyData.length;
        const maxHeight = height - 80;
        const startX = 50;
        const startY = height - 50;
        
        // Dibujar ejes
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.lineTo(startX, 30);
        ctx.moveTo(startX, startY);
        ctx.lineTo(width - 30, startY);
        ctx.stroke();
        
        // Dibujar líneas de referencia horizontales
        ctx.strokeStyle = '#444444';
        ctx.lineWidth = 1;
        for (let i = 1; i <= 4; i++) {
            const y = startY - (maxHeight / 4) * i;
            ctx.beginPath();
            ctx.moveTo(startX, y);
            ctx.lineTo(width - 30, y);
            ctx.stroke();
        }
        
        // Dibujar barras
        weeklyData.forEach((value, index) => {
            const x = startX + index * barWidth + barWidth / 2;
            const barHeight = (value / 100) * maxHeight;
            const y = startY - barHeight;
            
            // Barra de actividad
            ctx.fillStyle = value >= 80 ? '#28a745' : value >= 60 ? '#ffc107' : '#007bff';
            ctx.fillRect(x - barWidth / 2, y, barWidth - 4, barHeight);
            
            // Etiqueta del día
            ctx.fillStyle = '#ffffff';
            ctx.font = 'bold 12px Arial';
            ctx.textAlign = 'center';
            ctx.fillText(days[index], x, startY + 20);
            
            // Valor de actividad
            ctx.fillStyle = '#ffffff';
            ctx.font = 'bold 11px Arial';
            ctx.fillText(value + '%', x, y - 8);
        });
        
        // Dibujar título del eje Y
        ctx.fillStyle = '#ffffff';
        ctx.font = '12px Arial';
        ctx.textAlign = 'center';
        ctx.save();
        ctx.translate(20, height / 2);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText('Actividad (%)', 0, 0);
        ctx.restore();
        
    } catch (error) {
        console.error('Error dibujando gráfico de actividad semanal:', error);
    }
}

// Función para dibujar gráfico de distribución del tiempo
function drawTimeBreakdownChart(ctx, width, height) {
    try {
        // Limpiar canvas
        ctx.clearRect(0, 0, width, height);
        
        // Datos de distribución del tiempo (simulados)
        const timeData = [
            { label: 'Videos', value: 40, color: '#007bff' },
            { label: 'Lecturas', value: 25, color: '#28a745' },
            { label: 'Ejercicios', value: 20, color: '#ffc107' },
            { label: 'Proyectos', value: 15, color: '#dc3545' }
        ];
        
        // Configurar gráfico circular
        const centerX = width / 2;
        const centerY = height / 2;
        const radius = Math.min(width, height) / 2 - 30;
        
        let currentAngle = -Math.PI / 2;
        const total = timeData.reduce((sum, item) => sum + item.value, 0);
        
        // Dibujar sectores
        timeData.forEach(item => {
            const sliceAngle = (item.value / total) * 2 * Math.PI;
            
            ctx.beginPath();
            ctx.moveTo(centerX, centerY);
            ctx.arc(centerX, centerY, radius, currentAngle, currentAngle + sliceAngle);
            ctx.closePath();
            ctx.fillStyle = item.color;
            ctx.fill();
            
            // Borde del sector
            ctx.strokeStyle = '#fff';
            ctx.lineWidth = 2;
            ctx.stroke();
            
            currentAngle += sliceAngle;
        });
        
        // Dibujar etiquetas y leyenda
        const legendStartY = centerY + radius + 20;
        const legendSpacing = 25;
        
        timeData.forEach((item, index) => {
            // Calcular el ángulo medio del sector para la etiqueta interna
            const sliceAngle = (item.value / total) * 2 * Math.PI;
            const midAngle = currentAngle - sliceAngle / 2;
            const labelRadius = radius * 0.6;
            const labelX = centerX + Math.cos(midAngle) * labelRadius;
            const labelY = centerY + Math.sin(midAngle) * labelRadius;
            
            // Etiqueta interna con porcentaje
            ctx.fillStyle = '#ffffff';
            ctx.font = 'bold 10px Arial';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(item.value + '%', labelX, labelY);
            
            // Leyenda externa
            const legendY = legendStartY + index * legendSpacing;
            
            // Cuadrado de color
            ctx.fillStyle = item.color;
            ctx.fillRect(centerX - 60, legendY - 8, 16, 16);
            
            // Texto de la leyenda
            ctx.fillStyle = '#ffffff';
            ctx.font = '12px Arial';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(item.label, centerX - 40, legendY);
        });
        
    } catch (error) {
        console.error('Error dibujando gráfico de distribución del tiempo:', error);
    }
}

// Función para llenar la lista de progreso por curso
function populateCourseProgressList() {
    try {
        const progressList = document.getElementById('courseProgressList');
        if (!progressList) return;
        
        progressList.innerHTML = '';
        
        // Datos mejorados para cada curso
        const enhancedCourseData = courses.map(course => {
            const timeRemaining = course.duration.split(' ')[0] - Math.floor((course.progress / 100) * course.duration.split(' ')[0]);
            const nextTask = getNextTask(course);
            const lastActivity = getLastActivity(course);
            const performance = getPerformanceScore(course);
            
            return {
                ...course,
                timeRemaining: Math.max(0, timeRemaining),
                nextTask,
                lastActivity,
                performance
            };
        });
        
        enhancedCourseData.forEach(course => {
            const progressItem = document.createElement('div');
            progressItem.className = 'progress-item';
            progressItem.innerHTML = `
                <div class="progress-item-info">
                    <div class="progress-item-title">
                        <h6>${escapeHtml(course.title)}</h6>
                        <span class="instructor-name">${escapeHtml(course.instructor)}</span>
                    </div>
                    <div class="progress-item-details">
                        <span class="difficulty-badge ${escapeHtml(course.difficulty.toLowerCase())}">${escapeHtml(course.difficulty)}</span>
                        <span class="time-remaining">${course.timeRemaining}h restantes</span>
                    </div>
                </div>
                <div class="progress-item-bar">
                    <div class="progress-item-fill" style="width: ${course.progress}%"></div>
                    <span class="progress-item-percentage">${course.progress}%</span>
                </div>
                <div class="progress-item-actions">
                    <div class="next-task">
                        <small class="text-muted">Próxima tarea:</small>
                        <span class="task-name">${escapeHtml(course.nextTask)}</span>
                    </div>
                    <div class="performance-score">
                        <span class="score-label">Rendimiento:</span>
                        <span class="score-value ${getPerformanceClass(course.performance)}">${course.performance}%</span>
                    </div>
                </div>
            `;
            progressList.appendChild(progressItem);
        });
        
    } catch (error) {
        console.error('Error llenando lista de progreso por curso:', error);
    }
}

// Función auxiliar para obtener la próxima tarea
function getNextTask(course) {
    const tasks = course.tasks || [];
    if (tasks.length === 0) return 'No hay tareas pendientes';
    
    // Simular progreso de tareas basado en el progreso del curso
    const completedTasks = Math.floor((course.progress / 100) * tasks.length);
    const nextTaskIndex = Math.min(completedTasks, tasks.length - 1);
    
    return tasks[nextTaskIndex] || 'Curso completado';
}

// Función auxiliar para obtener la última actividad
function getLastActivity(course) {
    const activities = [
        'Completaste un módulo',
        'Enviaste una tarea',
        'Participaste en el foro',
        'Viste un video',
        'Completaste un quiz',
        'Iniciaste una lección'
    ];
    
    const randomActivity = activities[Math.floor(Math.random() * activities.length)];
    const timeAgo = getRandomTimeAgo();
    
    return `${randomActivity} ${timeAgo}`;
}

// Función auxiliar para obtener tiempo aleatorio
function getRandomTimeAgo() {
    const times = [
        'hace 30 minutos',
        'hace 1 hora',
        'hace 2 horas',
        'hace 1 día',
        'hace 2 días',
        'hace 1 semana'
    ];
    
    return times[Math.floor(Math.random() * times.length)];
}

// Función auxiliar para calcular score de rendimiento
function getPerformanceScore(course) {
    // Basado en progreso, dificultad y rating
    let baseScore = course.progress;
    
    // Bonus por dificultad
    if (course.difficulty === 'Avanzado') baseScore += 10;
    else if (course.difficulty === 'Intermedio') baseScore += 5;
    
    // Bonus por rating
    if (course.rating >= 4.5) baseScore += 15;
    else if (course.rating >= 4.0) baseScore += 10;
    
    return Math.min(100, Math.max(0, Math.round(baseScore)));
}

// Función auxiliar para obtener clase CSS del rendimiento
function getPerformanceClass(score) {
    if (score >= 90) return 'excellent';
    if (score >= 80) return 'good';
    if (score >= 70) return 'average';
    if (score >= 60) return 'below-average';
    return 'poor';
}

// Función para manejar notas
function addNote() {
    if (selectedCourse) {
        const noteText = prompt('Agregar nota para este curso:');
        if (noteText && noteText.trim()) {
            const notes = JSON.parse(localStorage.getItem(`courseNotes_${selectedCourse.id}`) || '[]');
            const newNote = {
                id: Date.now(),
                text: noteText.trim(),
                date: new Date().toISOString()
            };
            notes.push(newNote);
            localStorage.setItem(`courseNotes_${selectedCourse.id}`, JSON.stringify(notes));
            loadCourseNotes(selectedCourse.id);
            showNotification('Nota agregada exitosamente');
        }
    }
}

// Función para cargar notas
function loadCourseNotes(courseId) {
    const notesList = document.getElementById('notesList');
    if (!notesList) return;
    
    const notes = JSON.parse(localStorage.getItem(`courseNotes_${courseId}`) || '[]');
    
    if (notes.length === 0) {
        notesList.innerHTML = '<p class="text-muted text-center">No hay notas para este curso</p>';
    } else {
        notesList.innerHTML = notes.map(note => `
            <div class="note-item">
                <div class="note-content">${escapeHtml(note.text)}</div>
                <div class="note-date">${new Date(note.date).toLocaleDateString()}</div>
                <button class="btn btn-sm btn-outline-danger" data-note-id="${Number(note.id)}">
                    <i class="fas fa-trash"></i>
                </button>
            </div>
        `).join('');
        notesList.querySelectorAll('[data-note-id]').forEach(btn => {
            btn.addEventListener('click', () => deleteNote(courseId, Number(btn.dataset.noteId)));
        });
    }
}

// Función para eliminar nota
function deleteNote(courseId, noteId) {
    const notes = JSON.parse(localStorage.getItem(`courseNotes_${courseId}`) || '[]');
    const updatedNotes = notes.filter(note => note.id !== noteId);
    localStorage.setItem(`courseNotes_${courseId}`, JSON.stringify(updatedNotes));
    loadCourseNotes(courseId);
    showNotification('Nota eliminada');
}

// Función para manejar favoritos
function toggleFavorite(courseId) {
    const course = catalog.find(c => c.id === courseId);
    if (course) {
        course.favorite = !course.favorite;
        const enrolledCopy = courses.find(c => c.id === courseId);
        if (enrolledCopy) enrolledCopy.favorite = course.favorite;
        renderCourses(false);
        saveState();
        
        const message = course.favorite ? 'Agregado a favoritos' : 'Removido de favoritos';
        showNotification(message);
    }
}

// Función para iniciar curso
function startCourse() {
    if (selectedCourse) {
        showNotification(`Iniciando ${selectedCourse.title}...`, 'info');
        // Aquí se implementaría la lógica para iniciar el curso
        setTimeout(() => {
            showNotification(`¡Bienvenido a ${selectedCourse.title}!`);
        }, 1000);
    }
}

// Preferencias locales (vista, filtro, búsqueda, favoritos). El progreso y las
// inscripciones NO se guardan aquí: vienen siempre de la API.
const PREFS_KEY = 'coursesPrefs.v2';

function loadPrefs() {
    try { return JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch (_) { return {}; }
}

function saveState() {
    const favorites = catalog.filter(c => c.favorite).map(c => c.id);
    localStorage.setItem(PREFS_KEY, JSON.stringify({ currentView, currentFilter, currentSearch, favorites }));
}

// Restaura preferencias antes de cargar datos; applyFilters() se llama tras la carga.
function loadSavedState() {
    localStorage.removeItem('coursesState'); // datos de la demo anterior (progreso simulado)
    const prefs = loadPrefs();
    currentView   = prefs.currentView   || 'grid';
    currentFilter = prefs.currentFilter || 'all';
    currentSearch = prefs.currentSearch || '';
    setView(currentView);
    document.querySelectorAll('.filter-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.filter === currentFilter);
    });
    if (courseSearch) courseSearch.value = currentSearch;
}

// Función para limpiar filtros
function clearFilters() {
    currentSearch = '';
    currentFilter = 'all';
    if (courseSearch) {
        courseSearch.value = '';
    }
    document.querySelectorAll('.filter-btn').forEach(btn => btn.classList.remove('active'));
    const allFilterBtn = document.querySelector('.filter-btn[data-filter="all"]');
    if (allFilterBtn) {
        allFilterBtn.classList.add('active');
    }
    applyFilters();
    showNotification('Filtros limpiados');
}

// Función para manejar el cierre de modales
function closeModal(modal) {
    modal.classList.remove('active');
    document.body.style.overflow = '';
    
    const modalContent = modal.querySelector('.modal-content');
    if (modalContent) {
        modalContent.style.transform = 'translateY(20px) scale(0.95)';
    }
}

function closeAllModals() {
    document.querySelectorAll('.course-details-modal, .certificate-modal, .analytics-modal').forEach(modal => {
        closeModal(modal);
    });
}

// Función para manejar el cierre específico de modales
function closeCourseModal() {
    const modal = document.getElementById('courseDetailsModal');
    if (modal) {
        closeModal(modal);
    }
}

// Exportar funciones para acceso global
window.continueCourse = continueCourse;
window.openCourseModal = openCourseModal;
window.closeCourseModal = closeCourseModal;
window.clearFilters = clearFilters;
window.toggleFavorite = toggleFavorite;
window.startCourse = startCourse;
window.addNote = addNote;
window.deleteNote = deleteNote;
window.flipCard = flipCard;
window.flipCardBack = flipCardBack;
window.showCourseAnalytics = showCourseAnalytics;
window.closeAnalyticsModal = closeAnalyticsModal;
window.cleanupAnalyticsModal = cleanupAnalyticsModal;

// Inicialización final
console.log('Courses.js enhanced version loaded successfully!');

// Función para generar actividad reciente dinámica
function generateRecentActivity() {
    try {
        const activityList = document.querySelector('.activity-list');
        if (!activityList) return;
        
        // Limpiar contenido existente
        activityList.innerHTML = '';
        
        // Generar actividades basadas en los cursos del usuario
        const activities = generateUserActivities();
        
        activities.forEach(activity => {
            const activityItem = document.createElement('div');
            activityItem.className = 'activity-item';
            activityItem.innerHTML = `
                <div class="activity-icon ${activity.type}">
                    <i class="${activity.icon}"></i>
                </div>
                <div class="activity-content">
                    <span class="activity-title">${escapeHtml(activity.title)}</span>
                    <span class="activity-time">${escapeHtml(activity.time)}</span>
                    ${activity.details ? `<small class="activity-details">${escapeHtml(activity.details)}</small>` : ''}
                </div>
            `;
            activityList.appendChild(activityItem);
        });
        
    } catch (error) {
        console.error('Error generando actividad reciente:', error);
    }
}

// Función para generar actividades del usuario
function generateUserActivities() {
    const activities = [];
    
    // Actividades basadas en progreso de cursos
    courses.forEach(course => {
        if (course.progress > 0) {
            // Actividad de progreso
            if (course.progress === 100) {
                activities.push({
                    type: 'success',
                    icon: 'fas fa-trophy',
                    title: `¡Completaste ${course.title}!`,
                    time: getRandomTimeAgo(),
                    details: `Calificación: ${course.rating}/5.0`
                });
            } else if (course.progress >= 50) {
                activities.push({
                    type: 'info',
                    icon: 'fas fa-play',
                    title: `Continuaste ${course.title}`,
                    time: getRandomTimeAgo(),
                    details: `Progreso: ${course.progress}%`
                });
            } else if (course.progress >= 25) {
                activities.push({
                    type: 'info',
                    icon: 'fas fa-book-open',
                    title: `Iniciaste ${course.title}`,
                    time: getRandomTimeAgo(),
                    details: `Dificultad: ${course.difficulty}`
                });
            }
        }
    });
    
    // Actividades de logros
    const totalProgress = courses.reduce((sum, c) => sum + c.progress, 0) / courses.length;
    if (totalProgress >= 75) {
        activities.push({
            type: 'success',
            icon: 'fas fa-star',
            title: '¡Logro desbloqueado: Estudiante Avanzado!',
            time: getRandomTimeAgo(),
            details: 'Completaste el 75% de tus cursos'
        });
    }
    
    if (totalProgress >= 50) {
        activities.push({
            type: 'info',
            icon: 'fas fa-medal',
            title: '¡Logro desbloqueado: Estudiante Dedicado!',
            time: getRandomTimeAgo(),
            details: 'Completaste el 50% de tus cursos'
        });
    }
    
    // Actividades de tiempo de estudio
    const totalHours = courses.reduce((sum, c) => {
        const hours = parseInt(c.duration.split(' ')[0]);
        return sum + (isNaN(hours) ? 0 : hours);
    }, 0);
    
    if (totalHours >= 20) {
        activities.push({
            type: 'warning',
            icon: 'fas fa-clock',
            title: 'Recordatorio: Revisa tu progreso semanal',
            time: 'Hoy',
            details: 'Llevas más de 20 horas estudiando'
        });
    }
    
    // Actividades de calificaciones
    const averageRating = courses.reduce((sum, c) => sum + c.rating, 0) / courses.length;
    if (averageRating >= 4.5) {
        activities.push({
            type: 'success',
            icon: 'fas fa-award',
            title: '¡Excelente rendimiento académico!',
            time: getRandomTimeAgo(),
            details: `Promedio: ${averageRating.toFixed(1)}/5.0`
        });
    }
    
    // Ordenar por tiempo (más recientes primero)
    activities.sort((a, b) => {
        const timeOrder = { 'Hoy': 0, 'hace 30 minutos': 1, 'hace 1 hora': 2, 'hace 2 horas': 3, 'hace 1 día': 4, 'hace 2 días': 5, 'hace 1 semana': 6 };
        return timeOrder[a.time] - timeOrder[b.time];
    });
    
    // Limitar a 6 actividades
    return activities.slice(0, 6);
}

// Función para limpiar el modal cuando se cambia de página
function cleanupAnalyticsModal() {
    const modal = document.getElementById('analyticsModal');
    if (modal) {
        // Remover todas las clases
        modal.classList.remove('active', 'has-scroll');
        modal.style.display = 'none';
        modal.style.opacity = '0';
        modal.style.visibility = 'hidden';
        
        // Restaurar scroll del body
        document.body.classList.remove('modal-open');
        document.body.style.overflow = '';
        
        // Limpiar clases de scroll del contenido
        const contentWrapper = modal.querySelector('.analytics-content-wrapper');
        if (contentWrapper) {
            contentWrapper.classList.remove('has-scroll', 'scroll-at-top', 'scroll-at-bottom');
        }
        
        console.log('Modal de analytics limpiado correctamente');
    }
}

// Agregar listener para limpiar el modal cuando se cambia de página
window.addEventListener('beforeunload', cleanupAnalyticsModal);

// Agregar listener para limpiar el modal cuando se navega
window.addEventListener('popstate', cleanupAnalyticsModal);