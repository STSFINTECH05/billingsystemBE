const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const { authenticateToken, requireAdmin } = require('../middleware/auth');

const GSTIN_REGEX = /^[0-9A-Za-z]{15}$/;
const IFSC_REGEX = /^[A-Za-z]{4}0[0-9A-Za-z]{6}$/;

// GET /api/settings/public - Non-sensitive branding for Login/Landing screen
router.get('/public', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT business_name, logo_url, city_state_pin FROM business_settings WHERE id = 1'
    );
    res.json(result.rows[0] || { business_name: '', logo_url: '', city_state_pin: '' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/settings (Authenticated users for POS FROM block & Invoice printing)
router.get('/', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM business_settings WHERE id = 1');
    if (result.rows.length === 0) {
      return res.json({
        id: 1,
        business_name: '',
        logo_url: '',
        address: '',
        city_state_pin: '',
        mobile: '',
        email: '',
        gstin: '',
        bank_holder: '',
        bank_account_no: '',
        bank_ifsc: '',
        bank_micr: '',
        bank_name: '',
        bank_branch: '',
        invoice_footer: '',
        signature_name: '',
        paper_orientation: 'landscape',
        gst_enabled: true,
      });
    }
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/settings (Admin only)
router.put('/', authenticateToken, requireAdmin, async (req, res) => {
  const {
    business_name = '',
    logo_url = '',
    address = '',
    city_state_pin = '',
    mobile = '',
    email = '',
    gstin = '',
    bank_holder = '',
    bank_account_no = '',
    bank_ifsc = '',
    bank_micr = '',
    bank_name = '',
    bank_branch = '',
    invoice_footer = '',
    signature_name = '',
    paper_orientation = 'landscape',
    gst_enabled = true,
  } = req.body || {};

  const cleanGstin = String(gstin || '').trim().toUpperCase();
  const cleanIfsc = String(bank_ifsc || '').trim().toUpperCase();

  if (cleanGstin && !GSTIN_REGEX.test(cleanGstin)) {
    return res.status(400).json({ error: 'GST Number (GSTIN) must be exactly 15 alphanumeric characters.' });
  }
  if (cleanIfsc && !IFSC_REGEX.test(cleanIfsc)) {
    return res.status(400).json({ error: 'IFSC Code must be 11 characters (e.g. HDFC0001234).' });
  }

  const orientation = paper_orientation === 'portrait' ? 'portrait' : 'landscape';

  try {
    const result = await pool.query(
      `INSERT INTO business_settings (
         id, business_name, logo_url, address, city_state_pin, mobile, email, gstin,
         bank_holder, bank_account_no, bank_ifsc, bank_micr, bank_name, bank_branch,
         invoice_footer, signature_name, paper_orientation, gst_enabled, updated_at
       )
       VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, CURRENT_TIMESTAMP)
       ON CONFLICT (id) DO UPDATE SET
         business_name = EXCLUDED.business_name,
         logo_url = EXCLUDED.logo_url,
         address = EXCLUDED.address,
         city_state_pin = EXCLUDED.city_state_pin,
         mobile = EXCLUDED.mobile,
         email = EXCLUDED.email,
         gstin = EXCLUDED.gstin,
         bank_holder = EXCLUDED.bank_holder,
         bank_account_no = EXCLUDED.bank_account_no,
         bank_ifsc = EXCLUDED.bank_ifsc,
         bank_micr = EXCLUDED.bank_micr,
         bank_name = EXCLUDED.bank_name,
         bank_branch = EXCLUDED.bank_branch,
         invoice_footer = EXCLUDED.invoice_footer,
         signature_name = EXCLUDED.signature_name,
         paper_orientation = EXCLUDED.paper_orientation,
         gst_enabled = EXCLUDED.gst_enabled,
         updated_at = CURRENT_TIMESTAMP
       RETURNING *`,
      [
        String(business_name || '').trim(),
        logo_url || null,
        String(address || '').trim(),
        String(city_state_pin || '').trim(),
        String(mobile || '').trim(),
        String(email || '').trim(),
        cleanGstin,
        String(bank_holder || '').trim(),
        String(bank_account_no || '').trim(),
        cleanIfsc,
        String(bank_micr || '').trim(),
        String(bank_name || '').trim(),
        String(bank_branch || '').trim(),
        String(invoice_footer || '').trim(),
        String(signature_name || '').trim(),
        orientation,
        Boolean(gst_enabled),
      ]
    );
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
