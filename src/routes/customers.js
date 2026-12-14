const express = require('express');
const router = express.Router();
const { pool } = require('../db');

router.get('/', async (req, res) => {
  try {
    const { customer_type } = req.query;
    let query = 'SELECT * FROM customers';
    let params = [];
    if (customer_type) {
      query += ' WHERE customer_type = $1';
      params.push(customer_type);
    }
    query += ' ORDER BY name ASC';
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/', async (req, res) => {
  const { name, phone, customer_type, address, area, gstin, state } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO customers (name, phone, customer_type, address, area, gstin, state)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [name, phone, customer_type || 'REGULAR', address, area || null, gstin ? String(gstin).trim().toUpperCase() : null, state || null]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/:id', async (req, res) => {
  const { id } = req.params;
  const { name, phone, customer_type, address, area, gstin, state } = req.body;
  try {
    const result = await pool.query(
      `UPDATE customers SET name=$1, phone=$2, customer_type=$3, address=$4, area=$5, gstin=$6, state=$7 WHERE id=$8 RETURNING *`,
      [name, phone, customer_type, address, area || null, gstin ? String(gstin).trim().toUpperCase() : null, state || null, id]
    );
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM customers WHERE id = $1', [req.params.id]);
    res.json({ message: 'Customer deleted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;