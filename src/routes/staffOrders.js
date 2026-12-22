const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const { authenticateToken, requireAdmin } = require('../middleware/auth');

router.use(authenticateToken);

// POST a new staff order
router.post('/', async (req, res) => {
  const { staff_id, staff_name, staff_phone, native, shop_name, shop_owner_info, items } = req.body;
  if (!items || items.length === 0) {
    return res.status(400).json({ error: 'Order must contain at least one item.' });
  }
  try {
    const result = await pool.query(
      `INSERT INTO staff_orders (staff_id, staff_name, staff_phone, native, shop_name, shop_owner_info, items)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [staff_id, staff_name, staff_phone, native, shop_name, shop_owner_info, JSON.stringify(items)]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET staff orders (filtered by staff_id if provided)
router.get('/', async (req, res) => {
  const { staff_id } = req.query;
  try {
    let query = 'SELECT * FROM staff_orders';
    let params = [];
    if (staff_id) {
      query += ' WHERE staff_id = $1';
      params.push(staff_id);
    }
    query += ' ORDER BY created_at DESC';
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH status (Admin only)
router.patch('/:id/status', requireAdmin, async (req, res) => {
  const { status } = req.body;
  if (!['CONFIRMED', 'REJECTED'].includes(status)) {
    return res.status(400).json({ error: 'Invalid status' });
  }
  try {
    const result = await pool.query(
      `UPDATE staff_orders SET status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING *`,
      [status, req.params.id]
    );
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;