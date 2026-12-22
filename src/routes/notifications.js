const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const { authenticateToken } = require('../middleware/auth');
const { notificationHub } = require('../utils/notificationHub');

router.use(authenticateToken);

// GET /api/notifications/stream - Real-time Server-Sent Events stream for instant in-app notifications
router.get('/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  const isAdmin = req.user.role === 'ADMIN';
  const userId = req.user.id;

  const sendEvent = (event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  sendEvent('connected', { ok: true, role: req.user.role, id: userId });

  const onNotification = (notification) => {
    const matchesAdmin = isAdmin && notification.recipient_role === 'ADMIN';
    const matchesStaff =
      !isAdmin &&
      notification.recipient_role === 'STAFF' &&
      Number(notification.recipient_user_id) === Number(userId);

    if (matchesAdmin || matchesStaff) {
      sendEvent('notification', notification);
    }
  };

  notificationHub.on('notification', onNotification);

  const heartbeat = setInterval(() => {
    res.write(': ping\n\n');
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    notificationHub.off('notification', onNotification);
  });
});

// GET /api/notifications - List notifications and unread count for logged-in role/user
router.get('/', async (req, res) => {
  try {
    const isAdmin = req.user.role === 'ADMIN';
    const limit = Math.min(100, Math.max(10, parseInt(req.query.limit || '40', 10) || 40));

    let listQuery;
    let countQuery;
    let params;

    if (isAdmin) {
      listQuery = `
        SELECT * FROM notifications
        WHERE recipient_role = 'ADMIN'
        ORDER BY is_read ASC, created_at DESC
        LIMIT $1
      `;
      countQuery = `
        SELECT COUNT(*) AS unread_count
        FROM notifications
        WHERE recipient_role = 'ADMIN' AND is_read = FALSE
      `;
      params = [limit];
    } else {
      listQuery = `
        SELECT * FROM notifications
        WHERE recipient_role = 'STAFF' AND recipient_user_id = $1
        ORDER BY is_read ASC, created_at DESC
        LIMIT $2
      `;
      countQuery = `
        SELECT COUNT(*) AS unread_count
        FROM notifications
        WHERE recipient_role = 'STAFF' AND recipient_user_id = $1 AND is_read = FALSE
      `;
      params = [req.user.id, limit];
    }

    const [listRes, countRes] = await Promise.all([
      pool.query(listQuery, params),
      pool.query(countQuery, isAdmin ? [] : [req.user.id]),
    ]);

    res.json({
      notifications: listRes.rows,
      unread_count: parseInt(countRes.rows[0]?.unread_count || 0, 10),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/notifications/read-all - Mark all notifications read for current user
router.patch('/read-all', async (req, res) => {
  try {
    const isAdmin = req.user.role === 'ADMIN';
    if (isAdmin) {
      await pool.query(
        `UPDATE notifications SET is_read = TRUE, read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
         WHERE recipient_role = 'ADMIN' AND is_read = FALSE`
      );
    } else {
      await pool.query(
        `UPDATE notifications SET is_read = TRUE, read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
         WHERE recipient_role = 'STAFF' AND recipient_user_id = $1 AND is_read = FALSE`,
        [req.user.id]
      );
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/notifications/:id/read - Mark single notification read
router.patch('/:id/read', async (req, res) => {
  const { id } = req.params;
  try {
    const isAdmin = req.user.role === 'ADMIN';
    const result = isAdmin
      ? await pool.query(
          `UPDATE notifications SET is_read = TRUE, read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
           WHERE id = $1 AND recipient_role = 'ADMIN' RETURNING *`,
          [id]
        )
      : await pool.query(
          `UPDATE notifications SET is_read = TRUE, read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
           WHERE id = $1 AND recipient_role = 'STAFF' AND recipient_user_id = $2 RETURNING *`,
          [id, req.user.id]
        );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Notification not found' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
