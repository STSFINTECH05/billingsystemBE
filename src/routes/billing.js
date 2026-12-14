const express = require('express');
const router = express.Router();
const { pool } = require('../db');

const attachItemsToInvoices = async (invoices) => {
  if (!invoices || invoices.length === 0) return invoices;
  const invoiceIds = invoices.map(inv => inv.id);
  const itemsResult = await pool.query(
    `SELECT * FROM invoice_items WHERE invoice_id = ANY($1) ORDER BY id ASC`,
    [invoiceIds]
  );

  const itemsByInvoice = itemsResult.rows.reduce((acc, item) => {
    if (!acc[item.invoice_id]) acc[item.invoice_id] = [];
    acc[item.invoice_id].push(item);
    return acc;
  }, {});

  invoices.forEach(inv => {
    inv.items = itemsByInvoice[inv.id] || [];
  });
  return invoices;
};

// GET /api/billing/summary
router.get('/summary', async (req, res) => {
  const { warehouse_id } = req.query;
  try {
    if (!warehouse_id) return res.status(400).json({ error: "warehouse_id is required" });

    const productsResult = await pool.query(`
      SELECT COUNT(p.id) as total_products,
             COUNT(CASE WHEN COALESCE(ws.quantity, 0) <= 0 THEN 1 END) as out_of_stock_count,
             COUNT(CASE WHEN COALESCE(ws.quantity, 0) > 0 AND COALESCE(ws.quantity, 0) <= 10 THEN 1 END) as low_stock_count,
             COALESCE(SUM(p.buy_rate * GREATEST(COALESCE(ws.quantity, 0), 0)), 0) as inventory_buy_value,
             COALESCE(SUM(p.sell_rate * GREATEST(COALESCE(ws.quantity, 0), 0)), 0) as inventory_sell_value
      FROM products p
      LEFT JOIN warehouse_stock ws ON p.id = ws.product_id AND ws.warehouse_id = $1
    `, [warehouse_id]);

    const salesResult = await pool.query(`
      SELECT COUNT(id) as todays_bill_count,
             COALESCE(SUM(subtotal), 0) as todays_total_sales,
             COALESCE(SUM(grand_total), 0) as todays_revenue,
             COALESCE(SUM(total_profit), 0) as todays_profit
      FROM invoices
      WHERE warehouse_id = $1 AND DATE(created_at) = CURRENT_DATE
    `, [warehouse_id]);

    const totalProfitResult = await pool.query(`
      SELECT COALESCE(SUM(total_profit), 0) as net_profit_earned,
             COALESCE(SUM(grand_total), 0) as total_revenue_all_time,
             COUNT(id) as total_completed_bills
      FROM invoices
      WHERE warehouse_id = $1
    `, [warehouse_id]);

    res.json({
      total_products: parseInt(productsResult.rows[0].total_products || 0),
      out_of_stock_count: parseInt(productsResult.rows[0].out_of_stock_count || 0),
      low_stock_count: parseInt(productsResult.rows[0].low_stock_count || 0),
      inventory_buy_value: parseFloat(productsResult.rows[0].inventory_buy_value || 0),
      inventory_sell_value: parseFloat(productsResult.rows[0].inventory_sell_value || 0),
      todays_total_sales: parseFloat(salesResult.rows[0].todays_total_sales || 0),
      todays_revenue: parseFloat(salesResult.rows[0].todays_revenue || 0),
      todays_bill_count: parseInt(salesResult.rows[0].todays_bill_count || 0),
      todays_profit: parseFloat(salesResult.rows[0].todays_profit || 0),
      net_profit_earned: parseFloat(totalProfitResult.rows[0].net_profit_earned || 0),
      total_revenue_all_time: parseFloat(totalProfitResult.rows[0].total_revenue_all_time || 0),
      total_completed_bills: parseInt(totalProfitResult.rows[0].total_completed_bills || 0)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/billing/analytics
router.get('/analytics', async (req, res) => {
  const { warehouse_id, period = 'daily', start_date, end_date } = req.query;
  try {
    if (!warehouse_id) return res.status(400).json({ error: "warehouse_id is required" });

    const params = [warehouse_id];
    let dateFilterSql = '';
    if (start_date && end_date) {
      params.push(start_date, end_date);
      dateFilterSql = `AND DATE(i.created_at) BETWEEN $2 AND $3`;
    } else if (period === 'weekly') {
      dateFilterSql = `AND DATE(i.created_at) >= CURRENT_DATE - INTERVAL '55 days'`;
    } else if (period === 'monthly') {
      dateFilterSql = `AND DATE(i.created_at) >= DATE_TRUNC('month', CURRENT_DATE) - INTERVAL '11 months'`;
    } else {
      dateFilterSql = `AND DATE(i.created_at) >= CURRENT_DATE - INTERVAL '13 days'`;
    }

    const summaryRes = await pool.query(`
      SELECT COUNT(i.id) as bill_count,
             COALESCE(SUM(i.subtotal), 0) as total_sales,
             COALESCE(SUM(i.grand_total), 0) as total_revenue,
             COALESCE(SUM(i.total_profit), 0) as total_profit,
             COALESCE(AVG(i.grand_total), 0) as avg_bill_value
      FROM invoices i
      WHERE i.warehouse_id = $1 ${dateFilterSql}
    `, params);

    let groupBucketSql = `TO_CHAR(DATE(i.created_at), 'YYYY-MM-DD')`;
    let groupLabelSql = `TO_CHAR(DATE(i.created_at), 'DD Mon')`;
    if (period === 'weekly') {
      groupBucketSql = `TO_CHAR(DATE_TRUNC('week', i.created_at), 'YYYY-MM-DD')`;
      groupLabelSql = `'Wk ' || TO_CHAR(DATE_TRUNC('week', i.created_at), 'DD Mon')`;
    } else if (period === 'monthly') {
      groupBucketSql = `TO_CHAR(DATE_TRUNC('month', i.created_at), 'YYYY-MM')`;
      groupLabelSql = `TO_CHAR(DATE_TRUNC('month', i.created_at), 'Mon YY')`;
    }

    const chartRes = await pool.query(`
      SELECT ${groupBucketSql} as bucket,
             ${groupLabelSql} as label,
             COUNT(i.id) as bills,
             COALESCE(SUM(i.subtotal), 0) as sales,
             COALESCE(SUM(i.grand_total), 0) as revenue,
             COALESCE(SUM(i.total_profit), 0) as profit
      FROM invoices i
      WHERE i.warehouse_id = $1 ${dateFilterSql}
      GROUP BY bucket, label
      ORDER BY bucket ASC
    `, params);

    const bestSellingRes = await pool.query(`
      SELECT ii.product_id,
             COALESCE(p.code, '') as code,
             ii.item_title,
             SUM(ii.qty) as units_sold,
             COALESCE(SUM(ii.line_total), 0) as total_revenue,
             COALESCE(SUM(ii.line_profit), 0) as total_profit
      FROM invoice_items ii
      JOIN invoices i ON ii.invoice_id = i.id
      LEFT JOIN products p ON ii.product_id = p.id
      WHERE i.warehouse_id = $1 ${dateFilterSql}
      GROUP BY ii.product_id, p.code, ii.item_title
      ORDER BY units_sold DESC, total_revenue DESC
      LIMIT 10
    `, params);

    const lowStockRes = await pool.query(`
      SELECT p.id, p.code, p.title, p.category, p.buy_rate, p.sell_rate,
             COALESCE(ws.quantity, 0) as stock_quantity
      FROM products p
      LEFT JOIN warehouse_stock ws ON p.id = ws.product_id AND ws.warehouse_id = $1
      WHERE COALESCE(ws.quantity, 0) <= 10
      ORDER BY COALESCE(ws.quantity, 0) ASC, p.id ASC
      LIMIT 25
    `, [warehouse_id]);

    const recentRes = await pool.query(`
      SELECT i.*
      FROM invoices i
      WHERE i.warehouse_id = $1 ${dateFilterSql}
      ORDER BY i.created_at DESC
      LIMIT 50
    `, params);
    await attachItemsToInvoices(recentRes.rows);

    const s = summaryRes.rows[0];
    res.json({
      period_summary: {
        bill_count: parseInt(s.bill_count || 0),
        total_sales: parseFloat(s.total_sales || 0),
        total_revenue: parseFloat(s.total_revenue || 0),
        total_profit: parseFloat(s.total_profit || 0),
        avg_bill_value: parseFloat(s.avg_bill_value || 0)
      },
      chart_data: chartRes.rows.map(r => ({
        bucket: r.bucket,
        label: r.label,
        bills: parseInt(r.bills || 0),
        sales: parseFloat(r.sales || 0),
        revenue: parseFloat(r.revenue || 0),
        profit: parseFloat(r.profit || 0)
      })),
      best_selling: bestSellingRes.rows.map(r => ({
        product_id: r.product_id,
        code: r.code,
        item_title: r.item_title,
        units_sold: parseInt(r.units_sold || 0),
        total_revenue: parseFloat(r.total_revenue || 0),
        total_profit: parseFloat(r.total_profit || 0)
      })),
      low_stock_products: lowStockRes.rows,
      recent_transactions: recentRes.rows
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/billing/invoices
router.get('/invoices', async (req, res) => {
  const { warehouse_id, start_date, end_date, search } = req.query;
  try {
    const conditions = [];
    const params = [];

    if (warehouse_id) {
      params.push(warehouse_id);
      conditions.push(`warehouse_id = $${params.length}`);
    }
    if (start_date && end_date) {
      params.push(start_date, end_date);
      conditions.push(`DATE(created_at) BETWEEN $${params.length - 1} AND $${params.length}`);
    }
    if (search && String(search).trim()) {
      params.push(`%${String(search).trim()}%`);
      const idx = params.length;
      conditions.push(`(invoice_number ILIKE $${idx} OR COALESCE(customer_name, '') ILIKE $${idx} OR COALESCE(customer_phone, '') ILIKE $${idx})`);
    }

    let query = 'SELECT * FROM invoices';
    if (conditions.length > 0) {
      query += ' WHERE ' + conditions.join(' AND ');
    }
    query += ' ORDER BY created_at DESC LIMIT 100';

    const result = await pool.query(query, params);
    await attachItemsToInvoices(result.rows);

    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/billing/invoices
router.post('/invoices', async (req, res) => {
  const {
    warehouse_id,
    customer_id,
    customer_name,
    customer_phone,
    to_details,
    area,
    customer_gstin,
    is_inter_state,
    is_gst_invoice,
    cash_discount,
    rate_type,
    discount_amount,
    tax_rate,
    payment_method,
    payment_status,
    notes,
    photo_url,
    items
  } = req.body;

  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'At least one item is required to complete a bill' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Snapshot current business settings for historical invoice fidelity
    const settingsRes = await client.query('SELECT * FROM business_settings WHERE id = 1');
    const businessSnapshot = settingsRes.rows[0] || null;
    const resolvedIsGstInvoice = is_gst_invoice !== undefined
      ? Boolean(is_gst_invoice)
      : (businessSnapshot ? Boolean(businessSnapshot.gst_enabled) : true);

    // Compute exact line totals & profit from item data (existing engine untouched)
    let computedSubtotal = 0;
    let computedItemProfit = 0;
    const normalizedItems = [];

    for (const rawItem of items) {
      const qty = parseInt(rawItem.qty, 10);
      if (!qty || qty < 1) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `Invalid quantity for "${rawItem.item_title || 'item'}"` });
      }
      const appliedRate = Math.max(0, parseFloat(rawItem.applied_rate || 0) || 0);
      const buyRate = Math.max(0, parseFloat(rawItem.buy_rate || 0) || 0);
      const lineTotal = parseFloat((appliedRate * qty).toFixed(2));
      const lineProfit = parseFloat(((appliedRate - buyRate) * qty).toFixed(2));

      computedSubtotal += lineTotal;
      computedItemProfit += lineProfit;

      let prodMeta = null;
      if (rawItem.product_id) {
        const prodMetaRes = await client.query(
          `SELECT hsn_code, mrp, pcs_per_case, gst_percent FROM products WHERE id = $1`,
          [rawItem.product_id]
        );
        prodMeta = prodMetaRes.rows[0] || null;
      }

      if (rawItem.product_id && warehouse_id) {
        const stockRes = await client.query(
          `SELECT quantity FROM warehouse_stock WHERE warehouse_id = $1 AND product_id = $2 FOR UPDATE`,
          [warehouse_id, rawItem.product_id]
        );
        const available = stockRes.rows.length > 0 ? parseInt(stockRes.rows[0].quantity, 10) : 0;
        if (available < qty) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            error: `Insufficient stock for "${rawItem.item_title}". Available: ${available}, Requested: ${qty}`
          });
        }
      }

      const itemHsn = rawItem.hsn_code !== undefined ? rawItem.hsn_code : (prodMeta?.hsn_code || null);
      const itemMrp = rawItem.mrp !== undefined ? rawItem.mrp : (prodMeta?.mrp ?? null);
      const itemGst = rawItem.gst_percent !== undefined ? parseFloat(rawItem.gst_percent || 0) : parseFloat(prodMeta?.gst_percent || 0);
      const pcsPerCase = parseInt(prodMeta?.pcs_per_case || 0, 10);
      const itemCaseCount = rawItem.case_count !== undefined
        ? parseInt(rawItem.case_count || 0, 10)
        : (pcsPerCase > 0 ? Math.floor(qty / pcsPerCase) : 0);
      const itemPcsCount = rawItem.pcs_count !== undefined
        ? parseInt(rawItem.pcs_count || 0, 10)
        : (pcsPerCase > 0 ? qty % pcsPerCase : qty);
      const itemFreeQty = Math.max(0, parseInt(rawItem.free_qty || 0, 10) || 0);
      const itemDiscPct = Math.max(0, parseFloat(rawItem.disc_percent || 0) || 0);
      const itemNetRate = rawItem.net_rate !== undefined ? parseFloat(rawItem.net_rate || appliedRate) : appliedRate;
      const itemTaxable = rawItem.taxable_amount !== undefined
        ? parseFloat(rawItem.taxable_amount)
        : (itemGst > 0 ? parseFloat((lineTotal / (1 + itemGst / 100)).toFixed(2)) : lineTotal);

      normalizedItems.push({
        product_id: rawItem.product_id || null,
        item_title: rawItem.item_title,
        qty,
        buy_rate: buyRate,
        applied_rate: appliedRate,
        line_total: lineTotal,
        line_profit: lineProfit,
        hsn_code: itemHsn || null,
        mrp: itemMrp !== null && itemMrp !== '' ? parseFloat(itemMrp) : null,
        case_count: itemCaseCount,
        pcs_count: itemPcsCount,
        free_qty: itemFreeQty,
        disc_percent: itemDiscPct,
        gst_percent: itemGst,
        taxable_amount: itemTaxable,
        net_rate: itemNetRate
      });
    }

    const discount = Math.min(computedSubtotal, Math.max(0, parseFloat(discount_amount || 0) || 0));
    const taxableBase = Math.max(0, computedSubtotal - discount);
    const parsedTaxRate = Math.max(0, parseFloat(tax_rate || 0) || 0);
    const computedTaxAmount = parseFloat(((taxableBase * parsedTaxRate) / 100).toFixed(2));
    const computedGrandTotal = parseFloat((taxableBase + computedTaxAmount).toFixed(2));
    const computedTotalProfit = parseFloat((computedItemProfit - discount).toFixed(2));
    const computedNetAmount = Math.round(computedGrandTotal);
    const computedRoundOff = parseFloat((computedNetAmount - computedGrandTotal).toFixed(2));
    const resolvedCashDiscount = cash_discount !== undefined ? parseFloat(cash_discount || 0) : discount;

    // Generate unique Invoice Number INV-XXXX
    const maxRes = await client.query('SELECT COALESCE(MAX(id), 0) AS max_id FROM invoices');
    const nextId = parseInt(maxRes.rows[0].max_id, 10) + 1001;
    const invoice_number = `INV-${nextId}`;

    const invRes = await client.query(
      `INSERT INTO invoices (
         invoice_number, warehouse_id, customer_id, customer_name, customer_phone,
         to_details, area, customer_gstin, is_inter_state, is_gst_invoice,
         rate_type, subtotal, discount_amount, cash_discount, tax_rate, tax_amount,
         grand_total, round_off, net_amount, total_profit, payment_method, payment_status,
         notes, photo_url, business_snapshot
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25)
       RETURNING *`,
      [
        invoice_number,
        warehouse_id || null,
        customer_id || null,
        customer_name || null,
        customer_phone || null,
        to_details || null,
        area || null,
        customer_gstin ? String(customer_gstin).trim().toUpperCase() : null,
        Boolean(is_inter_state),
        resolvedIsGstInvoice,
        rate_type || 'REGULAR',
        computedSubtotal.toFixed(2),
        discount.toFixed(2),
        resolvedCashDiscount.toFixed(2),
        parsedTaxRate.toFixed(2),
        computedTaxAmount.toFixed(2),
        computedGrandTotal.toFixed(2),
        computedRoundOff.toFixed(2),
        computedNetAmount.toFixed(2),
        computedTotalProfit.toFixed(2),
        payment_method || 'CASH',
        payment_status || 'PAID',
        notes || null,
        photo_url || null,
        businessSnapshot ? JSON.stringify(businessSnapshot) : null
      ]
    );
    const invoiceId = invRes.rows[0].id;

    const insertedItems = [];
    for (const item of normalizedItems) {
      const itemRes = await client.query(
        `INSERT INTO invoice_items (
           invoice_id, product_id, item_title, qty, buy_rate, applied_rate, line_total, line_profit,
           hsn_code, mrp, case_count, pcs_count, free_qty, disc_percent, gst_percent, taxable_amount, net_rate
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) RETURNING *`,
        [
          invoiceId, item.product_id, item.item_title, item.qty, item.buy_rate, item.applied_rate, item.line_total, item.line_profit,
          item.hsn_code, item.mrp, item.case_count, item.pcs_count, item.free_qty, item.disc_percent, item.gst_percent, item.taxable_amount, item.net_rate
        ]
      );
      insertedItems.push(itemRes.rows[0]);

      // Deduct from warehouse_stock if product_id is provided
      if (item.product_id && warehouse_id) {
        await client.query(
          `UPDATE warehouse_stock SET quantity = quantity - $1 WHERE warehouse_id = $2 AND product_id = $3`,
          [item.qty, warehouse_id, item.product_id]
        );
      }
    }

    await client.query('COMMIT');

    const finalInv = invRes.rows[0];
    finalInv.items = insertedItems;
    res.status(201).json(finalInv);
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

module.exports = router;