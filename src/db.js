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
        hsn_code VARCHAR(30),
        mrp NUMERIC(10, 2),
        pcs_per_case INT DEFAULT 0,
        gst_percent NUMERIC(5, 2) DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Ensure columns exist for existing DBs
    await client.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS code VARCHAR(60) UNIQUE;`);
    await client.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS hsn_code VARCHAR(30);`);
    await client.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS mrp NUMERIC(10, 2);`);
    await client.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS pcs_per_case INT DEFAULT 0;`);
    await client.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS gst_percent NUMERIC(5, 2) DEFAULT 0;`);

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
        area VARCHAR(120),
        gstin VARCHAR(20),
        state VARCHAR(100),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await client.query(`ALTER TABLE customers ADD COLUMN IF NOT EXISTS area VARCHAR(120);`);
    await client.query(`ALTER TABLE customers ADD COLUMN IF NOT EXISTS gstin VARCHAR(20);`);
    await client.query(`ALTER TABLE customers ADD COLUMN IF NOT EXISTS state VARCHAR(100);`);
    await client.query(`ALTER TABLE customers ADD COLUMN IF NOT EXISTS email VARCHAR(150);`);

    // 5. Staff
    await client.query(`
      CREATE TABLE IF NOT EXISTS staff (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        phone VARCHAR(50) UNIQUE NOT NULL,
        username VARCHAR(100) UNIQUE,
        email VARCHAR(150),
        role VARCHAR(50) DEFAULT 'CASHIER',
        warehouse_id INT REFERENCES warehouses(id) ON DELETE SET NULL,
        password_hash TEXT,
        is_active BOOLEAN DEFAULT TRUE,
        is_subscribed BOOLEAN DEFAULT FALSE,
        subscribed_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await client.query(`ALTER TABLE staff ADD COLUMN IF NOT EXISTS username VARCHAR(100) UNIQUE;`);
    await client.query(`ALTER TABLE staff ADD COLUMN IF NOT EXISTS email VARCHAR(150);`);
    await client.query(`ALTER TABLE staff ADD COLUMN IF NOT EXISTS is_subscribed BOOLEAN DEFAULT FALSE;`);
    await client.query(`ALTER TABLE staff ADD COLUMN IF NOT EXISTS subscribed_at TIMESTAMP;`);

    // Ensure default ADMIN staff user exists in DB
    const bcrypt = require('bcryptjs');
    const defaultAdminHash = await bcrypt.hash(process.env.ADMIN_PASSWORD || 'admin', 10);
    await client.query(`
      INSERT INTO staff (name, phone, username, role, password_hash, is_active)
      VALUES ('System Admin', '0000000000', 'admin', 'ADMIN', $1, TRUE)
      ON CONFLICT (phone) DO UPDATE SET password_hash = $1, is_active = TRUE;
    `, [defaultAdminHash]);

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
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS area VARCHAR(120);`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS customer_gstin VARCHAR(20);`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS is_inter_state BOOLEAN DEFAULT FALSE;`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS is_gst_invoice BOOLEAN DEFAULT TRUE;`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cash_discount NUMERIC(12, 2) DEFAULT 0;`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS round_off NUMERIC(10, 2);`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS net_amount NUMERIC(12, 2);`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS business_snapshot JSONB;`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS approval_status VARCHAR(40) NOT NULL DEFAULT 'APPROVED';`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS created_by_staff_id INT REFERENCES staff(id) ON DELETE SET NULL;`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS created_by_name VARCHAR(255);`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS created_by_role VARCHAR(40) DEFAULT 'ADMIN';`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMP;`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS resubmitted_at TIMESTAMP;`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS submission_count INT DEFAULT 1;`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS approved_by_name VARCHAR(255);`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS approved_at TIMESTAMP;`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS rejected_by_name VARCHAR(255);`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMP;`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS rejection_reason TEXT;`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sent_to_customer_at TIMESTAMP;`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sent_by_name VARCHAR(255);`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sent_channel VARCHAR(50);`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sent_notes TEXT;`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS customer_email VARCHAR(150);`);
    await client.query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS stock_deducted BOOLEAN NOT NULL DEFAULT TRUE;`);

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
        line_profit NUMERIC(12, 2) DEFAULT 0,
        hsn_code VARCHAR(30),
        mrp NUMERIC(10, 2),
        case_count INT DEFAULT 0,
        pcs_count INT DEFAULT 0,
        free_qty INT DEFAULT 0,
        disc_percent NUMERIC(5, 2) DEFAULT 0,
        gst_percent NUMERIC(5, 2) DEFAULT 0,
        taxable_amount NUMERIC(12, 2),
        net_rate NUMERIC(12, 2)
      );
    `);
    await client.query(`ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS hsn_code VARCHAR(30);`);
    await client.query(`ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS mrp NUMERIC(10, 2);`);
    await client.query(`ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS case_count INT DEFAULT 0;`);
    await client.query(`ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS pcs_count INT DEFAULT 0;`);
    await client.query(`ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS free_qty INT DEFAULT 0;`);
    await client.query(`ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS disc_percent NUMERIC(5, 2) DEFAULT 0;`);
    await client.query(`ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS gst_percent NUMERIC(5, 2) DEFAULT 0;`);
    await client.query(`ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS taxable_amount NUMERIC(12, 2);`);
    await client.query(`ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS net_rate NUMERIC(12, 2);`);

    // 10. Business & Invoice Settings
    await client.query(`
      CREATE TABLE IF NOT EXISTS business_settings (
        id SERIAL PRIMARY KEY,
        business_name VARCHAR(255) DEFAULT '',
        logo_url TEXT,
        address TEXT DEFAULT '',
        city_state_pin VARCHAR(255) DEFAULT '',
        mobile VARCHAR(50) DEFAULT '',
        email VARCHAR(120) DEFAULT '',
        gstin VARCHAR(20) DEFAULT '',
        bank_holder VARCHAR(255) DEFAULT '',
        bank_account_no VARCHAR(80) DEFAULT '',
        bank_ifsc VARCHAR(20) DEFAULT '',
        bank_micr VARCHAR(30) DEFAULT '',
        bank_name VARCHAR(150) DEFAULT '',
        bank_branch VARCHAR(150) DEFAULT '',
        invoice_footer TEXT DEFAULT '',
        signature_name VARCHAR(255) DEFAULT '',
        paper_orientation VARCHAR(20) DEFAULT 'landscape',
        gst_enabled BOOLEAN DEFAULT TRUE,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await client.query(`
      INSERT INTO business_settings (id, paper_orientation, gst_enabled)
      VALUES (1, 'landscape', TRUE)
      ON CONFLICT (id) DO NOTHING;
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

    // 10. Staff Orders
    await client.query(`
      CREATE TABLE IF NOT EXISTS staff_orders (
        id SERIAL PRIMARY KEY,
        staff_id INTEGER,
        staff_name VARCHAR(255),
        staff_phone VARCHAR(50),
        native VARCHAR(255),
        shop_name VARCHAR(255),
        shop_owner_info VARCHAR(255),
        items JSONB NOT NULL DEFAULT '[]',
        status VARCHAR(50) NOT NULL DEFAULT 'PENDING',
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);

    // 11. Bill Approval Audit Logs
    await client.query(`
      CREATE TABLE IF NOT EXISTS bill_audit_logs (
        id SERIAL PRIMARY KEY,
        invoice_id INT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
        action VARCHAR(60) NOT NULL,
        actor_id VARCHAR(60),
        actor_name VARCHAR(255) NOT NULL,
        actor_role VARCHAR(40) NOT NULL,
        reason TEXT,
        details JSONB,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_bill_audit_logs_invoice_id ON bill_audit_logs(invoice_id);`);

    // 12. In-App Notifications
    await client.query(`
      CREATE TABLE IF NOT EXISTS notifications (
        id SERIAL PRIMARY KEY,
        recipient_role VARCHAR(30) NOT NULL,
        recipient_user_id INT REFERENCES staff(id) ON DELETE CASCADE,
        type VARCHAR(60) NOT NULL,
        title VARCHAR(255) NOT NULL,
        message TEXT NOT NULL,
        invoice_id INT REFERENCES invoices(id) ON DELETE CASCADE,
        invoice_number VARCHAR(100),
        staff_name VARCHAR(255),
        customer_name VARCHAR(255),
        bill_amount NUMERIC(12, 2) DEFAULT 0,
        rejection_reason TEXT,
        submitted_at TIMESTAMP,
        is_read BOOLEAN NOT NULL DEFAULT FALSE,
        read_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_notifications_recipient ON notifications(recipient_role, recipient_user_id, is_read, created_at DESC);`);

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
