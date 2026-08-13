import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import pg from 'pg';
import sqlite3 from 'sqlite3';

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static('.'));

// Parse .env file manually or via dotenv
let SQL_URL = process.env.SQL_URL || '';
if (!SQL_URL && fs.existsSync('.env')) {
  const envContent = fs.readFileSync('.env', 'utf8');
  const match = envContent.match(/SQL_URL\s*=\s*(.+)/i) || envContent.match(/DATABASE_URL\s*=\s*(.+)/i);
  if (match && match[1]) {
    SQL_URL = match[1].trim().replace(/^['"]|['"]$/g, '');
  }
}
if (!SQL_URL) {
  SQL_URL = 'postgresql://postgres:postgres@localhost:5432/taskflow';
}

console.log('[Server] Connecting with SQL URL:', SQL_URL);

let pgPool = null;
let sqliteDb = null;
let usePostgres = false;

// Attempt PostgreSQL connection
if (SQL_URL.startsWith('postgres://') || SQL_URL.startsWith('postgresql://')) {
  try {
    pgPool = new pg.Pool({ connectionString: SQL_URL, connectionTimeoutMillis: 3000 });
    // Test query
    const client = await pgPool.connect();
    client.release();
    usePostgres = true;
    console.log('[Server] Successfully connected to PostgreSQL Database!');
  } catch (err) {
    console.warn('[Server] Could not connect to PostgreSQL instance directly, using SQLite persistent database fallback (taskflow.db):', err.message);
    usePostgres = false;
  }
}

if (!usePostgres) {
  const dbPath = path.resolve('taskflow.db');
  sqliteDb = new sqlite3.Database(dbPath);
  console.log('[Server] Connected to SQLite Database at:', dbPath);
}

// Database Helper
async function query(sql, params = []) {
  if (usePostgres && pgPool) {
    // Convert ? to $1, $2 for Postgres
    let paramIndex = 1;
    const pgSql = sql.replace(/\?/g, () => `$${paramIndex++}`);
    const res = await pgPool.query(pgSql, params);
    return res.rows;
  } else {
    return new Promise((resolve, reject) => {
      const isSelect = sql.trim().toUpperCase().startsWith('SELECT');
      if (isSelect) {
        sqliteDb.all(sql, params, (err, rows) => {
          if (err) reject(err);
          else resolve(rows || []);
        });
      } else {
        sqliteDb.run(sql, params, function (err) {
          if (err) reject(err);
          else resolve([{ id: this.lastID, changes: this.changes }]);
        });
      }
    });
  }
}

// Initialize DDL Tables
async function initTables() {
  const userDdl = `
    CREATE TABLE IF NOT EXISTS users (
      id VARCHAR(255) PRIMARY KEY,
      email VARCHAR(255) UNIQUE NOT NULL,
      password VARCHAR(255) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;
  const taskDdl = `
    CREATE TABLE IF NOT EXISTS tasks (
      id VARCHAR(255) PRIMARY KEY,
      user_id VARCHAR(255) NOT NULL,
      text TEXT NOT NULL,
      priority VARCHAR(50) DEFAULT 'medium',
      done BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;
  await query(userDdl);
  await query(taskDdl);
  console.log('[Server] SQL Tables initialized successfully.');
}

await initTables().catch(err => console.error('[Server] Init DDL Error:', err));

// Password Hashing
function hashPassword(str) {
  return crypto.createHash('sha256').update(str).digest('hex');
}

// =========================================================================
// API ENDPOINTS FOR MULTI-BROWSER CENTRAL SYNC
// =========================================================================

app.get('/api/status', (req, res) => {
  res.json({ status: 'ok', engine: usePostgres ? 'PostgreSQL' : 'SQLite', sqlUrl: SQL_URL });
});

// Signup
app.post('/api/auth/signup', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });

    const normalizedEmail = email.trim().toLowerCase();
    const existing = await query('SELECT id FROM users WHERE LOWER(email) = ?', [normalizedEmail]);
    if (existing.length > 0) {
      return res.status(400).json({ error: 'User with this email already exists.' });
    }

    const userId = 'id_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 9);
    const hashedPassword = hashPassword(password);
    const now = new Date().toISOString();

    await query('INSERT INTO users (id, email, password, created_at) VALUES (?, ?, ?, ?)', [userId, normalizedEmail, hashedPassword, now]);
    res.json({ id: userId, email: normalizedEmail, created_at: now });
  } catch (err) {
    console.error('Signup error:', err);
    res.status(500).json({ error: err.message });
  }
});

