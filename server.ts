import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import multer from 'multer';
import JSZip from 'jszip';
import { createServer as createViteServer } from 'vite';
import {
  advanceDate,
  BillingCycle,
  db,
  getSubscriptions,
  initDatabase,
  isValidDateISO,
  SubscriptionRow,
  todayISO,
  UploadedFileRow,
} from './src/db.js';
import { runAllAgents } from './src/agents.js';
import { extractDocumentData } from './src/extractor.js';
import { answerChatQuestion, ChatMessage } from './src/chatbot.js';

initDatabase();

const app = express();
const PORT = 3000;
const uploadsDir = path.resolve(process.cwd(), 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });

app.use(express.json({ limit: '2mb' }));

// Security headers for API responses
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

const ALLOWED_EXTS = new Set(['.pdf', '.csv', '.xlsx', '.png', '.jpg', '.jpeg']);
const ALLOWED_MIMES = new Set([
  'application/pdf',
  'text/csv',
  'application/csv',
  'text/plain',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'image/png',
  'image/jpeg',
  'application/octet-stream',
]);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadsDir),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const token = crypto.randomBytes(12).toString('hex');
    cb(null, `upload_${Date.now()}_${token}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTS.has(ext)) {
      cb(new Error('Unsupported file type. Allowed: PDF, CSV, XLSX, PNG, JPG, JPEG.'));
      return;
    }
    if (file.mimetype && !ALLOWED_MIMES.has(file.mimetype.toLowerCase())) {
      cb(new Error('Unsupported MIME type for uploaded file.'));
      return;
    }
    cb(null, true);
  },
});

const VALID_CYCLES: BillingCycle[] = ['Monthly', 'Quarterly', 'Yearly', 'Weekly', 'Custom'];

function parsePositiveId(raw: string): number | null {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function resolveUploadPath(storedName: string): string | null {
  const base = path.basename(storedName);
  const resolved = path.resolve(uploadsDir, base);
  if (!resolved.startsWith(uploadsDir + path.sep)) return null;
  return resolved;
}

// ---------------- Subscriptions API ----------------
app.get('/api/subscriptions', (req: Request, res: Response) => {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const category = typeof req.query.category === 'string' ? req.query.category : undefined;
  const q = typeof req.query.q === 'string' ? req.query.q : undefined;
  res.json({ subscriptions: getSubscriptions({ status, category, q }) });
});

app.post('/api/subscriptions', (req: Request, res: Response) => {
  const b = req.body || {};
  const name = String(b.name ?? '').trim().slice(0, 80);
  const logo = String(b.logo ?? '').trim().slice(0, 3) || (name ? name[0].toUpperCase() : 'S');
  const plan = String(b.plan ?? 'Standard').trim().slice(0, 80) || 'Standard';
  const amount = Number(b.amount);
  const cycle = VALID_CYCLES.includes(b.cycle) ? (b.cycle as BillingCycle) : 'Monthly';
  const customDays = cycle === 'Custom' ? Math.max(1, Math.min(3650, Number(b.custom_days) || 30)) : null;
  const category = String(b.category ?? 'Software').trim().slice(0, 50) || 'Software';
  const startDate = isValidDateISO(b.start_date) ? b.start_date : todayISO();
  const nextDate = isValidDateISO(b.next_payment_date) ? b.next_payment_date : todayISO();
  const method = ['UPI', 'Card', 'NetBanking', 'Other'].includes(b.method) ? String(b.method) : 'UPI';
  const reminderDays = [1, 3, 5, 7, 14].includes(Number(b.reminder_days)) ? Number(b.reminder_days) : 3;
  const status = ['Active', 'Cancelled', 'Archived'].includes(b.status) ? String(b.status) : 'Active';
  const notes = String(b.notes ?? '').trim().slice(0, 500);

  if (!name) {
    res.status(400).json({ error: 'Service name is required.' });
    return;
  }
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100_000_000) {
    res.status(400).json({ error: 'Amount must be a positive number.' });
    return;
  }
  if (startDate > nextDate) {
    res.status(400).json({ error: 'Start date cannot be after the next payment date.' });
    return;
  }

  const info = db
    .prepare(
      `INSERT INTO subscriptions
       (name, logo, plan, amount, cycle, custom_days, category, start_date, next_payment_date, method, reminder_days, status, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(name, logo, plan, amount, cycle, customDays, category, startDate, nextDate, method, reminderDays, status, notes);

  const created = getSubscriptions().find((s) => s.id === Number(info.lastInsertRowid));
  res.status(201).json({ subscription: created });
});

