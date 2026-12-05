import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';

export type BillingCycle = 'Monthly' | 'Quarterly' | 'Yearly' | 'Weekly' | 'Custom';
export type SubscriptionStatus = 'Active' | 'Cancelled' | 'Archived';

export interface SubscriptionRow {
  id: number;
  name: string;
  logo: string;
  plan: string;
  amount: number;
  cycle: BillingCycle;
  custom_days: number | null;
  category: string;
  start_date: string;
  next_payment_date: string;
  method: string;
  reminder_days: number;
  status: SubscriptionStatus;
  notes: string;
  cancelled_on: string | null;
  reminder_read_for_date: string | null;
  created_at: string;
  updated_at: string;
}

export interface PaymentRow {
  id: number;
  subscription_id: number | null;
  service_name: string;
  amount: number;
  payment_date: string;
  method: string;
  status: string;
  notes: string;
  created_at: string;
}

export interface UploadedFileRow {
  id: number;
  original_name: string;
  stored_name: string;
  file_type: string;
  mime_type: string;
  size_bytes: number;
  processing_status: string;
  extracted_summary: string;
  extracted_items_json: string;
  uploaded_at: string;
}

const instanceDir = path.resolve(process.cwd(), 'instance');
const uploadsDir = path.resolve(process.cwd(), 'uploads');
fs.mkdirSync(instanceDir, { recursive: true });
fs.mkdirSync(uploadsDir, { recursive: true });

const dbPath = path.join(instanceDir, 'autoguard.db');
export const db = new DatabaseSync(dbPath);
db.exec('PRAGMA foreign_keys = ON;');

export function todayISO(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function isValidDateISO(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const parsed = new Date(`${v}T12:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === v;
}

export function daysBetween(targetISO: string, fromISO: string = todayISO()): number {
  const a = new Date(`${targetISO}T12:00:00Z`).getTime();
  const b = new Date(`${fromISO}T12:00:00Z`).getTime();
  return Math.round((a - b) / 86400000);
}

export function advanceDate(dateISO: string, cycle: BillingCycle, customDays?: number | null): string {
  const d = new Date(`${dateISO}T12:00:00Z`);
  if (cycle === 'Weekly') {
    d.setUTCDate(d.getUTCDate() + 7);
  } else if (cycle === 'Quarterly') {
    d.setUTCMonth(d.getUTCMonth() + 3);
  } else if (cycle === 'Yearly') {
    d.setUTCFullYear(d.getUTCFullYear() + 1);
  } else if (cycle === 'Custom') {
    const days = Math.max(1, Math.min(3650, Number(customDays) || 30));
    d.setUTCDate(d.getUTCDate() + days);
  } else {
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return d.toISOString().slice(0, 10);
}

export function monthlyEquivalent(amount: number, cycle: BillingCycle, customDays?: number | null): number {
  if (cycle === 'Yearly') return amount / 12;
  if (cycle === 'Quarterly') return amount / 3;
  if (cycle === 'Weekly') return (amount * 52) / 12;
  if (cycle === 'Custom') {
    const days = Math.max(1, Number(customDays) || 30);
    return (amount * 30.4375) / days;
  }
  return amount;
}

export function yearlyEquivalent(amount: number, cycle: BillingCycle, customDays?: number | null): number {
  if (cycle === 'Yearly') return amount;
  if (cycle === 'Quarterly') return amount * 4;
  if (cycle === 'Weekly') return amount * 52;
  if (cycle === 'Custom') {
    const days = Math.max(1, Number(customDays) || 30);
    return (amount * 365) / days;
  }
  return amount * 12;
}

export function initDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      logo TEXT NOT NULL DEFAULT '',
      plan TEXT NOT NULL DEFAULT 'Standard',
      amount REAL NOT NULL CHECK(amount > 0),
      cycle TEXT NOT NULL DEFAULT 'Monthly',
      custom_days INTEGER DEFAULT NULL,
      category TEXT NOT NULL DEFAULT 'Software',
      start_date TEXT NOT NULL,
      next_payment_date TEXT NOT NULL,
      method TEXT NOT NULL DEFAULT 'UPI',
      reminder_days INTEGER NOT NULL DEFAULT 3,
      status TEXT NOT NULL DEFAULT 'Active',
      notes TEXT NOT NULL DEFAULT '',
      cancelled_on TEXT DEFAULT NULL,
      reminder_read_for_date TEXT DEFAULT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      subscription_id INTEGER DEFAULT NULL,
      service_name TEXT NOT NULL,
      amount REAL NOT NULL CHECK(amount >= 0),
      payment_date TEXT NOT NULL,
      method TEXT NOT NULL DEFAULT 'UPI',
      status TEXT NOT NULL DEFAULT 'Paid',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS uploaded_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      original_name TEXT NOT NULL,
      stored_name TEXT NOT NULL,
      file_type TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      processing_status TEXT NOT NULL DEFAULT 'Processed',
      extracted_summary TEXT NOT NULL DEFAULT '',
      extracted_items_json TEXT NOT NULL DEFAULT '[]',
      uploaded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM subscriptions').get() as { cnt: number };
  if (countRow.cnt === 0) {
    const seed = [
      {
        name: 'Netflix',
        logo: 'N',
        plan: 'Premium',
        amount: 649,
        cycle: 'Monthly',
        category: 'Entertainment',
        start_date: '2026-10-12',
        next_payment_date: '2026-12-12',
        method: 'UPI',
        reminder_days: 3,
        status: 'Active',
        notes: '4K Ultra HD family plan',
      },
      {
        name: 'Spotify',
        logo: '♫',
        plan: 'Individual',
        amount: 119,
        cycle: 'Monthly',
        category: 'Music',
        start_date: '2026-09-05',
        next_payment_date: '2026-12-05',
        method: 'UPI',
        reminder_days: 3,
        status: 'Active',
        notes: 'Ad-free music streaming',
      },
      {
        name: 'YouTube Premium',
        logo: '▶',
        plan: 'Individual',
        amount: 149,
        cycle: 'Monthly',
        category: 'Entertainment',
        start_date: '2026-11-20',
        next_payment_date: '2026-12-20',
        method: 'Card',
        reminder_days: 5,
        status: 'Active',
        notes: 'Includes YouTube Music',
      },
      {
        name: 'Amazon Prime',
        logo: 'a',
        plan: 'Annual',
        amount: 1499,
        cycle: 'Yearly',
        category: 'Shopping & Video',
        start_date: '2026-02-15',
        next_payment_date: '2027-02-15',
        method: 'Card',
        reminder_days: 7,
        status: 'Active',
        notes: 'Annual Prime membership',
      },
      {
        name: 'Google One',
        logo: 'G',
        plan: '100 GB',
        amount: 130,
        cycle: 'Monthly',
        category: 'Cloud Storage',
        start_date: '2026-11-28',
        next_payment_date: '2026-12-28',
        method: 'UPI',
        reminder_days: 3,
        status: 'Active',
        notes: 'Cloud backup and Drive storage',
      },
      {
        name: 'Canva',
        logo: 'C',
        plan: 'Pro',
        amount: 499,
        cycle: 'Monthly',
        category: 'Design',
        start_date: '2026-08-18',
        next_payment_date: '2026-12-18',
        method: 'Card',
        reminder_days: 1,
        status: 'Active',
        notes: 'Brand kit and templates',
      },
      {
        name: 'ChatGPT',
        logo: '✳',
        plan: 'Plus',
        amount: 1999,
        cycle: 'Monthly',
        category: 'AI & Productivity',
        start_date: '2026-11-10',
        next_payment_date: '2026-12-10',
        method: 'Card',
        reminder_days: 3,
        status: 'Active',
        notes: 'Productivity assistant',
      },
    ];

    const insert = db.prepare(`
      INSERT INTO subscriptions
      (name, logo, plan, amount, cycle, custom_days, category, start_date, next_payment_date, method, reminder_days, status, notes)
      VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const s of seed) {
      insert.run(
        s.name,
        s.logo,
        s.plan,
        s.amount,
        s.cycle,
        s.category,
        s.start_date,
        s.next_payment_date,
        s.method,
        s.reminder_days,
        s.status,
        s.notes
      );
    }
  }

  const limitRow = db.prepare('SELECT value FROM settings WHERE key = ?').get('monthly_limit') as
    | { value: string }
    | undefined;
  if (!limitRow) {
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('monthly_limit', '5000');
  }
}

