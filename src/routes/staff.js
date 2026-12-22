const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const { pool } = require('../db');
const { authenticateToken, requireAdmin } = require('../middleware/auth');

router.use(authenticateToken);
router.use(requireAdmin);

const normalizeOptional = (val) => {
  if (val === undefined || val === null) return null;
  const trimmed = String(val).trim();
  return trimmed.length > 0 ? trimmed : null;
};

router.get('/', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT s.id, s.name, s.phone, s.username, s.email, s.role, s.warehouse_id, s.is_active, s.created_at, w.name as warehouse_name
      FROM staff s
      LEFT JOIN warehouses w ON s.warehouse_id = w.id
      ORDER BY s.id ASC
    `);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/', async (req, res) => {
  const { name, phone, username, email, role, warehouse_id, password, is_active } = req.body;
  const cleanName = typeof name === 'string' ? name.trim() : '';
  const cleanPhone = typeof phone === 'string' ? phone.trim() : '';
  const cleanUsername = normalizeOptional(username);
  const cleanEmail = normalizeOptional(email);

  if (!cleanName || !cleanPhone) {
    return res.status(400).json({ error: 'Name and mobile number are required' });
  }
  if (!password) {
    return res.status(400).json({ error: 'Password is required for new staff' });
  }

  try {
    const password_hash = await bcrypt.hash(password, 10);
    const result = await pool.query(
      `INSERT INTO staff (name, phone, username, email, role, warehouse_id, password_hash, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8, true))
       RETURNING id, name, phone, username, email, role, warehouse_id, is_active, created_at`,
      [cleanName, cleanPhone, cleanUsername, cleanEmail, role || 'CASHIER', warehouse_id || null, password_hash, is_active]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    if (err.code === '23505') {
      return res.status(400).json({ error: 'Mobile number or username already exists' });
    }
    res.status(500).json({ error: err.message });
  }
});

router.put('/:id', async (req, res) => {
  const { id } = req.params;
  const { name, phone, username, email, role, warehouse_id, password, is_active } = req.body;
  const cleanName = typeof name === 'string' ? name.trim() : '';
  const cleanPhone = typeof phone === 'string' ? phone.trim() : '';
  const cleanUsername = username !== undefined ? normalizeOptional(username) : undefined;
  const cleanEmail = email !== undefined ? normalizeOptional(email) : undefined;

  if (!cleanName || !cleanPhone) {
    return res.status(400).json({ error: 'Name and mobile number are required' });
  }

  try {
    let query, params;
    if (password) {
      const password_hash = await bcrypt.hash(password, 10);
      query = `UPDATE staff
               SET name=$1, phone=$2,
                   username = CASE WHEN $3::boolean THEN $4 ELSE username END,
                   email = CASE WHEN $5::boolean THEN $6 ELSE email END,
                   role=$7, warehouse_id=$8, password_hash=$9,
                   is_active = COALESCE($10, is_active)
               WHERE id=$11
               RETURNING id, name, phone, username, email, role, warehouse_id, is_active, created_at`;
      params = [
        cleanName,
        cleanPhone,
        cleanUsername !== undefined,
        cleanUsername ?? null,
        cleanEmail !== undefined,
        cleanEmail ?? null,
        role || 'CASHIER',
        warehouse_id || null,
        password_hash,
        is_active === undefined ? null : Boolean(is_active),
        id,
      ];
    } else {
      query = `UPDATE staff
               SET name=$1, phone=$2,
                   username = CASE WHEN $3::boolean THEN $4 ELSE username END,
                   email = CASE WHEN $5::boolean THEN $6 ELSE email END,
                   role=$7, warehouse_id=$8,
                   is_active = COALESCE($9, is_active)
               WHERE id=$10
               RETURNING id, name, phone, username, email, role, warehouse_id, is_active, created_at`;
      params = [
        cleanName,
        cleanPhone,
        cleanUsername !== undefined,
        cleanUsername ?? null,
        cleanEmail !== undefined,
        cleanEmail ?? null,
        role || 'CASHIER',
        warehouse_id || null,
        is_active === undefined ? null : Boolean(is_active),
        id,
      ];
    }
    const result = await pool.query(query, params);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Staff member not found' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    if (err.code === '23505') {
      return res.status(400).json({ error: 'Mobile number or username already exists' });
    }
    res.status(500).json({ error: err.message });
  }
});

router.patch('/:id/status', async (req, res) => {
  const { id } = req.params;
  const { is_active } = req.body;
  try {
    const result = await pool.query(
      `UPDATE staff SET is_active = $1 WHERE id = $2
       RETURNING id, name, phone, username, role, warehouse_id, is_active`,
      [Boolean(is_active), id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Staff member not found' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM staff WHERE id = $1', [req.params.id]);
    res.json({ message: 'Staff deleted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/:id/subscribe', async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE staff SET is_subscribed = true, subscribed_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING *`,
      [req.params.id]
    );
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
