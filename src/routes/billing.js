const express = require('express');
const router = express.Router();
const { pool } = require('../db');

// GET /api/billing/summary
router.get('/summary', async (req, res) => {
  const { warehouse_id } = req.query;
  try {
    if (!warehouse_id) return res.status(400).json({ error: "warehouse_id is required" });

    const productsResult = await pool.query(`
      SELECT COUNT(p.id) as total_products,
             COUNT(CASE WHEN ws.quantity <= 0 THEN 1 END) as out_of_stock_count,
             SUM(p.buy_rate * ws.quantity) as inventory_buy_value
      FROM products p
      LEFT JOIN warehouse_stock ws ON p.id = ws.product_id
      WHERE ws.warehouse_id = $1
    `, [warehouse_id]);

    const salesResult = await pool.query(`
      SELECT COUNT(id) as todays_bill_count,
             COALESCE(SUM(grand_total), 0) as todays_revenue,
             COALESCE(SUM(total_profit), 0) as todays_profit
      FROM invoices
      WHERE warehouse_id = $1 AND DATE(created_at) = CURRENT_DATE
    `, [warehouse_id]);

    const totalProfitResult = await pool.query(`
      SELECT COALESCE(SUM(total_profit), 0) as net_profit_earned,
             COUNT(id) as total_completed_bills
      FROM invoices
      WHERE warehouse_id = $1
    `, [warehouse_id]);

    res.json({
      total_products: parseInt(productsResult.rows[0].total_products || 0),
      out_of_stock_count: parseInt(productsResult.rows[0].out_of_stock_count || 0),
      inventory_buy_value: parseFloat(productsResult.rows[0].inventory_buy_value || 0),
      todays_revenue: parseFloat(salesResult.rows[0].todays_revenue || 0),
      todays_bill_count: parseInt(salesResult.rows[0].todays_bill_count || 0),
      todays_profit: parseFloat(salesResult.rows[0].todays_profit || 0),
      net_profit_earned: parseFloat(totalProfitResult.rows[0].net_profit_earned || 0),
      total_completed_bills: parseInt(totalProfitResult.rows[0].total_completed_bills || 0)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/billing/invoices
router.get('/invoices', async (req, res) => {
  const { warehouse_id } = req.query;
  try {
    let query = 'SELECT * FROM invoices';
    let params = [];
    if (warehouse_id) {
      query += ' WHERE warehouse_id = $1';
      params.push(warehouse_id);
    }
    query += ' ORDER BY created_at DESC LIMIT 100';
    const result = await pool.query(query, params);

    // Fetch items for these invoices
    if (result.rows.length > 0) {
      const invoiceIds = result.rows.map(inv => inv.id);
      const itemsResult = await pool.query(
        `SELECT * FROM invoice_items WHERE invoice_id = ANY($1)`,
        [invoiceIds]
      );

      const itemsByInvoice = itemsResult.rows.reduce((acc, item) => {
        if (!acc[item.invoice_id]) acc[item.invoice_id] = [];
        acc[item.invoice_id].push(item);
        return acc;
      }, {});

      result.rows.forEach(inv => {
        inv.items = itemsByInvoice[inv.id] || [];
      });
    }

    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/billing/invoices
router.post('/invoices', async (req, res) => {
  const { warehouse_id, customer_id, customer_name, customer_phone, rate_type, subtotal, grand_total, total_profit, photo_url, items } = req.body;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Generate Invoice Number INV-XXXX
    const countRes = await client.query('SELECT COUNT(*) FROM invoices');
    const nextId = parseInt(countRes.rows[0].count) + 1001;
    const invoice_number = `INV-${nextId}`;

    const invRes = await client.query(
      `INSERT INTO invoices (invoice_number, warehouse_id, customer_id, customer_name, customer_phone, rate_type, subtotal, grand_total, total_profit, photo_url)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
      [invoice_number, warehouse_id, customer_id || null, customer_name, customer_phone, rate_type, subtotal, grand_total, total_profit, photo_url]
    );
    const invoiceId = invRes.rows[0].id;

    for (let item of items) {
      // Calculate profit line item: (applied - buy) * qty
      const line_profit = (parseFloat(item.applied_rate) - parseFloat(item.buy_rate)) * item.qty;

      await client.query(
        `INSERT INTO invoice_items (invoice_id, product_id, item_title, qty, buy_rate, applied_rate, line_total, line_profit)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [invoiceId, item.product_id || null, item.item_title, item.qty, item.buy_rate, item.applied_rate, item.line_total, line_profit]
      );

      // Deduct from warehouse_stock if product_id is provided
      if (item.product_id && warehouse_id) {
        await client.query(
          `UPDATE warehouse_stock SET quantity = quantity - $1 WHERE warehouse_id = $2 AND product_id = $3`,
          [item.qty, warehouse_id, item.product_id]
        );
      }
    }

    await client.query('COMMIT');

    // Return complete invoice
    const finalInv = invRes.rows[0];
    finalInv.items = items;
    res.status(201).json(finalInv);
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

module.exports = router;