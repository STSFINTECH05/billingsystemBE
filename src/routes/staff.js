const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const { pool } = require('../db');

router.get('/', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT s.id, s.name, s.phone, s.role, s.warehouse_id, s.is_active, s.created_at, w.name as warehouse_name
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
  const { name, phone, role, warehouse_id, password, is_active } = req.body;
  try {
    const password_hash = password ? await bcrypt.hash(password, 10) : null;
    const result = await pool.query(
      `INSERT INTO staff (name, phone, role, warehouse_id, password_hash, is_active)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6, true)) RETURNING id, name, phone, role, warehouse_id, is_active`,
      [name, phone, role, warehouse_id || null, password_hash, is_active]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/:id', async (req, res) => {
  const { id } = req.params;
  const { name, phone, role, warehouse_id, password, is_active } = req.body;
  try {
    let query, params;
    if (password) {
      const password_hash = await bcrypt.hash(password, 10);
      query = `UPDATE staff SET name=$1, phone=$2, role=$3, warehouse_id=$4, password_hash=$5, is_active=$6 WHERE id=$7 RETURNING id, name, phone, role, warehouse_id, is_active`;
      params = [name, phone, role, warehouse_id || null, password_hash, is_active, id];
    } else {
      query = `UPDATE staff SET name=$1, phone=$2, role=$3, warehouse_id=$4, is_active=$5 WHERE id=$6 RETURNING id, name, phone, role, warehouse_id, is_active`;
      params = [name, phone, role, warehouse_id || null, is_active, id];
    }
    const result = await pool.query(query, params);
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