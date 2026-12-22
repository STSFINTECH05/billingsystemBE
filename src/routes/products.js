const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const { authenticateToken, requireAdmin } = require('../middleware/auth');

router.use(authenticateToken);

const normalizeCode = (code) => {
  if (code === undefined || code === null) return null;
  const trimmed = String(code).trim();
  return trimmed.length > 0 ? trimmed : null;
};

// GET all products with stock for a specific warehouse
router.get('/', async (req, res) => {
  const { warehouse_id, search } = req.query;
  try {
    const params = [];
    const whereClauses = [];

    if (search && String(search).trim()) {
      const term = `%${String(search).trim()}%`;
      params.push(term);
      const idx = params.length;
      whereClauses.push(`(p.title ILIKE $${idx} OR COALESCE(p.code, '') ILIKE $${idx} OR CAST(p.id AS TEXT) = $${idx + 1})`);
      params.push(String(search).trim());
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    if (warehouse_id) {
      params.push(warehouse_id);
      const whIdx = params.length;
      const result = await pool.query(
        `SELECT p.*, COALESCE(ws.quantity, 0) as stock_quantity, ws.id as stock_id
         FROM products p
         LEFT JOIN warehouse_stock ws ON p.id = ws.product_id AND ws.warehouse_id = $${whIdx}
         ${whereSql}
         ORDER BY p.id DESC`,
        params
      );
      res.json(result.rows);
    } else {
      const result = await pool.query(
        `SELECT * FROM products p ${whereSql} ORDER BY p.id DESC`,
        params
      );
      res.json(result.rows);
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST new product
router.post('/', requireAdmin, async (req, res) => {
  const { code, title, category, buy_rate, sell_rate, fav_rate, image_url, warehouse_id, initial_stock, stock_quantity, hsn_code, mrp, pcs_per_case, gst_percent } = req.body;
  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  if (!cleanTitle) {
    return res.status(400).json({ error: 'Product name is required' });
  }

  const buyRate = Math.max(0, parseFloat(buy_rate || 0) || 0);
  const sellRate = Math.max(0, parseFloat(sell_rate || 0) || 0);
  const favRate = Math.max(0, parseFloat(fav_rate !== undefined && fav_rate !== '' ? fav_rate : sellRate) || 0);
  const initialQty = Math.max(0, parseInt(initial_stock !== undefined && initial_stock !== '' ? initial_stock : (stock_quantity || 0), 10) || 0);
  const cleanCode = normalizeCode(code);
  const cleanHsn = normalizeCode(hsn_code);
  const parsedMrp = mrp !== undefined && mrp !== null && mrp !== '' ? Math.max(0, parseFloat(mrp) || 0) : null;
  const parsedPcsPerCase = Math.max(0, parseInt(pcs_per_case || 0, 10) || 0);
  const parsedGst = Math.max(0, parseFloat(gst_percent || 0) || 0);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const prodRes = await client.query(
      `INSERT INTO products (code, title, category, buy_rate, sell_rate, fav_rate, image_url, hsn_code, mrp, pcs_per_case, gst_percent)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
      [cleanCode, cleanTitle, category || 'General', buyRate, sellRate, favRate, image_url || null, cleanHsn, parsedMrp, parsedPcsPerCase, parsedGst]
    );
    const product = prodRes.rows[0];

    // Insert 0 stock for all warehouses
    await client.query(`
      INSERT INTO warehouse_stock (warehouse_id, product_id, quantity)
      SELECT id, $1, 0 FROM warehouses
      ON CONFLICT (warehouse_id, product_id) DO NOTHING
    `, [product.id]);

    // Update stock for specified warehouse if provided
    if (warehouse_id) {
      await client.query(
        `INSERT INTO warehouse_stock (warehouse_id, product_id, quantity)
         VALUES ($1, $2, $3)
         ON CONFLICT (warehouse_id, product_id)
         DO UPDATE SET quantity = EXCLUDED.quantity`,
        [warehouse_id, product.id, initialQty]
      );
      product.stock_quantity = initialQty;
    }

    await client.query('COMMIT');
    res.status(201).json(product);
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') {
      return res.status(400).json({ error: 'Product code/number already exists. Please use a unique code.' });
    }
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// PUT update product
router.put('/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { code, title, category, buy_rate, sell_rate, fav_rate, image_url, warehouse_id, stock_quantity, hsn_code, mrp, pcs_per_case, gst_percent } = req.body;
  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  if (!cleanTitle) {
    return res.status(400).json({ error: 'Product name is required' });
  }

  const buyRate = Math.max(0, parseFloat(buy_rate || 0) || 0);
  const sellRate = Math.max(0, parseFloat(sell_rate || 0) || 0);
  const favRate = Math.max(0, parseFloat(fav_rate !== undefined && fav_rate !== '' ? fav_rate : sellRate) || 0);
  const cleanCode = code !== undefined ? normalizeCode(code) : undefined;
  const cleanHsn = hsn_code !== undefined ? normalizeCode(hsn_code) : undefined;
  const parsedMrp = mrp !== undefined ? (mrp !== null && mrp !== '' ? Math.max(0, parseFloat(mrp) || 0) : null) : undefined;
  const parsedPcsPerCase = pcs_per_case !== undefined ? Math.max(0, parseInt(pcs_per_case || 0, 10) || 0) : undefined;
  const parsedGst = gst_percent !== undefined ? Math.max(0, parseFloat(gst_percent || 0) || 0) : undefined;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `UPDATE products
       SET code = CASE WHEN $1::boolean THEN $2 ELSE code END,
           title = $3,
           category = $4,
           buy_rate = $5,
           sell_rate = $6,
           fav_rate = $7,
           image_url = $8,
           hsn_code = CASE WHEN $9::boolean THEN $10 ELSE hsn_code END,
           mrp = CASE WHEN $11::boolean THEN $12 ELSE mrp END,
           pcs_per_case = CASE WHEN $13::boolean THEN $14 ELSE pcs_per_case END,
           gst_percent = CASE WHEN $15::boolean THEN $16 ELSE gst_percent END
       WHERE id = $17 RETURNING *`,
      [
        cleanCode !== undefined, cleanCode ?? null,
        cleanTitle,
        category || 'General',
        buyRate,
        sellRate,
        favRate,
        image_url || null,
        cleanHsn !== undefined, cleanHsn ?? null,
        parsedMrp !== undefined, parsedMrp ?? null,
        parsedPcsPerCase !== undefined, parsedPcsPerCase ?? 0,
        parsedGst !== undefined, parsedGst ?? 0,
        id
      ]
    );

    if (result.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Product not found' });
    }

    const updated = result.rows[0];
    if (warehouse_id && stock_quantity !== undefined && stock_quantity !== '') {
      const safeQty = Math.max(0, parseInt(stock_quantity, 10) || 0);
      await client.query(
        `INSERT INTO warehouse_stock (warehouse_id, product_id, quantity)
         VALUES ($1, $2, $3)
         ON CONFLICT (warehouse_id, product_id)
         DO UPDATE SET quantity = EXCLUDED.quantity`,
        [warehouse_id, id, safeQty]
      );
      updated.stock_quantity = safeQty;
    }

    await client.query('COMMIT');
    res.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') {
      return res.status(400).json({ error: 'Product code/number already exists. Please use a unique code.' });
    }
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// DELETE product
router.delete('/:id', requireAdmin, async (req, res) => {
  try {
    await pool.query('DELETE FROM products WHERE id = $1', [req.params.id]);
    res.json({ message: 'Product deleted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;