// Login
app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });

    const normalizedEmail = email.trim().toLowerCase();
    const hashedPassword = hashPassword(password);

    const users = await query('SELECT id, email, created_at FROM users WHERE LOWER(email) = ? AND password = ?', [normalizedEmail, hashedPassword]);
    if (users.length === 0) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    res.json(users[0]);
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: err.message });
  }
});

// Get Tasks
app.get('/api/tasks', async (req, res) => {
  try {
    const { userId } = req.query;
    if (!userId) return res.status(400).json({ error: 'userId parameter required' });

    const tasks = await query('SELECT id, user_id, text, priority, done, created_at, updated_at FROM tasks WHERE user_id = ? ORDER BY created_at DESC', [userId]);
    // Format boolean for SQLite compatibility
    const formatted = tasks.map(t => ({ ...t, done: Boolean(t.done) }));
    res.json(formatted);
  } catch (err) {
    console.error('Get tasks error:', err);
    res.status(500).json({ error: err.message });
  }
});

// Add Task
app.post('/api/tasks', async (req, res) => {
  try {
    const { userId, text, priority } = req.body;
    if (!userId || !text) return res.status(400).json({ error: 'userId and text required' });

    const taskId = 'id_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 9);
    const now = new Date().toISOString();
    const prio = priority || 'medium';

    await query('INSERT INTO tasks (id, user_id, text, priority, done, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [taskId, userId, text.trim(), prio, 0, now, now]);

    res.json({ id: taskId, user_id: userId, text: text.trim(), priority: prio, done: false, created_at: now, updated_at: now });
  } catch (err) {
    console.error('Add task error:', err);
    res.status(500).json({ error: err.message });
  }
});

// Toggle Task Done
app.put('/api/tasks/:id/toggle', async (req, res) => {
  try {
    const { id } = req.params;
    const { userId } = req.body;
    const now = new Date().toISOString();

    const tasks = await query('SELECT done FROM tasks WHERE id = ? AND user_id = ?', [id, userId]);
    if (tasks.length === 0) return res.status(404).json({ error: 'Task not found' });

    const newDone = tasks[0].done ? 0 : 1;
    await query('UPDATE tasks SET done = ?, updated_at = ? WHERE id = ? AND user_id = ?', [newDone, now, id, userId]);

    res.json({ id, done: Boolean(newDone), updated_at: now });
  } catch (err) {
    console.error('Toggle task error:', err);
    res.status(500).json({ error: err.message });
  }
});

// Update Task Text
app.put('/api/tasks/:id/text', async (req, res) => {
  try {
    const { id } = req.params;
    const { userId, text } = req.body;
    const now = new Date().toISOString();

    await query('UPDATE tasks SET text = ?, updated_at = ? WHERE id = ? AND user_id = ?', [text.trim(), now, id, userId]);
    res.json({ id, text: text.trim(), updated_at: now });
  } catch (err) {
    console.error('Update text error:', err);
    res.status(500).json({ error: err.message });
  }
});

// Delete Task
app.delete('/api/tasks/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { userId } = req.query;
    await query('DELETE FROM tasks WHERE id = ? AND user_id = ?', [id, userId]);
    res.json({ success: true, id });
  } catch (err) {
    console.error('Delete task error:', err);
    res.status(500).json({ error: err.message });
  }
});

// Clear Done Tasks
app.delete('/api/tasks-clear-done', async (req, res) => {
  try {
    const { userId } = req.query;
    await query('DELETE FROM tasks WHERE user_id = ? AND (done = 1 OR done = true)', [userId]);
    res.json({ success: true });
  } catch (err) {
    console.error('Clear done error:', err);
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`🚀 TaskFlow Central SQL Server running at http://localhost:${PORT}`);
});
