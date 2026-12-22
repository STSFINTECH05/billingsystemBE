const jwt = require('jsonwebtoken');
const { pool } = require('../db');

/**
 * Resolve JWT secret from environment without embedding fallback secrets in source code.
 */
const getJwtSecret = () => {
  const secret = process.env.JWT_SECRET;
  if (!secret || !String(secret).trim()) {
    throw new Error('JWT_SECRET environment variable is not configured.');
  }
  return secret;
};

/**
 * Resolve configured JWT token expiry duration.
 */
const getJwtExpiresIn = () => process.env.JWT_EXPIRES_IN || '1d';

/**
 * Authenticate Bearer JWT on protected routes and verify active staff state in DB.
 */
const authenticateToken = async (req, res, next) => {
  const authHeader = req.headers.authorization || req.headers.Authorization;
  if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required. Please log in.' });
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    return res.status(401).json({ error: 'Invalid authorization token.' });
  }

  try {
    const decoded = jwt.verify(token, getJwtSecret());
    if (!decoded || !decoded.role || decoded.id === undefined) {
      return res.status(401).json({ error: 'Malformed authentication token.' });
    }

    if (decoded.id === 'admin') {
      req.user = {
        id: 'admin',
        role: 'ADMIN',
        name: decoded.name || 'System Admin',
        phone: decoded.phone || process.env.ADMIN_PHONE || 'admin',
        warehouse_id: null,
      };
      return next();
    }

    const staffRes = await pool.query(
      `SELECT id, name, phone, username, email, role, warehouse_id, is_active
       FROM staff WHERE id = $1`,
      [decoded.id]
    );
    const staffRow = staffRes.rows[0];
    if (!staffRow) {
      return res.status(401).json({ error: 'Account no longer exists. Please log in again.' });
    }
    if (!staffRow.is_active) {
      return res.status(403).json({ error: 'Your account is disabled. Please contact Admin.' });
    }

    req.user = {
      id: staffRow.id,
      role: staffRow.role || 'CASHIER',
      name: staffRow.name,
      phone: staffRow.phone,
      username: staffRow.username,
      email: staffRow.email,
      warehouse_id: staffRow.warehouse_id,
    };
    return next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Session expired. Please log in again.' });
    }
    if (err.message && err.message.includes('JWT_SECRET')) {
      return res.status(500).json({ error: 'Server authentication configuration error.' });
    }
    return res.status(401).json({ error: 'Invalid authentication token.' });
  }
};

/**
 * Authorize only ADMIN role users.
 */
const requireAdmin = (req, res, next) => {
  if (!req.user || req.user.role !== 'ADMIN') {
    return res.status(403).json({ error: 'Forbidden: Administrator access required.' });
  }
  return next();
};

module.exports = {
  getJwtSecret,
  getJwtExpiresIn,
  authenticateToken,
  requireAdmin,
};
