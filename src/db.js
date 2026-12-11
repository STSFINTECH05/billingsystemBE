const { Pool } = require('pg');
require('dotenv').config();

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('localhost') ? { rejectUnauthorized: false } : false
});

const initDb = async () => {
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');

    // 1. Warehouses
    await client.query(`
      CREATE TABLE IF NOT EXISTS warehouses (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        code VARCHAR(50) UNIQUE NOT NULL,
        location TEXT,
        manager_name VARCHAR(100),
        phone VARCHAR(50),
        is_active BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Default Warehouse
    await client.query(`
      INSERT INTO warehouses (name, code, location, manager_name, phone)
      VALUES ('Balamurugan Main Warehouse', 'WH-01', 'Main Branch', 'Admin', '0000000000')
      ON CONFLICT (code) DO NOTHING;
    `);

    // 2. Products
    await client.query(`
      CREATE TABLE IF NOT EXISTS products (
        id SERIAL PRIMARY KEY,
        code VARCHAR(60) UNIQUE,
        title VARCHAR(255) NOT NULL,
        category VARCHAR(100),
        buy_rate NUMERIC(10, 2) DEFAULT 0,
        sell_rate NUMERIC(10, 2) DEFAULT 0,
        fav_rate NUMERIC(10, 2) DEFAULT 0,
        image_url TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Ensure code column exists for existing DBs
    await client.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS code VARCHAR(60) UNIQUE;`);

    // 3. Warehouse Stock
    await client.query(`
      CREATE TABLE IF NOT EXISTS warehouse_stock (
        id SERIAL PRIMARY KEY,
        warehouse_id INT REFERENCES warehouses(id) ON DELETE CASCADE,
        product_id INT REFERENCES products(id) ON DELETE CASCADE,
        quantity INT DEFAULT 0,
        UNIQUE(warehouse_id, product_id)
      );
    `);

    // 4. Customers
    await client.query(`
      CREATE TABLE IF NOT EXISTS customers (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        phone VARCHAR(50),
        customer_type VARCHAR(20) DEFAULT 'REGULAR',
        address TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 5. Staff
    await client.query(`
      CREATE TABLE IF NOT EXISTS staff (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        phone VARCHAR(50) UNIQUE NOT NULL,
        role VARCHAR(50) DEFAULT 'CASHIER',
        warehouse_id INT REFERENCES warehouses(id) ON DELETE SET NULL,
        password_hash TEXT,
        is_active BOOLEAN DEFAULT TRUE,
        is_subscribed BOOLEAN DEFAULT FALSE,
        subscribed_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await client.query(`ALTER TABLE staff ADD COLUMN IF NOT EXISTS is_subscribed BOOLEAN DEFAULT FALSE;`);
    await client.query(`ALTER TABLE staff ADD COLUMN IF NOT EXISTS subscribed_at TIMESTAMP;`);

    // 6. Invoices
    await client.query(`
      CREATE TABLE IF NOT EXISTS invoices (
        id SERIAL PRIMARY KEY,
        invoice_number VARCHAR(100) UNIQUE NOT NULL,
        warehouse_id INT REFERENCES warehouses(id) ON DELETE SET NULL,
        customer_id INT REFERENCES customers(id) ON DELETE SET NULL,
        customer_name VARCHAR(255),
        customer_phone VARCHAR(50),
        rate_type VARCHAR(50) DEFAULT 'REGULAR',
        subtotal NUMERIC(12, 2) DEFAULT 0,
        grand_total NUMERIC(12, 2) DEFAULT 0,
        total_profit NUMERIC(12, 2) DEFAULT 0,
        photo_url TEXT,
        to_details TEXT,
        discount_amount NUMERIC(12, 2) DEFAULT 0,
        tax_rate NUMERIC(5, 2) DEFAULT 0,
        tax_amount NUMERIC(12, 2) DEFAULT 0,
        payment_method VARCHAR(50) DEFAULT 'CASH',
        payment_status VARCHAR(30) DEFAULT 'PAID',
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS to_details TEXT;`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(12, 2) DEFAULT 0;`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS tax_rate NUMERIC(5, 2) DEFAULT 0;`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS tax_amount NUMERIC(12, 2) DEFAULT 0;`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS payment_method VARCHAR(50) DEFAULT 'CASH';`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS payment_status VARCHAR(30) DEFAULT 'PAID';`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS notes TEXT;`);

    // 7. Invoice Items
    await client.query(`
      CREATE TABLE IF NOT EXISTS invoice_items (
        id SERIAL PRIMARY KEY,
        invoice_id INT REFERENCES invoices(id) ON DELETE CASCADE,
        product_id INT REFERENCES products(id) ON DELETE SET NULL,
        item_title VARCHAR(255) NOT NULL,
        qty INT NOT NULL DEFAULT 1,
        buy_rate NUMERIC(12, 2) DEFAULT 0,
        applied_rate NUMERIC(12, 2) DEFAULT 0,
        line_total NUMERIC(12, 2) DEFAULT 0,
        line_profit NUMERIC(12, 2) DEFAULT 0
      );
    `);

    // 8. Staff Helpers
    await client.query(`
      CREATE TABLE IF NOT EXISTS staff_helpers (
        id SERIAL PRIMARY KEY,
        staff_id INT REFERENCES staff(id) ON DELETE CASCADE,
        warehouse_id INT REFERENCES warehouses(id) ON DELETE SET NULL,
        helper_name VARCHAR(255) NOT NULL,
        helper_phone VARCHAR(50),
        role_note TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 9. Staff Expenses
    await client.query(`
      CREATE TABLE IF NOT EXISTS staff_expenses (
        id SERIAL PRIMARY KEY,
        staff_id INT REFERENCES staff(id) ON DELETE CASCADE,
        helper_id INT REFERENCES staff_helpers(id) ON DELETE SET NULL,
        warehouse_id INT REFERENCES warehouses(id) ON DELETE SET NULL,
        expense_type VARCHAR(50) NOT NULL,
        amount NUMERIC(12, 2) DEFAULT 0,
        notes TEXT,
        expense_date DATE DEFAULT CURRENT_DATE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await client.query('COMMIT');
    console.log('Database tables initialized successfully.');
  } catch (err) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
    }
    console.error('Error initializing database:', err);
  } finally {
    if (client) {
      client.release();
    }
  }
};

module.exports = { pool, initDb };
