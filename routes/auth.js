const express = require('express');
const bcrypt  = require('bcryptjs');
const jwt     = require('jsonwebtoken');
const router  = express.Router();
const { getDb } = require('../db/database');
const { publicUser, loadSessionUser, SESSION_COOKIE } = require('../lib/session-user');

const JWT_SECRET = process.env.JWT_SECRET || 'lumina-jwt-local-dev-secret-2024-z3m8n';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// POST /auth/login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ error: 'Email y contraseña son requeridos' });
    }
    if (!EMAIL_RE.test(email)) {
      return res.status(400).json({ error: 'Formato de email inválido' });
    }
    if (typeof password !== 'string' || password.length < 8) {
      return res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres' });
    }

    const db   = getDb();
    const user = db.prepare('SELECT * FROM users WHERE email = ? AND status = ?')
                   .get(email.toLowerCase().trim(), 'active');

    if (!user) {
      return res.status(401).json({ error: 'Credenciales inválidas' });
    }

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Credenciales inválidas' });
    }

    const sessionUser = publicUser(user);
    req.session.user = sessionUser;

    const token = jwt.sign(
      { userId: user.id, email: user.email, role: user.role },
      JWT_SECRET,
      { expiresIn: '24h' }
    );

    db.prepare('INSERT INTO activity_log (user_id, action, detail) VALUES (?, ?, ?)')
      .run(user.id, 'login', `Login desde ${req.ip}`);

    res.json({ success: true, user: sessionUser, token });

  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// POST /auth/logout
router.post('/logout', (req, res) => {
  req.session.destroy(err => {
    if (err) return res.status(500).json({ error: 'Error al cerrar sesión' });
    res.clearCookie(SESSION_COOKIE);
    res.json({ success: true });
  });
});

// GET /auth/check — re-reads the user from the DB (deactivated/deleted → logged out)
router.get('/check', (req, res) => {
  loadSessionUser(req, res, user => {
    if (user) res.json({ authenticated: true, user });
    else      res.json({ authenticated: false });
  });
});

module.exports = router;
