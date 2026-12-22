const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const { authenticateToken, requireAdmin } = require('../middleware/auth');
const { sendNotificationEmail } = require('../utils/mailer');

router.use(authenticateToken);

const COMPLETED_STATUSES = ['APPROVED', 'SENT_TO_CUSTOMER'];

const attachItemsAndLogsToInvoices = async (invoices) => {
  if (!invoices || invoices.length === 0) return invoices;
  const invoiceIds = invoices.map((inv) => inv.id);

  const [itemsResult, logsResult] = await Promise.all([
    pool.query(`SELECT * FROM invoice_items WHERE invoice_id = ANY($1) ORDER BY id ASC`, [invoiceIds]),
    pool.query(`SELECT * FROM bill_audit_logs WHERE invoice_id = ANY($1) ORDER BY created_at ASC, id ASC`, [invoiceIds]),
  ]);

  const itemsByInvoice = itemsResult.rows.reduce((acc, item) => {
    if (!acc[item.invoice_id]) acc[item.invoice_id] = [];
    acc[item.invoice_id].push(item);
    return acc;
  }, {});

  const logsByInvoice = logsResult.rows.reduce((acc, log) => {
    if (!acc[log.invoice_id]) acc[log.invoice_id] = [];
    acc[log.invoice_id].push(log);
    return acc;
  }, {});

  invoices.forEach((inv) => {
    inv.items = itemsByInvoice[inv.id] || [];
    inv.audit_logs = logsByInvoice[inv.id] || [];
  });
  return invoices;
};

