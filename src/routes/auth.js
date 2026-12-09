const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { pool } = require('../db');
require('dotenv').config();

const ADMIN_PHONE = process.env.ADMIN_PHONE || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';

router.post('/login', async (req, res) => {
  const { phone, password, isStaffLogin } = req.body;

  try {
    if (!isStaffLogin) {
      if (phone === ADMIN_PHONE && password === ADMIN_PASSWORD) {
        const token = jwt.sign({ role: 'ADMIN', id: 'admin' }, process.env.JWT_SECRET || 'secret', { expiresIn: '1d' });
        return res.json({ token, user: { id: 'admin', name: 'System Admin', phone: ADMIN_PHONE, role: 'ADMIN', is_subscribed: true } });
      } else {
        return res.status(401).json({ error: 'Invalid admin credentials' });
      }
    } else {
      const result = await pool.query('SELECT * FROM staff WHERE phone = $1', [phone]);
      const staff = result.rows[0];
      if (!staff || !staff.is_active) {
        return res.status(401).json({ error: 'Invalid staff credentials or account disabled' });
      }
      const isMatch = await bcrypt.compare(password, staff.password_hash);
      if (!isMatch) {
        return res.status(401).json({ error: 'Invalid staff credentials' });
      }
      const token = jwt.sign({ role: staff.role, id: staff.id, warehouse_id: staff.warehouse_id }, process.env.JWT_SECRET || 'secret', { expiresIn: '1d' });
      return res.json({ token, user: { id: staff.id, name: staff.name, phone: staff.phone, role: staff.role, warehouse_id: staff.warehouse_id, is_subscribed: staff.is_subscribed } });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;