app.put('/api/subscriptions/:id', (req: Request, res: Response) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid subscription ID.' });
    return;
  }
  const existing = db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(id) as unknown as SubscriptionRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Subscription not found.' });
    return;
  }

  const b = req.body || {};
  const name = b.name !== undefined ? String(b.name).trim().slice(0, 80) : existing.name;
  const logo = b.logo !== undefined ? String(b.logo).trim().slice(0, 3) || name[0]?.toUpperCase() || 'S' : existing.logo;
  const plan = b.plan !== undefined ? String(b.plan).trim().slice(0, 80) : existing.plan;
  const amount = b.amount !== undefined ? Number(b.amount) : existing.amount;
  const cycle = b.cycle !== undefined && VALID_CYCLES.includes(b.cycle) ? (b.cycle as BillingCycle) : existing.cycle;
  const customDays =
    cycle === 'Custom'
      ? Math.max(1, Math.min(3650, Number(b.custom_days ?? existing.custom_days) || 30))
      : null;
  const category = b.category !== undefined ? String(b.category).trim().slice(0, 50) : existing.category;
  const startDate = b.start_date !== undefined ? String(b.start_date) : existing.start_date;
  const nextDate = b.next_payment_date !== undefined ? String(b.next_payment_date) : existing.next_payment_date;
  const method = b.method !== undefined && ['UPI', 'Card', 'NetBanking', 'Other'].includes(b.method) ? String(b.method) : existing.method;
  const reminderDays = b.reminder_days !== undefined && [1, 3, 5, 7, 14].includes(Number(b.reminder_days)) ? Number(b.reminder_days) : existing.reminder_days;
  const status = b.status !== undefined && ['Active', 'Cancelled', 'Archived'].includes(b.status) ? String(b.status) : existing.status;
  const notes = b.notes !== undefined ? String(b.notes).trim().slice(0, 500) : existing.notes;
  let cancelledOn = existing.cancelled_on;
  if (status === 'Cancelled' && existing.status !== 'Cancelled') {
    cancelledOn = todayISO();
  } else if (status === 'Active') {
    cancelledOn = null;
  }

  if (!name || !Number.isFinite(amount) || amount <= 0 || amount > 100_000_000) {
    res.status(400).json({ error: 'Valid service name and positive amount are required.' });
    return;
  }
  if (!isValidDateISO(startDate) || !isValidDateISO(nextDate) || startDate > nextDate) {
    res.status(400).json({ error: 'Valid start and next payment dates are required.' });
    return;
  }

  db.prepare(
    `UPDATE subscriptions
     SET name = ?, logo = ?, plan = ?, amount = ?, cycle = ?, custom_days = ?, category = ?,
         start_date = ?, next_payment_date = ?, method = ?, reminder_days = ?, status = ?,
         notes = ?, cancelled_on = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`
  ).run(name, logo, plan, amount, cycle, customDays, category, startDate, nextDate, method, reminderDays, status, notes, cancelledOn, id);

  if (status === 'Cancelled' && existing.status !== 'Cancelled') {
    db.prepare(
      `INSERT INTO payments (subscription_id, service_name, amount, payment_date, method, status, notes)
       VALUES (?, ?, ?, ?, ?, 'Cancelled', 'Subscription marked cancelled in AutoGuard')`
    ).run(id, name, amount, todayISO(), method);
  }

  const updated = getSubscriptions().find((s) => s.id === id);
  res.json({ subscription: updated });
});