const addAuditLog = async (client, { invoiceId, action, actorId, actorName, actorRole, reason = null, details = null }) => {
  await client.query(
    `INSERT INTO bill_audit_logs (invoice_id, action, actor_id, actor_name, actor_role, reason, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      invoiceId,
      action,
      actorId !== undefined && actorId !== null ? String(actorId) : null,
      actorName || 'System',
      actorRole || 'SYSTEM',
      reason || null,
      details ? JSON.stringify(details) : null,
    ]
  );
};

const createInAppNotification = async (
  client,
  {
    recipientRole,
    recipientUserId = null,
    type,
    title,
    message,
    invoice,
    rejectionReason = null,
    submittedAt = null,
  }
) => {
  const res = await client.query(
    `INSERT INTO notifications (
       recipient_role, recipient_user_id, type, title, message,
       invoice_id, invoice_number, staff_name, customer_name, bill_amount,
       rejection_reason, submitted_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     RETURNING *`,
    [
      recipientRole,
      recipientUserId,
      type,
      title,
      message,
      invoice.id,
      invoice.invoice_number,
      invoice.created_by_name || null,
      invoice.customer_name || 'Walk-in Customer',
      parseFloat(invoice.net_amount ?? invoice.grand_total ?? 0),
      rejectionReason,
      submittedAt || invoice.submitted_at || invoice.created_at || new Date(),
    ]
  );
  return res.rows[0];
};

const getAdminEmailTarget = async () => {
  if (process.env.ADMIN_EMAIL && process.env.ADMIN_EMAIL.trim()) {
    return process.env.ADMIN_EMAIL.trim();
  }
  const res = await pool.query(`SELECT email FROM business_settings WHERE id = 1`);
  return res.rows[0]?.email?.trim() || null;
};

const computeNormalizedInvoiceData = async (client, body, warehouseId, { validateStock = true } = {}) => {
  const { items, discount_amount, tax_rate, cash_discount } = body;
  let computedSubtotal = 0;
  let computedItemProfit = 0;
  const normalizedItems = [];

  for (const rawItem of items) {
    const qty = parseInt(rawItem.qty, 10);
    if (!qty || qty < 1) {
      return { error: `Invalid quantity for "${rawItem.item_title || 'item'}"` };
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

    if (validateStock && rawItem.product_id && warehouseId) {
      const stockRes = await client.query(
        `SELECT quantity FROM warehouse_stock WHERE warehouse_id = $1 AND product_id = $2 FOR UPDATE`,
        [warehouseId, rawItem.product_id]
      );
      const available = stockRes.rows.length > 0 ? parseInt(stockRes.rows[0].quantity, 10) : 0;
      if (available < qty) {
        return {
          error: `Insufficient stock for "${rawItem.item_title}". Available: ${available}, Requested: ${qty}`,
        };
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
      item_title: String(rawItem.item_title || '').trim() || 'Item',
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
      net_rate: itemNetRate,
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

  return {
    normalizedItems,
    computedSubtotal,
    discount,
    resolvedCashDiscount,
    parsedTaxRate,
    computedTaxAmount,
    computedGrandTotal,
    computedRoundOff,
    computedNetAmount,
    computedTotalProfit,
  };
};

// GET /api/billing/summary (Admin only)
router.get('/summary', requireAdmin, async (req, res) => {
  const { warehouse_id } = req.query;
  try {
    if (!warehouse_id) return res.status(400).json({ error: 'warehouse_id is required' });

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
      WHERE warehouse_id = $1
        AND DATE(created_at) = CURRENT_DATE
        AND COALESCE(approval_status, 'APPROVED') = ANY($2)
    `, [warehouse_id, COMPLETED_STATUSES]);

    const totalProfitResult = await pool.query(`
      SELECT COALESCE(SUM(total_profit), 0) as net_profit_earned,
             COALESCE(SUM(grand_total), 0) as total_revenue_all_time,
             COUNT(id) as total_completed_bills
      FROM invoices
      WHERE warehouse_id = $1
        AND COALESCE(approval_status, 'APPROVED') = ANY($2)
    `, [warehouse_id, COMPLETED_STATUSES]);

    const approvalCountsRes = await pool.query(`
      SELECT
        COUNT(CASE WHEN approval_status = 'PENDING_APPROVAL' THEN 1 END) as pending_approval_count,
        COUNT(CASE WHEN approval_status = 'APPROVED' THEN 1 END) as approved_count,
        COUNT(CASE WHEN approval_status = 'REJECTED' THEN 1 END) as rejected_count,
        COUNT(CASE WHEN approval_status = 'SENT_TO_CUSTOMER' THEN 1 END) as sent_to_customer_count
      FROM invoices
    `);

    const ac = approvalCountsRes.rows[0] || {};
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
      total_completed_bills: parseInt(totalProfitResult.rows[0].total_completed_bills || 0),
      pending_approval_count: parseInt(ac.pending_approval_count || 0),
      approved_count: parseInt(ac.approved_count || 0),
      rejected_count: parseInt(ac.rejected_count || 0),
      sent_to_customer_count: parseInt(ac.sent_to_customer_count || 0),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/billing/analytics (Admin only)
router.get('/analytics', requireAdmin, async (req, res) => {
  const { warehouse_id, period = 'daily', start_date, end_date } = req.query;
  try {
    if (!warehouse_id) return res.status(400).json({ error: 'warehouse_id is required' });

    const params = [warehouse_id, COMPLETED_STATUSES];
    let dateFilterSql = '';
    if (start_date && end_date) {
      params.push(start_date, end_date);
      dateFilterSql = `AND DATE(i.created_at) BETWEEN $3 AND $4`;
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
      WHERE i.warehouse_id = $1 AND COALESCE(i.approval_status, 'APPROVED') = ANY($2) ${dateFilterSql}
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
      WHERE i.warehouse_id = $1 AND COALESCE(i.approval_status, 'APPROVED') = ANY($2) ${dateFilterSql}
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
      WHERE i.warehouse_id = $1 AND COALESCE(i.approval_status, 'APPROVED') = ANY($2) ${dateFilterSql}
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
      WHERE i.warehouse_id = $1 AND COALESCE(i.approval_status, 'APPROVED') = ANY($2) ${dateFilterSql}
      ORDER BY i.created_at DESC
      LIMIT 50
    `, params);
    await attachItemsAndLogsToInvoices(recentRes.rows);

    const s = summaryRes.rows[0];
    res.json({
      period_summary: {
        bill_count: parseInt(s.bill_count || 0),
        total_sales: parseFloat(s.total_sales || 0),
        total_revenue: parseFloat(s.total_revenue || 0),
        total_profit: parseFloat(s.total_profit || 0),
        avg_bill_value: parseFloat(s.avg_bill_value || 0),
      },
      chart_data: chartRes.rows.map((r) => ({
        bucket: r.bucket,
        label: r.label,
        bills: parseInt(r.bills || 0),
        sales: parseFloat(r.sales || 0),
        revenue: parseFloat(r.revenue || 0),
        profit: parseFloat(r.profit || 0),
      })),
      best_selling: bestSellingRes.rows.map((r) => ({
        product_id: r.product_id,
        code: r.code,
        item_title: r.item_title,
        units_sold: parseInt(r.units_sold || 0),
        total_revenue: parseFloat(r.total_revenue || 0),
        total_profit: parseFloat(r.total_profit || 0),
      })),
      low_stock_products: lowStockRes.rows,
      recent_transactions: recentRes.rows,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/billing/invoices
// Admin sees all invoices (filterable); Staff sees only their own submitted invoices.
router.get('/invoices', async (req, res) => {
  const { warehouse_id, start_date, end_date, search, approval_status, staff_id } = req.query;
  try {
    const conditions = [];
    const params = [];

    if (req.user.role !== 'ADMIN') {
      params.push(req.user.id);
      conditions.push(`i.created_by_staff_id = $${params.length}`);
    } else if (staff_id) {
      params.push(staff_id);
      conditions.push(`i.created_by_staff_id = $${params.length}`);
    }

    if (warehouse_id) {
      params.push(warehouse_id);
      conditions.push(`i.warehouse_id = $${params.length}`);
    }
    if (approval_status && approval_status !== 'ALL') {
      const statuses = String(approval_status).split(',').map((s) => s.trim()).filter(Boolean);
      if (statuses.length > 0) {
        params.push(statuses);
        conditions.push(`COALESCE(i.approval_status, 'APPROVED') = ANY($${params.length})`);
      }
    }
    if (start_date && end_date) {
      params.push(start_date, end_date);
      conditions.push(`DATE(i.created_at) BETWEEN $${params.length - 1} AND $${params.length}`);
    }
    if (search && String(search).trim()) {
      params.push(`%${String(search).trim()}%`);
      const idx = params.length;
      conditions.push(`(
        i.invoice_number ILIKE $${idx}
        OR COALESCE(i.customer_name, '') ILIKE $${idx}
        OR COALESCE(i.customer_phone, '') ILIKE $${idx}
        OR COALESCE(i.created_by_name, '') ILIKE $${idx}
      )`);
    }

    let query = `
      SELECT i.*, w.name AS warehouse_name
      FROM invoices i
      LEFT JOIN warehouses w ON i.warehouse_id = w.id
    `;
    if (conditions.length > 0) {
      query += ' WHERE ' + conditions.join(' AND ');
    }
    query += ' ORDER BY i.created_at DESC LIMIT 200';

    const result = await pool.query(query, params);
    await attachItemsAndLogsToInvoices(result.rows);

    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/billing/invoices/:id
router.get('/invoices/:id', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT i.*, w.name AS warehouse_name
       FROM invoices i
       LEFT JOIN warehouses w ON i.warehouse_id = w.id
       WHERE i.id = $1`,
      [req.params.id]
    );
    const inv = result.rows[0];
    if (!inv) {
      return res.status(404).json({ error: 'Bill not found' });
    }
    if (req.user.role !== 'ADMIN' && inv.created_by_staff_id !== req.user.id) {
      return res.status(403).json({ error: 'Forbidden: You can only view bills you submitted.' });
    }
    await attachItemsAndLogsToInvoices([inv]);
    res.json(inv);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/billing/invoices
// Admin creates an immediately approved bill & deducts stock.
// Staff creates a bill in PENDING_APPROVAL status and notifies Admin (stock deducted upon approval).
router.post('/invoices', async (req, res) => {
  const {
    warehouse_id,
    customer_id,
    customer_name,
    customer_phone,
    customer_email,
    to_details,
    area,
    customer_gstin,
    is_inter_state,
    is_gst_invoice,
    rate_type,
    payment_method,
    payment_status,
    notes,
    photo_url,
    items,
  } = req.body;

  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'At least one item is required to create a bill' });
  }

  const isAdminUser = req.user.role === 'ADMIN';
  const cleanCustomerName = String(customer_name || '').trim();
  if (!isAdminUser && !cleanCustomerName) {
    return res.status(400).json({ error: 'Customer name is required before submitting a bill for approval.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const settingsRes = await client.query('SELECT * FROM business_settings WHERE id = 1');
    const businessSnapshot = settingsRes.rows[0] || null;
    const resolvedIsGstInvoice = is_gst_invoice !== undefined
      ? Boolean(is_gst_invoice)
      : (businessSnapshot ? Boolean(businessSnapshot.gst_enabled) : true);

    const calc = await computeNormalizedInvoiceData(client, req.body, warehouse_id, { validateStock: true });
    if (calc.error) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: calc.error });
    }

    const maxRes = await client.query('SELECT COALESCE(MAX(id), 0) AS max_id FROM invoices');
    const nextId = parseInt(maxRes.rows[0].max_id, 10) + 1001;
    const invoice_number = `INV-${nextId}`;

    const approvalStatus = isAdminUser ? 'APPROVED' : 'PENDING_APPROVAL';
    const stockDeducted = isAdminUser;
    const creatorStaffId = req.user.id === 'admin' ? null : req.user.id;
    const now = new Date();

    const invRes = await client.query(
      `INSERT INTO invoices (
         invoice_number, warehouse_id, customer_id, customer_name, customer_phone, customer_email,
         to_details, area, customer_gstin, is_inter_state, is_gst_invoice,
         rate_type, subtotal, discount_amount, cash_discount, tax_rate, tax_amount,
         grand_total, round_off, net_amount, total_profit, payment_method, payment_status,
         notes, photo_url, business_snapshot,
         approval_status, created_by_staff_id, created_by_name, created_by_role,
         submitted_at, submission_count, approved_by_name, approved_at, stock_deducted
       )
       VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9, $10, $11,
         $12, $13, $14, $15, $16, $17,
         $18, $19, $20, $21, $22, $23,
         $24, $25, $26,
         $27, $28, $29, $30,
         $31, $32, $33, $34, $35
       )
       RETURNING *`,
      [
        invoice_number,
        warehouse_id || null,
        customer_id || null,
        cleanCustomerName || null,
        customer_phone || null,
        customer_email ? String(customer_email).trim() : null,
        to_details || null,
        area || null,
        customer_gstin ? String(customer_gstin).trim().toUpperCase() : null,
        Boolean(is_inter_state),
        resolvedIsGstInvoice,
        rate_type || 'REGULAR',
        calc.computedSubtotal.toFixed(2),
        calc.discount.toFixed(2),
        calc.resolvedCashDiscount.toFixed(2),
        calc.parsedTaxRate.toFixed(2),
        calc.computedTaxAmount.toFixed(2),
        calc.computedGrandTotal.toFixed(2),
        calc.computedRoundOff.toFixed(2),
        calc.computedNetAmount.toFixed(2),
        calc.computedTotalProfit.toFixed(2),
        payment_method || 'CASH',
        payment_status || 'PAID',
        notes || null,
        photo_url || null,
        businessSnapshot ? JSON.stringify(businessSnapshot) : null,
        approvalStatus,
        creatorStaffId,
        req.user.name,
        req.user.role,
        now,
        1,
        isAdminUser ? req.user.name : null,
        isAdminUser ? now : null,
        stockDeducted,
      ]
    );
    const createdInv = invRes.rows[0];

    const insertedItems = [];
    for (const item of calc.normalizedItems) {
      const itemRes = await client.query(
        `INSERT INTO invoice_items (
           invoice_id, product_id, item_title, qty, buy_rate, applied_rate, line_total, line_profit,
           hsn_code, mrp, case_count, pcs_count, free_qty, disc_percent, gst_percent, taxable_amount, net_rate
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) RETURNING *`,
        [
          createdInv.id, item.product_id, item.item_title, item.qty, item.buy_rate, item.applied_rate,
          item.line_total, item.line_profit, item.hsn_code, item.mrp, item.case_count, item.pcs_count,
          item.free_qty, item.disc_percent, item.gst_percent, item.taxable_amount, item.net_rate,
        ]
      );
      insertedItems.push(itemRes.rows[0]);

      if (isAdminUser && item.product_id && warehouse_id) {
        await client.query(
          `UPDATE warehouse_stock SET quantity = quantity - $1 WHERE warehouse_id = $2 AND product_id = $3`,
          [item.qty, warehouse_id, item.product_id]
        );
      }
    }

    await addAuditLog(client, {
      invoiceId: createdInv.id,
      action: 'CREATED',
      actorId: req.user.id,
      actorName: req.user.name,
      actorRole: req.user.role,
      details: {
        item_count: insertedItems.length,
        grand_total: parseFloat(createdInv.grand_total),
        customer_name: createdInv.customer_name || 'Walk-in Guest',
      },
    });

    if (isAdminUser) {
      await addAuditLog(client, {
        invoiceId: createdInv.id,
        action: 'APPROVED',
        actorId: req.user.id,
        actorName: req.user.name,
        actorRole: 'ADMIN',
        details: { auto_approved: true },
      });
    } else {
      await addAuditLog(client, {
        invoiceId: createdInv.id,
        action: 'SUBMITTED',
        actorId: req.user.id,
        actorName: req.user.name,
        actorRole: req.user.role,
        details: { status: 'PENDING_APPROVAL' },
      });

      await createInAppNotification(client, {
        recipientRole: 'ADMIN',
        recipientUserId: null,
        type: 'BILL_SUBMITTED',
        title: `New Bill Pending Approval: ${createdInv.invoice_number}`,
        message: `${req.user.name} submitted bill ${createdInv.invoice_number} for ${createdInv.customer_name || 'Walk-in Guest'} (₹${parseFloat(createdInv.grand_total).toFixed(2)})`,
        invoice: createdInv,
        submittedAt: now,
      });
    }

    await client.query('COMMIT');

    await attachItemsAndLogsToInvoices([createdInv]);

    if (!isAdminUser) {
      const adminEmail = await getAdminEmailTarget();
      if (adminEmail) {
        sendNotificationEmail({
          to: adminEmail,
          subject: `[Bill Approval Required] ${createdInv.invoice_number} - ₹${parseFloat(createdInv.grand_total).toFixed(2)}`,
          text: `Bill ${createdInv.invoice_number} was submitted by ${req.user.name} for customer ${createdInv.customer_name} (Amount: ₹${parseFloat(createdInv.grand_total).toFixed(2)}) on ${now.toLocaleString('en-IN')}.`,
        }).catch(() => {});
      }
    }

    res.status(201).json(createdInv);
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// POST /api/billing/invoices/:id/approve (Admin only)
router.post('/invoices/:id/approve', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { notes } = req.body || {};

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const invRes = await client.query(`SELECT * FROM invoices WHERE id = $1 FOR UPDATE`, [id]);
    const inv = invRes.rows[0];
    if (!inv) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Bill not found' });
    }
    if (inv.approval_status !== 'PENDING_APPROVAL') {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: `Only pending bills can be approved (current status: ${inv.approval_status}).`,
      });
    }

    const itemsRes = await client.query(`SELECT * FROM invoice_items WHERE invoice_id = $1`, [id]);
    if (!inv.stock_deducted && inv.warehouse_id) {
      for (const item of itemsRes.rows) {
        if (item.product_id) {
          const stockRes = await client.query(
            `SELECT quantity FROM warehouse_stock WHERE warehouse_id = $1 AND product_id = $2 FOR UPDATE`,
            [inv.warehouse_id, item.product_id]
          );
          const available = stockRes.rows.length > 0 ? parseInt(stockRes.rows[0].quantity, 10) : 0;
          if (available < item.qty) {
            await client.query('ROLLBACK');
            return res.status(400).json({
              error: `Cannot approve: insufficient stock for "${item.item_title}". Available: ${available}, Requested: ${item.qty}`,
            });
          }
          await client.query(
            `UPDATE warehouse_stock SET quantity = quantity - $1 WHERE warehouse_id = $2 AND product_id = $3`,
            [item.qty, inv.warehouse_id, item.product_id]
          );
        }
      }
    }

    const updRes = await client.query(
      `UPDATE invoices
       SET approval_status = 'APPROVED',
           stock_deducted = TRUE,
           approved_by_name = $1,
           approved_at = CURRENT_TIMESTAMP,
           rejection_reason = NULL
       WHERE id = $2
       RETURNING *`,
      [req.user.name, id]
    );
    const updatedInv = updRes.rows[0];

    await addAuditLog(client, {
      invoiceId: updatedInv.id,
      action: 'APPROVED',
      actorId: req.user.id,
      actorName: req.user.name,
      actorRole: 'ADMIN',
      reason: notes ? String(notes).trim() : null,
      details: { stock_deducted: true },
    });

    let staffEmail = null;
    if (updatedInv.created_by_staff_id) {
      await createInAppNotification(client, {
        recipientRole: 'STAFF',
        recipientUserId: updatedInv.created_by_staff_id,
        type: 'BILL_APPROVED',
        title: `Bill Approved: ${updatedInv.invoice_number}`,
        message: `Admin approved bill ${updatedInv.invoice_number} for ${updatedInv.customer_name || 'Customer'} (₹${parseFloat(updatedInv.grand_total).toFixed(2)}). You can now send it to the customer.`,
        invoice: updatedInv,
        submittedAt: updatedInv.approved_at,
      });

      const staffRes = await client.query(`SELECT email FROM staff WHERE id = $1`, [updatedInv.created_by_staff_id]);
      staffEmail = staffRes.rows[0]?.email?.trim() || null;
    }

    await client.query('COMMIT');
    await attachItemsAndLogsToInvoices([updatedInv]);

    if (staffEmail) {
      sendNotificationEmail({
        to: staffEmail,
        subject: `[Bill Approved] ${updatedInv.invoice_number} is ready to send`,
        text: `Your bill ${updatedInv.invoice_number} for ${updatedInv.customer_name} (₹${parseFloat(updatedInv.grand_total).toFixed(2)}) has been approved by ${req.user.name}.`,
      }).catch(() => {});
    }

    res.json(updatedInv);
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// POST /api/billing/invoices/:id/reject (Admin only - mandatory reason)
router.post('/invoices/:id/reject', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const cleanReason = String(req.body?.reason || '').trim();

  if (!cleanReason) {
    return res.status(400).json({ error: 'Rejection reason is mandatory when rejecting a bill.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const invRes = await client.query(`SELECT * FROM invoices WHERE id = $1 FOR UPDATE`, [id]);
    const inv = invRes.rows[0];
    if (!inv) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Bill not found' });
    }
    if (inv.approval_status !== 'PENDING_APPROVAL') {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: `Only pending bills can be rejected (current status: ${inv.approval_status}).`,
      });
    }

    const updRes = await client.query(
      `UPDATE invoices
       SET approval_status = 'REJECTED',
           rejection_reason = $1,
           rejected_by_name = $2,
           rejected_at = CURRENT_TIMESTAMP
       WHERE id = $3
       RETURNING *`,
      [cleanReason, req.user.name, id]
    );
    const updatedInv = updRes.rows[0];

    await addAuditLog(client, {
      invoiceId: updatedInv.id,
      action: 'REJECTED',
      actorId: req.user.id,
      actorName: req.user.name,
      actorRole: 'ADMIN',
      reason: cleanReason,
    });

    let staffEmail = null;
    if (updatedInv.created_by_staff_id) {
      await createInAppNotification(client, {
        recipientRole: 'STAFF',
        recipientUserId: updatedInv.created_by_staff_id,
        type: 'BILL_REJECTED',
        title: `Bill Rejected: ${updatedInv.invoice_number}`,
        message: `Admin rejected bill ${updatedInv.invoice_number} for ${updatedInv.customer_name || 'Customer'}. Reason: "${cleanReason}"`,
        invoice: updatedInv,
        rejectionReason: cleanReason,
        submittedAt: updatedInv.rejected_at,
      });

      const staffRes = await client.query(`SELECT email FROM staff WHERE id = $1`, [updatedInv.created_by_staff_id]);
      staffEmail = staffRes.rows[0]?.email?.trim() || null;
    }

    await client.query('COMMIT');
    await attachItemsAndLogsToInvoices([updatedInv]);

    if (staffEmail) {
      sendNotificationEmail({
        to: staffEmail,
        subject: `[Bill Rejected] ${updatedInv.invoice_number} requires correction`,
        text: `Your bill ${updatedInv.invoice_number} for ${updatedInv.customer_name} was rejected by ${req.user.name}.\nReason: ${cleanReason}\nPlease edit and resubmit the bill.`,
      }).catch(() => {});
    }

    res.json(updatedInv);
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// PUT /api/billing/invoices/:id/resubmit (Creator Staff or Admin edits a Rejected bill & resubmits)
router.put('/invoices/:id/resubmit', async (req, res) => {
  const { id } = req.params;
  const {
    warehouse_id,
    customer_id,
    customer_name,
    customer_phone,
    customer_email,
    to_details,
    area,
    customer_gstin,
    is_inter_state,
    is_gst_invoice,
    rate_type,
    payment_method,
    notes,
    items,
  } = req.body;

  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'At least one item is required to resubmit a bill.' });
  }

  const cleanCustomerName = String(customer_name || '').trim();
  if (!cleanCustomerName) {
    return res.status(400).json({ error: 'Customer name is required.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const invRes = await client.query(`SELECT * FROM invoices WHERE id = $1 FOR UPDATE`, [id]);
    const existingInv = invRes.rows[0];
    if (!existingInv) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Bill not found' });
    }
    if (req.user.role !== 'ADMIN' && existingInv.created_by_staff_id !== req.user.id) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Forbidden: You can only edit bills you submitted.' });
    }
    if (existingInv.approval_status !== 'REJECTED') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Only rejected bills can be edited and resubmitted.' });
    }

    const effectiveWarehouseId = warehouse_id || existingInv.warehouse_id;
    const calc = await computeNormalizedInvoiceData(client, req.body, effectiveWarehouseId, { validateStock: true });
    if (calc.error) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: calc.error });
    }

    const now = new Date();
    const updRes = await client.query(
      `UPDATE invoices
       SET warehouse_id = $1,
           customer_id = $2,
           customer_name = $3,
           customer_phone = $4,
           customer_email = $5,
           to_details = $6,
           area = $7,
           customer_gstin = $8,
           is_inter_state = $9,
           is_gst_invoice = COALESCE($10, is_gst_invoice),
           rate_type = $11,
           subtotal = $12,
           discount_amount = $13,
           cash_discount = $14,
           tax_rate = $15,
           tax_amount = $16,
           grand_total = $17,
           round_off = $18,
           net_amount = $19,
           total_profit = $20,
           payment_method = $21,
           notes = $22,
           approval_status = 'PENDING_APPROVAL',
           rejection_reason = NULL,
           resubmitted_at = $23,
           submitted_at = $23,
           submission_count = COALESCE(submission_count, 1) + 1
       WHERE id = $24
       RETURNING *`,
      [
        effectiveWarehouseId || null,
        customer_id || null,
        cleanCustomerName,
        customer_phone || null,
        customer_email ? String(customer_email).trim() : null,
        to_details || null,
        area || null,
        customer_gstin ? String(customer_gstin).trim().toUpperCase() : null,
        Boolean(is_inter_state),
        is_gst_invoice !== undefined ? Boolean(is_gst_invoice) : null,
        rate_type || existingInv.rate_type || 'REGULAR',
        calc.computedSubtotal.toFixed(2),
        calc.discount.toFixed(2),
        calc.resolvedCashDiscount.toFixed(2),
        calc.parsedTaxRate.toFixed(2),
        calc.computedTaxAmount.toFixed(2),
        calc.computedGrandTotal.toFixed(2),
        calc.computedRoundOff.toFixed(2),
        calc.computedNetAmount.toFixed(2),
        calc.computedTotalProfit.toFixed(2),
        payment_method || existingInv.payment_method || 'CASH',
        notes !== undefined ? notes : existingInv.notes,
        now,
        id,
      ]
    );
    const updatedInv = updRes.rows[0];

    await client.query(`DELETE FROM invoice_items WHERE invoice_id = $1`, [id]);
    for (const item of calc.normalizedItems) {
      await client.query(
        `INSERT INTO invoice_items (
           invoice_id, product_id, item_title, qty, buy_rate, applied_rate, line_total, line_profit,
           hsn_code, mrp, case_count, pcs_count, free_qty, disc_percent, gst_percent, taxable_amount, net_rate
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
        [
          updatedInv.id, item.product_id, item.item_title, item.qty, item.buy_rate, item.applied_rate,
          item.line_total, item.line_profit, item.hsn_code, item.mrp, item.case_count, item.pcs_count,
          item.free_qty, item.disc_percent, item.gst_percent, item.taxable_amount, item.net_rate,
        ]
      );
    }

    await addAuditLog(client, {
      invoiceId: updatedInv.id,
      action: 'RESUBMITTED',
      actorId: req.user.id,
      actorName: req.user.name,
      actorRole: req.user.role,
      details: {
        submission_count: updatedInv.submission_count,
        grand_total: parseFloat(updatedInv.grand_total),
        previous_rejection_reason: existingInv.rejection_reason || null,
      },
    });

    await createInAppNotification(client, {
      recipientRole: 'ADMIN',
      recipientUserId: null,
      type: 'BILL_RESUBMITTED',
      title: `Bill Resubmitted for Approval: ${updatedInv.invoice_number}`,
      message: `${req.user.name} edited and resubmitted rejected bill ${updatedInv.invoice_number} for ${updatedInv.customer_name || 'Customer'} (₹${parseFloat(updatedInv.grand_total).toFixed(2)})`,
      invoice: updatedInv,
      submittedAt: now,
    });

    await client.query('COMMIT');
    await attachItemsAndLogsToInvoices([updatedInv]);

    const adminEmail = await getAdminEmailTarget();
    if (adminEmail) {
      sendNotificationEmail({
        to: adminEmail,
        subject: `[Bill Resubmitted] ${updatedInv.invoice_number} awaiting approval`,
        text: `Staff ${req.user.name} edited and resubmitted bill ${updatedInv.invoice_number} (₹${parseFloat(updatedInv.grand_total).toFixed(2)}) for ${updatedInv.customer_name}.`,
      }).catch(() => {});
    }

    res.json(updatedInv);
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// POST /api/billing/invoices/:id/send-customer
// Staff (creator) or Admin sends an APPROVED bill to customer -> status becomes SENT_TO_CUSTOMER.
router.post('/invoices/:id/send-customer', async (req, res) => {
  const { id } = req.params;
  const { channel = 'INVOICE_HANDOVER', customer_email, notes } = req.body || {};

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const invRes = await client.query(`SELECT * FROM invoices WHERE id = $1 FOR UPDATE`, [id]);
    const inv = invRes.rows[0];
    if (!inv) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Bill not found' });
    }
    if (req.user.role !== 'ADMIN' && inv.created_by_staff_id !== req.user.id) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Forbidden: You can only send bills you created.' });
    }
    if (inv.approval_status === 'PENDING_APPROVAL') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Bill cannot be sent to customer before Admin approval.' });
    }
    if (inv.approval_status === 'REJECTED') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Rejected bills cannot be sent to customer. Edit and resubmit first.' });
    }
    if (inv.approval_status === 'SENT_TO_CUSTOMER') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'This bill has already been sent to the customer.' });
    }

    const cleanChannel = String(channel || 'INVOICE_HANDOVER').trim().toUpperCase();
    const cleanEmail = customer_email ? String(customer_email).trim() : inv.customer_email;
    const cleanNotes = notes ? String(notes).trim() : null;

    const updRes = await client.query(
      `UPDATE invoices
       SET approval_status = 'SENT_TO_CUSTOMER',
           sent_to_customer_at = CURRENT_TIMESTAMP,
           sent_by_name = $1,
           sent_channel = $2,
           sent_notes = $3,
           customer_email = $4
       WHERE id = $5
       RETURNING *`,
      [req.user.name, cleanChannel, cleanNotes, cleanEmail, id]
    );
    const updatedInv = updRes.rows[0];

    await addAuditLog(client, {
      invoiceId: updatedInv.id,
      action: 'SENT_TO_CUSTOMER',
      actorId: req.user.id,
      actorName: req.user.name,
      actorRole: req.user.role,
      reason: cleanNotes,
      details: { channel: cleanChannel, customer_email: cleanEmail || null },
    });

    await createInAppNotification(client, {
      recipientRole: 'ADMIN',
      recipientUserId: null,
      type: 'BILL_SENT_TO_CUSTOMER',
      title: `Bill Sent to Customer: ${updatedInv.invoice_number}`,
      message: `${req.user.name} sent approved bill ${updatedInv.invoice_number} to ${updatedInv.customer_name || 'Customer'} via ${cleanChannel.replace(/_/g, ' ')}.`,
      invoice: updatedInv,
      submittedAt: updatedInv.sent_to_customer_at,
    });

    await client.query('COMMIT');
    await attachItemsAndLogsToInvoices([updatedInv]);

    if (cleanEmail) {
      sendNotificationEmail({
        to: cleanEmail,
        subject: `Invoice ${updatedInv.invoice_number} from Balamurugan Traders`,
        text: `Dear ${updatedInv.customer_name || 'Customer'},\nYour approved bill ${updatedInv.invoice_number} for ₹${parseFloat(updatedInv.net_amount ?? updatedInv.grand_total).toFixed(2)} is enclosed/confirmed.`,
      }).catch(() => {});
    }

    res.json(updatedInv);
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

module.exports = router;
