const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const { authenticateToken } = require('../middleware/auth');

router.use(authenticateToken);

// GET all helpers
router.get('/', async (req, res) => {
  try {
    const { staff_id } = req.query;
    let query = `SELECT sh.*, s.name as staff_name FROM staff_helpers sh JOIN staff s ON sh.staff_id = s.id`;
    let params = [];
    if (staff_id) {
      query += ` WHERE sh.staff_id = $1`;
      params.push(staff_id);
    }
    query += ' ORDER BY sh.id DESC';
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST new helper
router.post('/', async (req, res) => {
  const { staff_id, warehouse_id, helper_name, helper_phone, role_note } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO staff_helpers (staff_id, warehouse_id, helper_name, helper_phone, role_note) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [staff_id, warehouse_id, helper_name, helper_phone, role_note]
    );
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET all expenses
router.get('/expenses', async (req, res) => {
  try {
    const { staff_id } = req.query;
    let query = `
      SELECT se.*, sh.helper_name, s.name as staff_name
      FROM staff_expenses se
      JOIN staff s ON se.staff_id = s.id
      LEFT JOIN staff_helpers sh ON se.helper_id = sh.id
    `;
    let params = [];
    if (staff_id) {
      query += ` WHERE se.staff_id = $1`;
      params.push(staff_id);
    }
    query += ' ORDER BY se.expense_date DESC, se.id DESC';
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST new expense
router.post('/expenses', async (req, res) => {
  const { staff_id, helper_id, warehouse_id, expense_type, amount, notes, expense_date } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO staff_expenses (staff_id, helper_id, warehouse_id, expense_type, amount, notes, expense_date) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [staff_id, helper_id || null, warehouse_id, expense_type, amount, notes, expense_date || new Date()]
    );
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;