export function getSubscriptions(filters?: {
  status?: string;
  category?: string;
  q?: string;
}): (SubscriptionRow & { days_left: number; payment_state: string; monthly_cost: number; yearly_cost: number })[] {
  const rows = db.prepare('SELECT * FROM subscriptions ORDER BY next_payment_date ASC, id DESC').all() as unknown as SubscriptionRow[];
  const today = todayISO();

  return rows
    .map((r) => {
      const daysLeft = daysBetween(r.next_payment_date, today);
      let paymentState: string = r.status;
      if (r.status === 'Active') {
        if (daysLeft < 0) paymentState = 'Overdue';
        else if (daysLeft === 0) paymentState = 'Due Today';
        else if (daysLeft <= r.reminder_days) paymentState = 'Due Soon';
        else paymentState = 'Active';
      }
      return {
        ...r,
        days_left: daysLeft,
        payment_state: paymentState,
        monthly_cost: Number(monthlyEquivalent(r.amount, r.cycle, r.custom_days).toFixed(2)),
        yearly_cost: Number(yearlyEquivalent(r.amount, r.cycle, r.custom_days).toFixed(2)),
      };
    })
    .filter((r) => {
      if (filters?.status && filters.status !== 'All') {
        if (filters.status === 'Overdue') {
          if (r.payment_state !== 'Overdue') return false;
        } else if (filters.status === 'Due Soon') {
          if (r.payment_state !== 'Due Soon' && r.payment_state !== 'Due Today') return false;
        } else if (r.status !== filters.status) {
          return false;
        }
      }
      if (filters?.category && filters.category !== 'All' && r.category !== filters.category) {
        return false;
      }
      if (filters?.q) {
        const needle = filters.q.toLowerCase();
        const hay = `${r.name} ${r.plan} ${r.category} ${r.notes}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
}
