const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const dotenv = require('dotenv');
const { initDb } = require('./db');

dotenv.config();
const app = express();

app.use(helmet());

// Flexible CORS setup for local dev and production
const allowedOrigins = [
  'http://localhost:5173',
  process.env.FRONTEND_URL,
  'https://balamurugan-shop-billing.vercel.app',
  'https://billingsystemfe.vercel.app'
].filter(Boolean);

app.use(cors({
  origin: function (origin, callback) {
    const isLocalOrigin = origin && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
    if (!origin || isLocalOrigin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  }
}));

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Init DB on startup
initDb();

// Health check endpoint for deployment verifications
app.get('/api/health', (req, res) => res.json({ status: 'ok', timestamp: new Date() }));

// Routes
app.use('/api/auth', require('./routes/auth'));
app.use('/api/warehouses', require('./routes/warehouses'));
app.use('/api/products', require('./routes/products'));
app.use('/api/customers', require('./routes/customers'));
app.use('/api/staff', require('./routes/staff'));
app.use('/api/billing', require('./routes/billing'));
app.use('/api/helpers', require('./routes/helpers'));
app.use('/api/staff-orders', require('./routes/staffOrders'));
app.use('/api/settings', require('./routes/settings'));
app.use('/api/notifications', require('./routes/notifications'));

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`Backend server running on port ${PORT}`);
});