app.post('/api/subscriptions/:id/mark-paid', (req: Request, res: Response) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid subscription ID.' });
    return;
  }
  const existing = db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(id) as unknown as SubscriptionRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Subscription not found.' });
    return;
  }

  const paidDate = isValidDateISO(req.body?.payment_date) ? String(req.body.payment_date) : todayISO();
  const baseDate = existing.next_payment_date >= paidDate ? existing.next_payment_date : paidDate;
  const nextDue = advanceDate(baseDate, existing.cycle, existing.custom_days);

  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO payments (subscription_id, service_name, amount, payment_date, method, status, notes)
       VALUES (?, ?, ?, ?, ?, 'Paid', ?)`
    ).run(
      id,
      existing.name,
      existing.amount,
      paidDate,
      existing.method,
      String(req.body?.notes || `${existing.cycle} payment recorded`).slice(0, 250)
    );

    db.prepare(
      `UPDATE subscriptions
       SET next_payment_date = ?, status = 'Active', cancelled_on = NULL, reminder_read_for_date = NULL, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`
    ).run(nextDue, id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const updated = getSubscriptions().find((s) => s.id === id);
  res.json({ subscription: updated, next_payment_date: nextDue });
});

app.post('/api/reminders/:id/read', (req: Request, res: Response) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid subscription ID.' });
    return;
  }
  const existing = db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(id) as unknown as SubscriptionRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Subscription not found.' });
    return;
  }
  db.prepare('UPDATE subscriptions SET reminder_read_for_date = ? WHERE id = ?').run(existing.next_payment_date, id);
  res.json({ ok: true });
});

app.delete('/api/subscriptions/:id', (req: Request, res: Response) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid subscription ID.' });
    return;
  }
  const result = db.prepare('DELETE FROM subscriptions WHERE id = ?').run(id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Subscription not found.' });
    return;
  }
  res.json({ deleted: true });
});

// ---------------- Payments & Upcoming API ----------------
app.get('/api/payments', (_req: Request, res: Response) => {
  const rows = db.prepare('SELECT * FROM payments ORDER BY payment_date DESC, id DESC').all();
  res.json({ payments: rows });
});

app.post('/api/payments', (req: Request, res: Response) => {
  const b = req.body || {};
  const serviceName = String(b.service_name ?? '').trim().slice(0, 80);
  const amount = Number(b.amount);
  const paymentDate = isValidDateISO(b.payment_date) ? b.payment_date : todayISO();
  const method = ['UPI', 'Card', 'NetBanking', 'Other'].includes(b.method) ? String(b.method) : 'UPI';
  const status = ['Paid', 'Recorded', 'Cancelled'].includes(b.status) ? String(b.status) : 'Paid';
  const notes = String(b.notes ?? '').trim().slice(0, 300);
  const subId = b.subscription_id ? parsePositiveId(String(b.subscription_id)) : null;

  if (!serviceName || !Number.isFinite(amount) || amount < 0 || amount > 100_000_000) {
    res.status(400).json({ error: 'Valid service name and non-negative amount are required.' });
    return;
  }

  const info = db
    .prepare(
      `INSERT INTO payments (subscription_id, service_name, amount, payment_date, method, status, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(subId, serviceName, amount, paymentDate, method, status, notes);

  const created = db.prepare('SELECT * FROM payments WHERE id = ?').get(Number(info.lastInsertRowid));
  res.status(201).json({ payment: created });
});

app.get('/api/upcoming', (_req: Request, res: Response) => {
  const active = getSubscriptions({ status: 'Active' });
  const overdue = active.filter((s) => s.days_left < 0);
  const dueToday = active.filter((s) => s.days_left === 0);
  const dueIn3 = active.filter((s) => s.days_left > 0 && s.days_left <= 3);
  const dueIn7 = active.filter((s) => s.days_left > 3 && s.days_left <= 7);
  const unreadReminders = active.filter(
    (s) => s.days_left <= s.reminder_days && s.reminder_read_for_date !== s.next_payment_date
  );
  res.json({
    overdue,
    due_today: dueToday,
    due_3_days: dueIn3,
    due_7_days: dueIn7,
    unread_reminders: unreadReminders,
    all_upcoming: active.filter((s) => s.days_left >= 0).sort((a, b) => a.days_left - b.days_left),
  });
});

