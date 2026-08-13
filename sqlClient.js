// SQL Database Client for TaskFlow
// Syncs across all browsers (Chrome, Firefox, Safari, Incognito) via Central SQL Database API

import { neon } from 'https://cdn.jsdelivr.net/npm/@neondatabase/serverless@0.9.4/+esm';

let SQL_URL = '';
let neonSql = null;
let isLiveRemoteDb = false;
let isServerApiAvailable = false;
let dbInitialized = false;

const STORAGE_DB_KEY = 'taskflow_sql_db_v1';

function loadLocalDatabaseState() {
  try {
    const raw = localStorage.getItem(STORAGE_DB_KEY);
    if (raw) return JSON.parse(raw);
  } catch (e) {}
  return { users: [], tasks: [] };
}

function saveLocalDatabaseState(dbState) {
  try {
    localStorage.setItem(STORAGE_DB_KEY, JSON.stringify(dbState));
  } catch (e) {}
}

export async function loadEnv() {
  // Check if Central SQL Server API is running
  try {
    const statusRes = await fetch('/api/status');
    if (statusRes.ok) {
      const statusData = await statusRes.json();
      isServerApiAvailable = true;
      SQL_URL = statusData.sqlUrl || 'postgresql://postgres:postgres@localhost:5432/taskflow';
      console.info('[SQL Client] Connected to Central SQL Server API (Multi-Browser Sync Active)');
      return SQL_URL;
    }
  } catch (e) {}

  // Fetch .env if server API is not active
  try {
    const res = await fetch('.env');
    if (res.ok) {
      const text = await res.text();
      const match = text.match(/SQL_URL\s*=\s*(.+)/i) || text.match(/DATABASE_URL\s*=\s*(.+)/i);
      if (match && match[1]) {
        SQL_URL = match[1].trim().replace(/^['"]|['"]$/g, '');
      }
    }
  } catch (err) {}

  if (!SQL_URL) {
    SQL_URL = 'postgresql://postgres:postgres@localhost:5432/taskflow';
  }

  if (SQL_URL.includes('.neon.tech') || SQL_URL.includes('sslmode=require')) {
    try {
      neonSql = neon(SQL_URL);
      isLiveRemoteDb = true;
    } catch (e) {}
  }

  return SQL_URL;
}

export function getSqlUrl() {
  return SQL_URL;
}

export function isRemoteDbActive() {
  return isServerApiAvailable || isLiveRemoteDb;
}

export async function initSqlDatabase() {
  await loadEnv();
  dbInitialized = true;
  return true;
}

// Helper to generate UUIDs
function generateId() {
  return 'id_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 9);
}

// Helper to hash password
async function hashPassword(plainText) {
  const encoder = new TextEncoder();
  const data = encoder.encode(plainText);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

// =========================================================================
// API & SQL EXECUTION (CENTRAL DB SYNC ACROSS ALL BROWSERS)
// =========================================================================

export async function sqlSignUpUser(email, password) {
  if (!dbInitialized) await initSqlDatabase();

  if (isServerApiAvailable) {
    const res = await fetch('/api/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Signup failed');
    return data;
  }

  if (isLiveRemoteDb && neonSql) {
    const normalizedEmail = email.trim().toLowerCase();
    const hashedPassword = await hashPassword(password);
    const newId = generateId();
    const now = new Date().toISOString();
    const existing = await neonSql`SELECT id FROM users WHERE LOWER(email) = ${normalizedEmail}`;
    if (existing.length > 0) throw new Error('User with this email already exists.');
    const result = await neonSql`
      INSERT INTO users (id, email, password, created_at) 
      VALUES (${newId}, ${normalizedEmail}, ${hashedPassword}, ${now}) 
      RETURNING id, email, created_at
    `;
    return result[0];
  }

  // Local Storage Engine
  const db = loadLocalDatabaseState();
  const normalizedEmail = email.trim().toLowerCase();
  if (db.users.find(u => u.email.toLowerCase() === normalizedEmail)) {
    throw new Error('User with this email already exists.');
  }
  const hashedPassword = await hashPassword(password);
  const newUser = { id: generateId(), email: normalizedEmail, password: hashedPassword, created_at: new Date().toISOString() };
  db.users.push(newUser);
  saveLocalDatabaseState(db);
  return { id: newUser.id, email: newUser.email, created_at: newUser.created_at };
}

export async function sqlSignInUser(email, password) {
  if (!dbInitialized) await initSqlDatabase();

  if (isServerApiAvailable) {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Login failed');
    return data;
  }

  if (isLiveRemoteDb && neonSql) {
    const normalizedEmail = email.trim().toLowerCase();
    const hashedPassword = await hashPassword(password);
    const users = await neonSql`
      SELECT id, email, created_at FROM users 
      WHERE LOWER(email) = ${normalizedEmail} AND password = ${hashedPassword}
    `;
    if (users.length === 0) throw new Error('Invalid email or password.');
    return users[0];
  }

  // Local Storage Engine
  const db = loadLocalDatabaseState();
  const normalizedEmail = email.trim().toLowerCase();
  const hashedPassword = await hashPassword(password);
  const user = db.users.find(u => u.email.toLowerCase() === normalizedEmail && u.password === hashedPassword);
  if (!user) throw new Error('Invalid email or password.');
  return { id: user.id, email: user.email, created_at: user.created_at };
}

export async function sqlGetTasks(userId) {
  if (!dbInitialized) await initSqlDatabase();

  if (isServerApiAvailable) {
    const res = await fetch(`/api/tasks?userId=${encodeURIComponent(userId)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to fetch tasks');
    return data;
  }

  if (isLiveRemoteDb && neonSql) {
    return await neonSql`
      SELECT id, user_id, text, priority, done, created_at, updated_at 
      FROM tasks WHERE user_id = ${userId} ORDER BY created_at DESC
    `;
  }

  const db = loadLocalDatabaseState();
  return db.tasks.filter(t => t.user_id === userId).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
}

export async function sqlAddTask(userId, text, priority = 'medium') {
  if (!dbInitialized) await initSqlDatabase();

  if (isServerApiAvailable) {
    const res = await fetch('/api/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, text, priority })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to add task');
    return data;
  }

  if (isLiveRemoteDb && neonSql) {
    const newId = generateId();
    const now = new Date().toISOString();
    const inserted = await neonSql`
      INSERT INTO tasks (id, user_id, text, priority, done, created_at, updated_at) 
      VALUES (${newId}, ${userId}, ${text.trim()}, ${priority}, false, ${now}, ${now}) 
      RETURNING *
    `;
    return inserted[0];
  }

  const db = loadLocalDatabaseState();
  const newTask = { id: generateId(), user_id: userId, text: text.trim(), priority: priority || 'medium', done: false, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
  db.tasks.push(newTask);
  saveLocalDatabaseState(db);
  return newTask;
}

export async function sqlToggleTask(id, userId) {
  if (!dbInitialized) await initSqlDatabase();

  if (isServerApiAvailable) {
    const res = await fetch(`/api/tasks/${encodeURIComponent(id)}/toggle`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to toggle task');
    return data;
  }

  if (isLiveRemoteDb && neonSql) {
    const now = new Date().toISOString();
    const updated = await neonSql`
      UPDATE tasks SET done = NOT done, updated_at = ${now} 
      WHERE id = ${id} AND user_id = ${userId} RETURNING *
    `;
    return updated[0];
  }

  const db = loadLocalDatabaseState();
  const task = db.tasks.find(t => t.id === id && t.user_id === userId);
  if (task) {
    task.done = !task.done;
    saveLocalDatabaseState(db);
  }
  return task;
}

export async function sqlUpdateTaskText(id, userId, newText) {
  if (!dbInitialized) await initSqlDatabase();

  if (isServerApiAvailable) {
    const res = await fetch(`/api/tasks/${encodeURIComponent(id)}/text`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, text: newText })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to update task');
    return data;
  }

  if (isLiveRemoteDb && neonSql) {
    const now = new Date().toISOString();
    const updated = await neonSql`
      UPDATE tasks SET text = ${newText.trim()}, updated_at = ${now} 
      WHERE id = ${id} AND user_id = ${userId} RETURNING *
    `;
    return updated[0];
  }

  const db = loadLocalDatabaseState();
  const task = db.tasks.find(t => t.id === id && t.user_id === userId);
  if (task) {
    task.text = newText.trim();
    saveLocalDatabaseState(db);
  }
  return task;
}

export async function sqlDeleteTask(id, userId) {
  if (!dbInitialized) await initSqlDatabase();

  if (isServerApiAvailable) {
    const res = await fetch(`/api/tasks/${encodeURIComponent(id)}?userId=${encodeURIComponent(userId)}`, {
      method: 'DELETE'
    });
    return res.ok;
  }

  if (isLiveRemoteDb && neonSql) {
    await neonSql`DELETE FROM tasks WHERE id = ${id} AND user_id = ${userId}`;
    return true;
  }

  const db = loadLocalDatabaseState();
  db.tasks = db.tasks.filter(t => !(t.id === id && t.user_id === userId));
  saveLocalDatabaseState(db);
  return true;
}

export async function sqlClearDoneTasks(userId) {
  if (!dbInitialized) await initSqlDatabase();

  if (isServerApiAvailable) {
    const res = await fetch(`/api/tasks-clear-done?userId=${encodeURIComponent(userId)}`, {
      method: 'DELETE'
    });
    return res.ok;
  }

  if (isLiveRemoteDb && neonSql) {
    await neonSql`DELETE FROM tasks WHERE user_id = ${userId} AND done = true`;
    return true;
  }

  const db = loadLocalDatabaseState();
  db.tasks = db.tasks.filter(t => !(t.user_id === userId && t.done === true));
  saveLocalDatabaseState(db);
  return true;
}
