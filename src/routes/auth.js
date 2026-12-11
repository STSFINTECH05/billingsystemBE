const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { pool } = require('../db');
require('dotenv').config();

const ADMIN_PHONE = process.env.ADMIN_PHONE || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';

router.post('/login', async (req, res) => {
  const cleanPhone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
  const { password, isStaffLogin } = req.body || {};

  if (isStaffLogin) {
    return res.status(403).json({ error: 'Only Admin login is enabled for this system' });
  }

  if (!cleanPhone || !password) {
    return res.status(400).json({ error: 'Admin username and password are required' });
  }

  try {
    if (cleanPhone === ADMIN_PHONE && password === ADMIN_PASSWORD) {
      const token = jwt.sign({ role: 'ADMIN', id: 'admin' }, process.env.JWT_SECRET || 'secret', { expiresIn: '1d' });
      return res.json({ token, user: { id: 'admin', name: 'System Admin', phone: ADMIN_PHONE, role: 'ADMIN', is_subscribed: true } });
    }

    // Also allow existing ADMIN-role accounts in staff table to sign in
    const adminResult = await pool.query('SELECT * FROM staff WHERE phone = $1 AND role = $2', [cleanPhone, 'ADMIN']);
    const adminStaff = adminResult.rows[0];
    if (!adminStaff || !adminStaff.is_active || !adminStaff.password_hash) {
      return res.status(401).json({ error: 'Invalid admin credentials' });
    }
    const isAdminMatch = await bcrypt.compare(password, adminStaff.password_hash);
    if (!isAdminMatch) {
      return res.status(401).json({ error: 'Invalid admin credentials' });
    }
    const token = jwt.sign({ role: adminStaff.role, id: adminStaff.id, warehouse_id: adminStaff.warehouse_id }, process.env.JWT_SECRET || 'secret', { expiresIn: '1d' });
    return res.json({ token, user: { id: adminStaff.id, name: adminStaff.name, phone: adminStaff.phone, role: adminStaff.role, warehouse_id: adminStaff.warehouse_id, is_subscribed: adminStaff.is_subscribed } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;