const express = require('express');
const router = express.Router();
const multer = require('multer');
const xlsx = require('xlsx');
const { pool } = require('../db');
const { authenticateToken, requireAdmin } = require('../middleware/auth');

router.use(authenticateToken);

const upload = multer({ storage: multer.memoryStorage() });

// GET all warehouses
router.get('/', async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM warehouses ORDER BY id ASC');
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST new warehouse
router.post('/', requireAdmin, async (req, res) => {
  const { name, code, location, manager_name, phone, is_active } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO warehouses (name, code, location, manager_name, phone, is_active)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6, true)) RETURNING *`,
      [name, code, location, manager_name, phone, is_active]
    );
    // Also, initialize stock for all products in this new warehouse as 0
    await pool.query(`
      INSERT INTO warehouse_stock (warehouse_id, product_id, quantity)
      SELECT $1, id, 0 FROM products
    `, [result.rows[0].id]);
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT update warehouse
router.put('/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { name, code, location, manager_name, phone, is_active } = req.body;
  try {
    const result = await pool.query(
      `UPDATE warehouses
       SET name=$1, code=$2, location=$3, manager_name=$4, phone=$5, is_active=$6
       WHERE id=$7 RETURNING *`,
      [name, code, location, manager_name, phone, is_active, id]
    );
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE warehouse
router.delete('/:id', requireAdmin, async (req, res) => {
  try {
    await pool.query('DELETE FROM warehouses WHERE id = $1', [req.params.id]);
    res.json({ message: 'Warehouse deleted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/warehouses/:id/products (Warehouse specific product listing)
router.get('/:id/products', requireAdmin, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT p.*, COALESCE(ws.quantity, 0) as quantity
       FROM products p
       LEFT JOIN warehouse_stock ws ON p.id = ws.product_id AND ws.warehouse_id = $1
       ORDER BY p.id DESC`,
      [req.params.id]
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/warehouses/:id/products/:productId (Inline edit product/stock)
router.put('/:id/products/:productId', requireAdmin, async (req, res) => {
  const { id: warehouse_id, productId } = req.params;
  const { title, category, buy_rate, sell_rate, fav_rate, quantity } = req.body;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(
      `UPDATE products
       SET title=$1, category=$2, buy_rate=$3, sell_rate=$4, fav_rate=$5
       WHERE id=$6`,
      [title, category, buy_rate, sell_rate, fav_rate, productId]
    );

    await client.query(
      `INSERT INTO warehouse_stock (warehouse_id, product_id, quantity)
       VALUES ($1, $2, $3)
       ON CONFLICT (warehouse_id, product_id)
       DO UPDATE SET quantity = EXCLUDED.quantity`,
      [warehouse_id, productId, quantity]
    );

    await client.query('COMMIT');
    res.json({ success: true });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// POST /api/warehouses/:id/upload-excel (Excel Product & Stock Upload)
router.post('/:id/upload-excel', requireAdmin, upload.single('file'), async (req, res) => {
  const { id: warehouse_id } = req.params;
  if (!req.file) return res.status(400).json({ error: "No file uploaded" });

  try {
    const workbook = xlsx.read(req.file.buffer, { type: 'buffer' });
    const sheetNames = workbook.SheetNames;
    let itemsToImport = [];

    // Check if it's the specific SAP/distributor format (PLAN.xls)
    if (sheetNames.includes('LOCAL') || sheetNames.includes('STOCKS')) {
      let localData = [];
      let stocksData = [];
      if (sheetNames.includes('LOCAL')) {
        localData = xlsx.utils.sheet_to_json(workbook.Sheets['LOCAL'], { defval: "" });
      }
      if (sheetNames.includes('STOCKS')) {
        stocksData = xlsx.utils.sheet_to_json(workbook.Sheets['STOCKS'], { defval: "" });
      }

      const stockMap = {};
      stocksData.forEach(row => {
        const code = String(row['Materi'] || row['Material'] || '');
        const qty = parseInt(row['Unrestr.'] || row['Stock'] || 0, 10);
        if (code) stockMap[code] = qty;
      });

      localData.forEach(row => {
        const code = String(row['CODE'] || '');
        if (!code) return;
        itemsToImport.push({
          code: code,
          title: row['PROD.DESCRIPTION'] || row['Description'] || 'Unknown Product',
          category: row['Div'] || 'General',
          buy_rate: parseFloat(row['LCWR'] || 0),
          sell_rate: parseFloat(row['MRP'] || row['LCWR'] || 0),
          fav_rate: parseFloat(row['LCWR'] || row['MRP'] || 0),
          quantity: stockMap[code] || 0
        });
        delete stockMap[code]; // Mark as processed
      });

      // Add remaining stocks that weren't in LOCAL
      Object.keys(stockMap).forEach(code => {
        itemsToImport.push({
          code: code,
          title: `Product ${code}`,
          category: 'General',
          buy_rate: 0, sell_rate: 0, fav_rate: 0,
          quantity: stockMap[code]
        });
      });
    } else {
      // Standard flat sheet logic
      const data = xlsx.utils.sheet_to_json(workbook.Sheets[sheetNames[0]], { defval: "" });
      data.forEach(row => {
        itemsToImport.push({
          code: String(row['Code'] || row['SKU'] || ''),
          title: row['Title'] || row['Name'] || 'Unknown',
          category: row['Category'] || 'General',
          buy_rate: parseFloat(row['Buy Rate'] || row['buy_rate'] || 0),
          sell_rate: parseFloat(row['Sell Rate'] || row['sell_rate'] || 0),
          fav_rate: parseFloat(row['Fav Rate'] || row['fav_rate'] || 0),
          quantity: parseInt(row['Stock'] || row['Quantity'] || row['quantity'] || 0, 10)
        });
      });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      let imported = 0;

      for (const item of itemsToImport) {
        if (!item.title && !item.code) continue;

        let productCode = item.code || `SKU-${Date.now()}-${Math.floor(Math.random()*1000)}`;

        const prodRes = await client.query(
          `INSERT INTO products (code, title, category, buy_rate, sell_rate, fav_rate)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (code) DO UPDATE
           SET title = EXCLUDED.title, category = EXCLUDED.category, buy_rate = EXCLUDED.buy_rate,
               sell_rate = EXCLUDED.sell_rate, fav_rate = EXCLUDED.fav_rate
           RETURNING id`,
          [productCode, item.title, item.category, item.buy_rate, item.sell_rate, item.fav_rate]
        );

        const productId = prodRes.rows[0].id;

        await client.query(
          `INSERT INTO warehouse_stock (warehouse_id, product_id, quantity)
           VALUES ($1, $2, $3)
           ON CONFLICT (warehouse_id, product_id)
           DO UPDATE SET quantity = EXCLUDED.quantity`,
          [warehouse_id, productId, item.quantity]
        );
        imported++;
      }

      await client.query('COMMIT');
      res.json({ message: 'Import successful', imported_count: imported });
    } catch (err) {
      await client.query('ROLLBACK');
      res.status(400).json({ error: 'Database error during import: ' + err.message });
    } finally {
      client.release();
    }
  } catch (err) {
    res.status(500).json({ error: 'Excel parsing error: ' + err.message });
  }
});

module.exports = router;