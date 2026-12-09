const express = require('express');
const router = express.Router();
const { pool } = require('../db');

// GET all products with stock for a specific warehouse
router.get('/', async (req, res) => {
  const { warehouse_id } = req.query;
  try {
    if (warehouse_id) {
      const result = await pool.query(
        `SELECT p.*, COALESCE(ws.quantity, 0) as stock_quantity, ws.id as stock_id
         FROM products p
         LEFT JOIN warehouse_stock ws ON p.id = ws.product_id AND ws.warehouse_id = $1
         ORDER BY p.id DESC`,
        [warehouse_id]
      );
      res.json(result.rows);
    } else {
      const result = await pool.query('SELECT * FROM products ORDER BY id DESC');
      res.json(result.rows);
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST new product
router.post('/', async (req, res) => {
  const { title, category, buy_rate, sell_rate, fav_rate, image_url, warehouse_id, initial_stock } = req.body;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const prodRes = await client.query(
      `INSERT INTO products (title, category, buy_rate, sell_rate, fav_rate, image_url)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [title, category, buy_rate || 0, sell_rate || 0, fav_rate || 0, image_url]
    );
    const productId = prodRes.rows[0].id;

    // Insert 0 stock for all warehouses
    await client.query(`
      INSERT INTO warehouse_stock (warehouse_id, product_id, quantity)
      SELECT id, $1, 0 FROM warehouses
    `, [productId]);

    // Update stock for specified warehouse if provided
    if (warehouse_id && initial_stock) {
      await client.query(
        `UPDATE warehouse_stock SET quantity = $1 WHERE warehouse_id = $2 AND product_id = $3`,
        [initial_stock, warehouse_id, productId]
      );
    }

    await client.query('COMMIT');
    res.status(201).json(prodRes.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// PUT update product
router.put('/:id', async (req, res) => {
  const { id } = req.params;
  const { title, category, buy_rate, sell_rate, fav_rate, image_url, warehouse_id, stock_quantity } = req.body;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `UPDATE products
       SET title=$1, category=$2, buy_rate=$3, sell_rate=$4, fav_rate=$5, image_url=$6
       WHERE id=$7 RETURNING *`,
      [title, category, buy_rate, sell_rate, fav_rate, image_url, id]
    );

    if (warehouse_id && stock_quantity !== undefined) {
      await client.query(
        `INSERT INTO warehouse_stock (warehouse_id, product_id, quantity)
         VALUES ($1, $2, $3)
         ON CONFLICT (warehouse_id, product_id)
         DO UPDATE SET quantity = EXCLUDED.quantity`,
        [warehouse_id, id, stock_quantity]
      );
    }

    await client.query('COMMIT');
    res.json(result.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// DELETE product
router.delete('/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM products WHERE id = $1', [req.params.id]);
    res.json({ message: 'Product deleted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;