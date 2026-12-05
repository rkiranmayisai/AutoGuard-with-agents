import os
import sqlite3
from datetime import date, datetime, timedelta
import calendar

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
INSTANCE_DIR = os.path.join(BASE_DIR, "instance")
UPLOADS_DIR = os.path.join(BASE_DIR, "uploads")
DB_PATH = os.path.join(INSTANCE_DIR, "autoguard.db")


def ensure_dirs():
    os.makedirs(INSTANCE_DIR, exist_ok=True)
    os.makedirs(UPLOADS_DIR, exist_ok=True)


def get_connection():
    ensure_dirs()
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


def today_iso() -> str:
    return date.today().isoformat()


def is_valid_date_iso(val: str) -> bool:
    if not isinstance(val, str):
        return False
    try:
        datetime.strptime(val, "%Y-%m-%d")
        return True
    except ValueError:
        return False


def days_between(target_iso: str, from_iso: str | None = None) -> int:
    start = date.fromisoformat(from_iso or today_iso())
    end = date.fromisoformat(target_iso)
    return (end - start).days


def advance_date(date_iso: str, cycle: str, custom_days: int | None = None) -> str:
    d = date.fromisoformat(date_iso)
    if cycle == "Weekly":
        return (d + timedelta(days=7)).isoformat()
    if cycle == "Custom":
        days = max(1, min(3650, int(custom_days or 30)))
        return (d + timedelta(days=days)).isoformat()
    months = 12 if cycle == "Yearly" else (3 if cycle == "Quarterly" else 1)
    y = d.year + (d.month - 1 + months) // 12
    m = (d.month - 1 + months) % 12 + 1
    max_day = calendar.monthrange(y, m)[1]
    return date(y, m, min(d.day, max_day)).isoformat()


def monthly_equivalent(amount: float, cycle: str, custom_days: int | None = None) -> float:
    if cycle == "Yearly":
        return amount / 12.0
    if cycle == "Quarterly":
        return amount / 3.0
    if cycle == "Weekly":
        return (amount * 52.0) / 12.0
    if cycle == "Custom":
        days = max(1, int(custom_days or 30))
        return (amount * 30.4375) / days
    return amount


def yearly_equivalent(amount: float, cycle: str, custom_days: int | None = None) -> float:
    if cycle == "Yearly":
        return amount
    if cycle == "Quarterly":
        return amount * 4.0
    if cycle == "Weekly":
        return amount * 52.0
    if cycle == "Custom":
        days = max(1, int(custom_days or 30))
        return (amount * 365.0) / days
    return amount * 12.0


def init_db():
    conn = get_connection()
    try:
        conn.executescript(
            """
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
            """
        )

        cnt = conn.execute("SELECT COUNT(*) AS c FROM subscriptions").fetchone()["c"]
        if cnt == 0:
            seed = [
                ("Netflix", "N", "Premium", 649, "Monthly", "Entertainment", "2026-10-12", "2026-12-12", "UPI", 3, "Active", "4K Ultra HD family plan"),
                ("Spotify", "♫", "Individual", 119, "Monthly", "Music", "2026-09-05", "2026-12-05", "UPI", 3, "Active", "Ad-free music streaming"),
                ("YouTube Premium", "▶", "Individual", 149, "Monthly", "Entertainment", "2026-11-20", "2026-12-20", "Card", 5, "Active", "Includes YouTube Music"),
                ("Amazon Prime", "a", "Annual", 1499, "Yearly", "Shopping & Video", "2026-02-15", "2027-02-15", "Card", 7, "Active", "Annual Prime membership"),
                ("Google One", "G", "100 GB", 130, "Monthly", "Cloud Storage", "2026-11-28", "2026-12-28", "UPI", 3, "Active", "Cloud backup and Drive storage"),
                ("Canva", "C", "Pro", 499, "Monthly", "Design", "2026-08-18", "2026-12-18", "Card", 1, "Active", "Brand kit and templates"),
                ("ChatGPT", "✳", "Plus", 1999, "Monthly", "AI & Productivity", "2026-11-10", "2026-12-10", "Card", 3, "Active", "Productivity assistant"),
            ]
            conn.executemany(
                """
                INSERT INTO subscriptions
                (name, logo, plan, amount, cycle, custom_days, category, start_date, next_payment_date, method, reminder_days, status, notes)
                VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)
                """,
                seed,
            )

        conn.execute("INSERT OR IGNORE INTO settings (key, value) VALUES ('monthly_limit', '5000')")
        conn.commit()
    finally:
        conn.close()


def fetch_subscriptions(status_filter: str | None = None, category_filter: str | None = None, q: str | None = None):
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT * FROM subscriptions ORDER BY next_payment_date ASC, id DESC"
        ).fetchall()
    finally:
        conn.close()

    today = today_iso()
    out = []
    for r in rows:
        item = dict(r)
        days_left = days_between(item["next_payment_date"], today)
        payment_state = item["status"]
        if item["status"] == "Active":
            if days_left < 0:
                payment_state = "Overdue"
            elif days_left == 0:
                payment_state = "Due Today"
            elif days_left <= int(item["reminder_days"]):
                payment_state = "Due Soon"
            else:
                payment_state = "Active"

        item["days_left"] = days_left
        item["payment_state"] = payment_state
        item["monthly_cost"] = round(monthly_equivalent(item["amount"], item["cycle"], item["custom_days"]), 2)
        item["yearly_cost"] = round(yearly_equivalent(item["amount"], item["cycle"], item["custom_days"]), 2)

        if status_filter and status_filter != "All":
            if status_filter == "Overdue" and payment_state != "Overdue":
                continue
            elif status_filter == "Due Soon" and payment_state not in ("Due Soon", "Due Today"):
                continue
            elif status_filter not in ("Overdue", "Due Soon") and item["status"] != status_filter:
                continue

        if category_filter and category_filter != "All" and item["category"] != category_filter:
            continue

        if q:
            needle = q.lower()
            hay = f"{item['name']} {item['plan']} {item['category']} {item['notes']}".lower()
            if needle not in hay:
                continue

        out.append(item)
    return out