// ---------------- Analytics API ----------------
app.get('/api/analytics/summary', (_req: Request, res: Response) => {
  const subs = getSubscriptions();
  const active = subs.filter((s) => s.status === 'Active');
  const dueSoon = active.filter((s) => s.days_left >= 0 && s.days_left <= 7);
  const overdue = active.filter((s) => s.days_left < 0);
  const paidRow = db
    .prepare("SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total FROM payments WHERE status != 'Cancelled'")
    .get() as { cnt: number; total: number };
  const limitRow = db.prepare('SELECT value FROM settings WHERE key = ?').get('monthly_limit') as
    | { value: string }
    | undefined;

  res.json({
    total_active: active.length,
    total_cancelled: subs.filter((s) => s.status !== 'Active').length,
    monthly_recurring_estimate: Number(active.reduce((n, s) => n + s.monthly_cost, 0).toFixed(2)),
    annual_recurring_estimate: Number(active.reduce((n, s) => n + s.yearly_cost, 0).toFixed(2)),
    due_soon_count: dueSoon.length,
    overdue_count: overdue.length,
    recorded_payments_count: paidRow.cnt,
    recorded_payments_total: Number(Number(paidRow.total || 0).toFixed(2)),
    monthly_limit: Number(limitRow?.value || 5000),
  });
});

app.get('/api/analytics/monthly', (_req: Request, res: Response) => {
  const rows = db
    .prepare(
      `SELECT substr(payment_date, 1, 7) AS month, SUM(amount) AS total, COUNT(*) AS count
       FROM payments
       WHERE status != 'Cancelled'
       GROUP BY substr(payment_date, 1, 7)
       ORDER BY month ASC`
    )
    .all();
  res.json({ monthly: rows, is_actual_history: true });
});

app.get('/api/analytics/yearly', (_req: Request, res: Response) => {
  const rows = db
    .prepare(
      `SELECT substr(payment_date, 1, 4) AS year, SUM(amount) AS total, COUNT(*) AS count
       FROM payments
       WHERE status != 'Cancelled'
       GROUP BY substr(payment_date, 1, 4)
       ORDER BY year ASC`
    )
    .all();
  res.json({ yearly: rows, is_actual_history: true });
});

app.get('/api/analytics/subscriptions', (_req: Request, res: Response) => {
  const active = getSubscriptions({ status: 'Active' })
    .map((s) => ({
      id: s.id,
      name: s.name,
      category: s.category,
      cycle: s.cycle,
      amount: s.amount,
      monthly_cost: s.monthly_cost,
      yearly_cost: s.yearly_cost,
    }))
    .sort((a, b) => b.monthly_cost - a.monthly_cost);
  res.json({ subscriptions: active, is_estimate: true });
});

app.get('/api/analytics/categories', (_req: Request, res: Response) => {
  const active = getSubscriptions({ status: 'Active' });
  const map = new Map<string, { category: string; monthly_cost: number; yearly_cost: number; count: number }>();
  for (const s of active) {
    const cur = map.get(s.category) || { category: s.category, monthly_cost: 0, yearly_cost: 0, count: 0 };
    cur.monthly_cost += s.monthly_cost;
    cur.yearly_cost += s.yearly_cost;
    cur.count += 1;
    map.set(s.category, cur);
  }
  const categories = [...map.values()]
    .map((c) => ({
      ...c,
      monthly_cost: Number(c.monthly_cost.toFixed(2)),
      yearly_cost: Number(c.yearly_cost.toFixed(2)),
    }))
    .sort((a, b) => b.monthly_cost - a.monthly_cost);
  res.json({ categories, is_estimate: true });
});

