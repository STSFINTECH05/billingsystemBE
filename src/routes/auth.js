const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { pool } = require('../db');
require('dotenv').config();

const ADMIN_PHONE = process.env.ADMIN_PHONE || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';

router.post('/login', async (req, res) => {
  const rawIdentifier = typeof req.body?.phone === 'string'
    ? req.body.phone
    : (typeof req.body?.username === 'string' ? req.body.username : '');
  const cleanIdentifier = rawIdentifier.trim();
  const { password, isStaffLogin } = req.body || {};

  if (!cleanIdentifier || !password) {
    return res.status(400).json({ error: 'Username/mobile and password are required' });
  }

  try {
    if (!isStaffLogin) {
      // Existing Admin login kept intact
      if (cleanIdentifier === ADMIN_PHONE && password === ADMIN_PASSWORD) {
        const token = jwt.sign({ role: 'ADMIN', id: 'admin' }, process.env.JWT_SECRET || 'secret', { expiresIn: '1d' });
        return res.json({
          token,
          user: { id: 'admin', name: 'System Admin', phone: ADMIN_PHONE, role: 'ADMIN', is_subscribed: true },
        });
      }

      // Also allow ADMIN-role staff accounts to sign in on Admin tab
      const adminResult = await pool.query(
        `SELECT * FROM staff WHERE (phone = $1 OR LOWER(COALESCE(username, '')) = LOWER($1)) AND role = 'ADMIN'`,
        [cleanIdentifier]
      );
      const adminStaff = adminResult.rows[0];
      if (!adminStaff || !adminStaff.is_active || !adminStaff.password_hash) {
        return res.status(401).json({ error: 'Invalid admin credentials' });
      }
      const isAdminMatch = await bcrypt.compare(password, adminStaff.password_hash);
      if (!isAdminMatch) {
        return res.status(401).json({ error: 'Invalid admin credentials' });
      }
      const token = jwt.sign(
        { role: adminStaff.role, id: adminStaff.id, warehouse_id: adminStaff.warehouse_id },
        process.env.JWT_SECRET || 'secret',
        { expiresIn: '1d' }
      );
      return res.json({
        token,
        user: {
          id: adminStaff.id,
          name: adminStaff.name,
          phone: adminStaff.phone,
          username: adminStaff.username,
          role: adminStaff.role,
          warehouse_id: adminStaff.warehouse_id,
          is_subscribed: adminStaff.is_subscribed,
        },
      });
    } else {
      // Staff login via username or mobile number
      const result = await pool.query(
        `SELECT * FROM staff WHERE phone = $1 OR LOWER(COALESCE(username, '')) = LOWER($1)`,
        [cleanIdentifier]
      );
      const staff = result.rows[0];
      if (!staff) {
        return res.status(401).json({ error: 'Invalid staff credentials' });
      }
      if (!staff.is_active) {
        return res.status(401).json({ error: 'Account is disabled. Please contact Admin.' });
      }
      if (!staff.password_hash) {
        return res.status(401).json({ error: 'Password not configured for this staff account.' });
      }
      const isMatch = await bcrypt.compare(password, staff.password_hash);
      if (!isMatch) {
        return res.status(401).json({ error: 'Invalid staff credentials' });
      }
      const token = jwt.sign(
        { role: staff.role, id: staff.id, warehouse_id: staff.warehouse_id },
        process.env.JWT_SECRET || 'secret',
        { expiresIn: '1d' }
      );
      return res.json({
        token,
        user: {
          id: staff.id,
          name: staff.name,
          phone: staff.phone,
          username: staff.username,
          role: staff.role,
          warehouse_id: staff.warehouse_id,
          is_subscribed: staff.is_subscribed,
        },
      });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