// ---------------- File Upload & Extraction API ----------------
app.get('/api/files', (_req: Request, res: Response) => {
  const rows = db.prepare('SELECT * FROM uploaded_files ORDER BY id DESC').all() as unknown as UploadedFileRow[];
  const files = rows.map((f) => {
    let items = [];
    try {
      items = JSON.parse(f.extracted_items_json || '[]');
    } catch {
      items = [];
    }
    return { ...f, extracted_items: items };
  });
  res.json({ files });
});

app.post('/api/files/upload', (req: Request, res: Response) => {
  upload.single('file')(req, res, async (err: unknown) => {
    if (err) {
      const msg = err instanceof Error ? err.message : 'File upload failed.';
      res.status(400).json({ error: msg });
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: 'No file provided.' });
      return;
    }

    const ext = path.extname(req.file.originalname).toLowerCase();
    const fileType = ext.replace('.', '').toUpperCase();
    const extraction = await extractDocumentData(req.file.path, ext, req.file.mimetype || 'application/octet-stream');

    const info = db
      .prepare(
        `INSERT INTO uploaded_files
         (original_name, stored_name, file_type, mime_type, size_bytes, processing_status, extracted_summary, extracted_items_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        req.file.originalname.slice(0, 180),
        req.file.filename,
        fileType,
        req.file.mimetype || 'application/octet-stream',
        req.file.size,
        extraction.processing_status,
        extraction.summary,
        JSON.stringify(extraction.items)
      );

    const saved = db.prepare('SELECT * FROM uploaded_files WHERE id = ?').get(Number(info.lastInsertRowid)) as unknown as UploadedFileRow;
    res.status(201).json({
      file: { ...saved, extracted_items: extraction.items },
    });
  });
});

app.get('/api/files/:id/download', (req: Request, res: Response) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid file ID.' });
    return;
  }
  const row = db.prepare('SELECT * FROM uploaded_files WHERE id = ?').get(id) as unknown as UploadedFileRow | undefined;
  if (!row) {
    res.status(404).json({ error: 'File not found.' });
    return;
  }
  const safePath = resolveUploadPath(row.stored_name);
  if (!safePath || !fs.existsSync(safePath)) {
    res.status(404).json({ error: 'Stored file not found on disk.' });
    return;
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.download(safePath, row.original_name);
});

app.post('/api/files/:id/confirm', (req: Request, res: Response) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid file ID.' });
    return;
  }
  const row = db.prepare('SELECT * FROM uploaded_files WHERE id = ?').get(id) as unknown as UploadedFileRow | undefined;
  if (!row) {
    res.status(404).json({ error: 'File not found.' });
    return;
  }

  const targetType = req.body?.target_type === 'payment' ? 'payment' : 'subscription';
  const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
  if (rawItems.length === 0) {
    res.status(400).json({ error: 'Select or enter at least one valid item to import.' });
    return;
  }

  let savedCount = 0;
  db.exec('BEGIN');
  try {
    for (const item of rawItems) {
      const name = String(item.service_name ?? '').trim().slice(0, 80);
      const amount = Number(item.amount);
      if (!name || !Number.isFinite(amount) || amount <= 0 || amount > 100_000_000) continue;
      const dateStr = isValidDateISO(item.billing_date) ? String(item.billing_date) : todayISO();
      const cycle = VALID_CYCLES.includes(item.cycle) ? (item.cycle as BillingCycle) : 'Monthly';
      const category = String(item.category || 'Software').trim().slice(0, 50) || 'Software';
      const method = ['UPI', 'Card', 'NetBanking', 'Other'].includes(item.method) ? String(item.method) : 'Card';
      const notes = String(item.notes || `Imported from ${row.original_name}`).trim().slice(0, 400);

      if (targetType === 'payment') {
        db.prepare(
          `INSERT INTO payments (subscription_id, service_name, amount, payment_date, method, status, notes)
           VALUES (NULL, ?, ?, ?, ?, 'Paid', ?)`
        ).run(name, amount, dateStr, method, notes);
      } else {
        const nextDue = dateStr < todayISO() ? advanceDate(dateStr, cycle, null) : dateStr;
        db.prepare(
          `INSERT INTO subscriptions
           (name, logo, plan, amount, cycle, custom_days, category, start_date, next_payment_date, method, reminder_days, status, notes)
           VALUES (?, ?, 'Imported', ?, ?, NULL, ?, ?, ?, ?, 3, 'Active', ?)`
        ).run(name, name[0].toUpperCase(), amount, cycle, category, dateStr, nextDue, method, notes);
      }
      savedCount += 1;
    }

    if (savedCount === 0) {
      db.exec('ROLLBACK');
      res.status(400).json({ error: 'No valid rows (positive amount and service name) were provided.' });
      return;
    }

    db.prepare("UPDATE uploaded_files SET processing_status = 'Imported' WHERE id = ?").run(id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  res.json({ imported: savedCount, target_type: targetType });
});

app.delete('/api/files/:id', (req: Request, res: Response) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid file ID.' });
    return;
  }
  const row = db.prepare('SELECT * FROM uploaded_files WHERE id = ?').get(id) as unknown as UploadedFileRow | undefined;
  if (!row) {
    res.status(404).json({ error: 'File not found.' });
    return;
  }
  const safePath = resolveUploadPath(row.stored_name);
  if (safePath && fs.existsSync(safePath)) {
    fs.unlinkSync(safePath);
  }
  db.prepare('DELETE FROM uploaded_files WHERE id = ?').run(id);
  res.json({ deleted: true });
});

// ---------------- AI Agents & Chatbot API ----------------
app.get('/api/agents', (_req: Request, res: Response) => {
  res.json({ agents: runAllAgents() });
});

app.post('/api/chat', async (req: Request, res: Response) => {
  const message = String(req.body?.message ?? '').trim();
  if (!message) {
    res.status(400).json({ error: 'Message cannot be empty.' });
    return;
  }
  const history = Array.isArray(req.body?.history) ? (req.body.history as ChatMessage[]) : [];
  try {
    const result = await answerChatQuestion(message, history);
    res.json(result);
  } catch (err) {
    console.error('Chat error:', err);
    res.status(500).json({ error: 'Unable to process chat request right now.' });
  }
});

// ---------------- Settings & Export ZIP API ----------------
app.get('/api/settings', (_req: Request, res: Response) => {
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  const settings: Record<string, string> = {};
  for (const r of rows) settings[r.key] = r.value;
  res.json({ settings });
});

app.put('/api/settings', (req: Request, res: Response) => {
  const limit = Number(req.body?.monthly_limit);
  if (!Number.isFinite(limit) || limit <= 0 || limit > 100_000_000) {
    res.status(400).json({ error: 'Enter a valid monthly spending limit.' });
    return;
  }
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run('monthly_limit', String(limit));
  res.json({ monthly_limit: limit });
});

app.get('/api/export-zip', async (_req: Request, res: Response) => {
  const flaskRoot = path.resolve(process.cwd(), 'autoguard');
  if (!fs.existsSync(flaskRoot)) {
    res.status(404).json({ error: 'Flask project bundle directory not found.' });
    return;
  }
  const zip = new JSZip();
  const addDir = (dirPath: string, zipFolder: JSZip) => {
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      if (
        entry.name === '__pycache__' ||
        entry.name === '.env' ||
        entry.name.endsWith('.db') ||
        entry.name.endsWith('.db-journal')
      ) {
        continue;
      }
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        const sub = zipFolder.folder(entry.name);
        if (sub) addDir(full, sub);
      } else {
        zipFolder.file(entry.name, fs.readFileSync(full));
      }
    }
  };
  const rootFolder = zip.folder('autoguard');
  if (rootFolder) addDir(flaskRoot, rootFolder);
  const buffer = await zip.generateAsync({ type: 'nodebuffer' });
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="autoguard-flask.zip"');
  res.send(buffer);
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AutoGuard server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
