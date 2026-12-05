import csv
import io
import json
import os
import re
import uuid
from dotenv import load_dotenv
from flask import Flask, jsonify, render_template, request, send_from_directory
from werkzeug.utils import secure_filename

from agents import run_all_agents
from chatbot import answer_chat_question
from database import (
    UPLOADS_DIR,
    advance_date,
    fetch_subscriptions,
    get_connection,
    init_db,
    is_valid_date_iso,
    today_iso,
)

load_dotenv()
init_db()

app = Flask(__name__, template_folder="templates", static_folder="static")
app.config["MAX_CONTENT_LENGTH"] = 10 * 1024 * 1024  # 10 MB

ALLOWED_EXTS = {".pdf", ".csv", ".xlsx", ".png", ".jpg", ".jpeg"}
VALID_CYCLES = {"Monthly", "Quarterly", "Yearly", "Weekly", "Custom"}
VALID_METHODS = {"UPI", "Card", "NetBanking", "Other"}
VALID_STATUSES = {"Active", "Cancelled", "Archived"}


def _infer_category(name: str) -> str:
    n = name.lower()
    if re.search(r"netflix|youtube|hotstar|disney|prime video|hulu", n):
        return "Entertainment"
    if re.search(r"spotify|apple music|gaana|jiosaavn", n):
        return "Music"
    if re.search(r"chatgpt|openai|claude|notion|figma|slack|adobe|canva", n):
        return "AI & Productivity"
    if re.search(r"google one|icloud|dropbox|onedrive|aws|cloud", n):
        return "Cloud Storage"
    return "Software"


def _extract_document(file_path: str, ext: str):
    items = []
    if ext == ".csv":
        try:
            with open(file_path, "r", encoding="utf-8-sig", errors="replace") as f:
                reader = csv.DictReader(f)
                for row in reader:
                    lower_map = {str(k).lower(): v for k, v in row.items() if k}
                    name = next((str(lower_map[k]).strip() for k in lower_map if re.search(r"service|subscription|name|merchant|app", k)), "")
                    amt_raw = next((str(lower_map[k]) for k in lower_map if re.search(r"amount|price|cost|total|charge", k)), "0")
                    amt = float(re.sub(r"[^0-9.]", "", amt_raw) or 0)
                    if name and amt > 0:
                        items.append({
                            "service_name": name[:80],
                            "amount": round(amt, 2),
                            "billing_date": today_iso(),
                            "cycle": "Monthly",
                            "category": _infer_category(name),
                            "method": "Card",
                            "notes": "Extracted from CSV",
                        })
            return ("Extracted" if items else "Needs Review", f"Parsed {len(items)} row(s) from CSV.", items)
        except Exception:
            return ("Manual Entry Recommended", "Unable to parse CSV columns automatically.", [])

    if ext == ".xlsx":
        try:
            import openpyxl
            wb = openpyxl.load_workbook(file_path, read_only=True, data_only=True)
            ws = wb.active
            rows = list(ws.iter_rows(values_only=True))
            if len(rows) >= 2:
                headers = [str(h or "").strip().lower() for h in rows[0]]
                name_idx = next((i for i, h in enumerate(headers) if re.search(r"service|subscription|name|merchant|app", h)), None)
                amt_idx = next((i for i, h in enumerate(headers) if re.search(r"amount|price|cost|total|charge", h)), None)
                if name_idx is not None and amt_idx is not None:
                    for r in rows[1:51]:
                        name = str(r[name_idx] or "").strip()
                        amt = float(re.sub(r"[^0-9.]", "", str(r[amt_idx] or "0")) or 0)
                        if name and amt > 0:
                            items.append({
                                "service_name": name[:80],
                                "amount": round(amt, 2),
                                "billing_date": today_iso(),
                                "cycle": "Monthly",
                                "category": _infer_category(name),
                                "method": "Card",
                                "notes": "Extracted from XLSX",
                            })
            return ("Extracted" if items else "Needs Review", f"Parsed {len(items)} row(s) from XLSX.", items)
        except Exception:
            return ("Manual Entry Recommended", "Unable to parse XLSX workbook automatically.", [])

    if ext == ".pdf":
        try:
            from pypdf import PdfReader
            reader = PdfReader(file_path)
            text = "\n".join((p.extract_text() or "") for p in reader.pages)
            for line in text.splitlines():
                m = re.search(r"(?:₹|INR|Rs\.?|\$)\s*([0-9,]+(?:\.[0-9]{1,2})?)", line, re.I)
                if not m:
                    continue
                amt = float(m.group(1).replace(",", ""))
                if amt <= 0:
                    continue
                cleaned = re.sub(r"(?:₹|INR|Rs\.?|\$)\s*[0-9,]+(?:\.[0-9]{1,2})?", "", line).strip()
                name = " ".join(cleaned.split()[:3])[:60] or "Subscription"
                items.append({
                    "service_name": name,
                    "amount": round(amt, 2),
                    "billing_date": today_iso(),
                    "cycle": "Monthly",
                    "category": _infer_category(name),
                    "method": "Card",
                    "notes": "Extracted from PDF",
                })
            return ("Extracted" if items else "Needs Review", f"Extracted {len(items)} item(s) from PDF.", items)
        except Exception:
            return ("Manual Entry Recommended", "PDF stored securely; enter bill details manually.", [])

    return ("Manual Entry Recommended", "Image stored securely; confirm bill details before saving.", [])


@app.after_request
def add_security_headers(resp):
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    return resp


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/subscriptions", methods=["GET"])
def api_get_subscriptions():
    subs = fetch_subscriptions(
        status_filter=request.args.get("status"),
        category_filter=request.args.get("category"),
        q=request.args.get("q"),
    )
    return jsonify({"subscriptions": subs})


@app.route("/api/subscriptions", methods=["POST"])
def api_create_subscription():
    b = request.get_json(silent=True) or {}
    name = str(b.get("name", "")).strip()[:80]
    logo = str(b.get("logo", "")).strip()[:3] or (name[0].upper() if name else "S")
    plan = str(b.get("plan", "Standard")).strip()[:80] or "Standard"
    try:
        amount = float(b.get("amount", 0))
    except (TypeError, ValueError):
        amount = 0.0
    cycle = b.get("cycle") if b.get("cycle") in VALID_CYCLES else "Monthly"
    custom_days = max(1, min(3650, int(b.get("custom_days") or 30))) if cycle == "Custom" else None
    category = str(b.get("category", "Software")).strip()[:50] or "Software"
    start_date = b.get("start_date") if is_valid_date_iso(b.get("start_date")) else today_iso()
    next_date = b.get("next_payment_date") if is_valid_date_iso(b.get("next_payment_date")) else today_iso()
    method = b.get("method") if b.get("method") in VALID_METHODS else "UPI"
    reminder_days = int(b.get("reminder_days") or 3)
    if reminder_days not in (1, 3, 5, 7, 14):
        reminder_days = 3
    status = b.get("status") if b.get("status") in VALID_STATUSES else "Active"
    notes = str(b.get("notes", "")).strip()[:500]

    if not name or amount <= 0 or start_date > next_date:
        return jsonify({"error": "Valid service name, positive amount, and date order are required."}), 400

    conn = get_connection()
    try:
        cur = conn.execute(
            """
            INSERT INTO subscriptions
            (name, logo, plan, amount, cycle, custom_days, category, start_date, next_payment_date, method, reminder_days, status, notes)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (name, logo, plan, amount, cycle, custom_days, category, start_date, next_date, method, reminder_days, status, notes),
        )
        conn.commit()
        new_id = cur.lastrowid
    finally:
        conn.close()

    created = next((s for s in fetch_subscriptions() if s["id"] == new_id), None)
    return jsonify({"subscription": created}), 201


@app.route("/api/subscriptions/<int:sub_id>", methods=["PUT"])
def api_update_subscription(sub_id: int):
    conn = get_connection()
    try:
        existing = conn.execute("SELECT * FROM subscriptions WHERE id = ?", (sub_id,)).fetchone()
        if not existing:
            return jsonify({"error": "Subscription not found."}), 404
        ex = dict(existing)
        b = request.get_json(silent=True) or {}

        name = str(b.get("name", ex["name"])).strip()[:80]
        logo = str(b.get("logo", ex["logo"])).strip()[:3] or (name[0].upper() if name else "S")
        plan = str(b.get("plan", ex["plan"])).strip()[:80]
        amount = float(b.get("amount", ex["amount"]))
        cycle = b.get("cycle") if b.get("cycle") in VALID_CYCLES else ex["cycle"]
        custom_days = max(1, min(3650, int(b.get("custom_days") or ex["custom_days"] or 30))) if cycle == "Custom" else None
        category = str(b.get("category", ex["category"])).strip()[:50]
        start_date = str(b.get("start_date", ex["start_date"]))
        next_date = str(b.get("next_payment_date", ex["next_payment_date"]))
        method = b.get("method") if b.get("method") in VALID_METHODS else ex["method"]
        reminder_days = int(b.get("reminder_days", ex["reminder_days"]))
        status = b.get("status") if b.get("status") in VALID_STATUSES else ex["status"]
        notes = str(b.get("notes", ex["notes"])).strip()[:500]
        cancelled_on = today_iso() if status == "Cancelled" and ex["status"] != "Cancelled" else (None if status == "Active" else ex["cancelled_on"])

        if not name or amount <= 0 or not is_valid_date_iso(start_date) or not is_valid_date_iso(next_date) or start_date > next_date:
            return jsonify({"error": "Invalid subscription payload."}), 400

        conn.execute(
            """
            UPDATE subscriptions
            SET name=?, logo=?, plan=?, amount=?, cycle=?, custom_days=?, category=?,
                start_date=?, next_payment_date=?, method=?, reminder_days=?, status=?,
                notes=?, cancelled_on=?, updated_at=CURRENT_TIMESTAMP
            WHERE id=?
            """,
            (name, logo, plan, amount, cycle, custom_days, category, start_date, next_date, method, reminder_days, status, notes, cancelled_on, sub_id),
        )
        if status == "Cancelled" and ex["status"] != "Cancelled":
            conn.execute(
                "INSERT INTO payments (subscription_id, service_name, amount, payment_date, method, status, notes) VALUES (?, ?, ?, ?, ?, 'Cancelled', 'Subscription marked cancelled in AutoGuard')",
                (sub_id, name, amount, today_iso(), method),
            )
        conn.commit()
    finally:
        conn.close()

    updated = next((s for s in fetch_subscriptions() if s["id"] == sub_id), None)
    return jsonify({"subscription": updated})


@app.route("/api/subscriptions/<int:sub_id>/mark-paid", methods=["POST"])
def api_mark_paid(sub_id: int):
    conn = get_connection()
    try:
        existing = conn.execute("SELECT * FROM subscriptions WHERE id = ?", (sub_id,)).fetchone()
        if not existing:
            return jsonify({"error": "Subscription not found."}), 404
        ex = dict(existing)
        b = request.get_json(silent=True) or {}
        paid_date = b.get("payment_date") if is_valid_date_iso(b.get("payment_date")) else today_iso()
        base = ex["next_payment_date"] if ex["next_payment_date"] >= paid_date else paid_date
        next_due = advance_date(base, ex["cycle"], ex["custom_days"])

        conn.execute(
            "INSERT INTO payments (subscription_id, service_name, amount, payment_date, method, status, notes) VALUES (?, ?, ?, ?, ?, 'Paid', ?)",
            (sub_id, ex["name"], ex["amount"], paid_date, ex["method"], f"{ex['cycle']} payment recorded"),
        )
        conn.execute(
            "UPDATE subscriptions SET next_payment_date=?, status='Active', cancelled_on=NULL, reminder_read_for_date=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=?",
            (next_due, sub_id),
        )
        conn.commit()
    finally:
        conn.close()

    updated = next((s for s in fetch_subscriptions() if s["id"] == sub_id), None)
    return jsonify({"subscription": updated, "next_payment_date": next_due})


@app.route("/api/reminders/<int:sub_id>/read", methods=["POST"])
def api_mark_reminder_read(sub_id: int):
    conn = get_connection()
    try:
        ex = conn.execute("SELECT next_payment_date FROM subscriptions WHERE id = ?", (sub_id,)).fetchone()
        if not ex:
            return jsonify({"error": "Subscription not found."}), 404
        conn.execute("UPDATE subscriptions SET reminder_read_for_date=? WHERE id=?", (ex["next_payment_date"], sub_id))
        conn.commit()
    finally:
        conn.close()
    return jsonify({"ok": True})


@app.route("/api/subscriptions/<int:sub_id>", methods=["DELETE"])
def api_delete_subscription(sub_id: int):
    conn = get_connection()
    try:
        cur = conn.execute("DELETE FROM subscriptions WHERE id = ?", (sub_id,))
        conn.commit()
        if cur.rowcount == 0:
            return jsonify({"error": "Subscription not found."}), 404
    finally:
        conn.close()
    return jsonify({"deleted": True})


@app.route("/api/payments", methods=["GET", "POST"])
def api_payments():
    conn = get_connection()
    try:
        if request.method == "GET":
            rows = [dict(r) for r in conn.execute("SELECT * FROM payments ORDER BY payment_date DESC, id DESC").fetchall()]
            return jsonify({"payments": rows})

        b = request.get_json(silent=True) or {}
        name = str(b.get("service_name", "")).strip()[:80]
        amount = float(b.get("amount", -1))
        p_date = b.get("payment_date") if is_valid_date_iso(b.get("payment_date")) else today_iso()
        method = b.get("method") if b.get("method") in VALID_METHODS else "UPI"
        status = b.get("status") if b.get("status") in {"Paid", "Recorded", "Cancelled"} else "Paid"
        notes = str(b.get("notes", "")).strip()[:300]
        if not name or amount < 0:
            return jsonify({"error": "Valid service name and non-negative amount required."}), 400
        cur = conn.execute(
            "INSERT INTO payments (subscription_id, service_name, amount, payment_date, method, status, notes) VALUES (NULL, ?, ?, ?, ?, ?, ?)",
            (name, amount, p_date, method, status, notes),
        )
        conn.commit()
        created = dict(conn.execute("SELECT * FROM payments WHERE id = ?", (cur.lastrowid,)).fetchone())
        return jsonify({"payment": created}), 201
    finally:
        conn.close()


@app.route("/api/upcoming", methods=["GET"])
def api_upcoming():
    active = fetch_subscriptions(status_filter="Active")
    return jsonify({
        "overdue": [s for s in active if s["days_left"] < 0],
        "due_today": [s for s in active if s["days_left"] == 0],
        "due_3_days": [s for s in active if 0 < s["days_left"] <= 3],
        "due_7_days": [s for s in active if 3 < s["days_left"] <= 7],
        "unread_reminders": [s for s in active if s["days_left"] <= int(s["reminder_days"]) and s["reminder_read_for_date"] != s["next_payment_date"]],
        "all_upcoming": sorted([s for s in active if s["days_left"] >= 0], key=lambda x: x["days_left"]),
    })


@app.route("/api/analytics/summary", methods=["GET"])
def api_analytics_summary():
    subs = fetch_subscriptions()
    active = [s for s in subs if s["status"] == "Active"]
    conn = get_connection()
    try:
        paid_row = conn.execute("SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total FROM payments WHERE status != 'Cancelled'").fetchone()
        limit_row = conn.execute("SELECT value FROM settings WHERE key = 'monthly_limit'").fetchone()
    finally:
        conn.close()

    return jsonify({
        "total_active": len(active),
        "total_cancelled": len([s for s in subs if s["status"] != "Active"]),
        "monthly_recurring_estimate": round(sum(s["monthly_cost"] for s in active), 2),
        "annual_recurring_estimate": round(sum(s["yearly_cost"] for s in active), 2),
        "due_soon_count": len([s for s in active if 0 <= s["days_left"] <= 7]),
        "overdue_count": len([s for s in active if s["days_left"] < 0]),
        "recorded_payments_count": paid_row["cnt"],
        "recorded_payments_total": round(float(paid_row["total"] or 0), 2),
        "monthly_limit": float(limit_row["value"]) if limit_row else 5000.0,
    })


@app.route("/api/analytics/monthly", methods=["GET"])
def api_analytics_monthly():
    conn = get_connection()
    try:
        rows = [
            dict(r)
            for r in conn.execute(
                "SELECT substr(payment_date, 1, 7) AS month, SUM(amount) AS total, COUNT(*) AS count FROM payments WHERE status != 'Cancelled' GROUP BY substr(payment_date, 1, 7) ORDER BY month ASC"
            ).fetchall()
        ]
    finally:
        conn.close()
    return jsonify({"monthly": rows, "is_actual_history": True})


@app.route("/api/analytics/yearly", methods=["GET"])
def api_analytics_yearly():
    conn = get_connection()
    try:
        rows = [
            dict(r)
            for r in conn.execute(
                "SELECT substr(payment_date, 1, 4) AS year, SUM(amount) AS total, COUNT(*) AS count FROM payments WHERE status != 'Cancelled' GROUP BY substr(payment_date, 1, 4) ORDER BY year ASC"
            ).fetchall()
        ]
    finally:
        conn.close()
    return jsonify({"yearly": rows, "is_actual_history": True})


@app.route("/api/analytics/subscriptions", methods=["GET"])
def api_analytics_subscriptions():
    active = sorted(
        fetch_subscriptions(status_filter="Active"),
        key=lambda s: s["monthly_cost"],
        reverse=True,
    )
    return jsonify({"subscriptions": active, "is_estimate": True})


@app.route("/api/analytics/categories", methods=["GET"])
def api_analytics_categories():
    active = fetch_subscriptions(status_filter="Active")
    agg: dict[str, dict] = {}
    for s in active:
        c = agg.setdefault(s["category"], {"category": s["category"], "monthly_cost": 0.0, "yearly_cost": 0.0, "count": 0})
        c["monthly_cost"] += s["monthly_cost"]
        c["yearly_cost"] += s["yearly_cost"]
        c["count"] += 1
    out = sorted(
        [{**v, "monthly_cost": round(v["monthly_cost"], 2), "yearly_cost": round(v["yearly_cost"], 2)} for v in agg.values()],
        key=lambda x: x["monthly_cost"],
        reverse=True,
    )
    return jsonify({"categories": out, "is_estimate": True})


@app.route("/api/files", methods=["GET"])
def api_list_files():
    conn = get_connection()
    try:
        rows = [dict(r) for r in conn.execute("SELECT * FROM uploaded_files ORDER BY id DESC").fetchall()]
    finally:
        conn.close()
    for r in rows:
        try:
            r["extracted_items"] = json.loads(r.get("extracted_items_json") or "[]")
        except Exception:
            r["extracted_items"] = []
    return jsonify({"files": rows})


@app.route("/api/files/upload", methods=["POST"])
def api_upload_file():
    if "file" not in request.files:
        return jsonify({"error": "No file provided."}), 400
    f = request.files["file"]
    if not f.filename:
        return jsonify({"error": "Empty filename."}), 400

    orig = secure_filename(f.filename)
    ext = os.path.splitext(orig)[1].lower()
    if ext not in ALLOWED_EXTS:
        return jsonify({"error": "Unsupported file type. Allowed: PDF, CSV, XLSX, PNG, JPG, JPEG."}), 400

    stored = f"upload_{uuid.uuid4().hex}{ext}"
    dest = os.path.abspath(os.path.join(UPLOADS_DIR, stored))
    if not dest.startswith(os.path.abspath(UPLOADS_DIR) + os.sep):
        return jsonify({"error": "Invalid storage path."}), 400

    f.save(dest)
    size_bytes = os.path.getsize(dest)
    status_str, summary, items = _extract_document(dest, ext)

    conn = get_connection()
    try:
        cur = conn.execute(
            """
            INSERT INTO uploaded_files
            (original_name, stored_name, file_type, mime_type, size_bytes, processing_status, extracted_summary, extracted_items_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (orig[:180], stored, ext.lstrip(".").upper(), f.mimetype or "application/octet-stream", size_bytes, status_str, summary, json.dumps(items)),
        )
        conn.commit()
        saved = dict(conn.execute("SELECT * FROM uploaded_files WHERE id = ?", (cur.lastrowid,)).fetchone())
    finally:
        conn.close()

    saved["extracted_items"] = items
    return jsonify({"file": saved}), 201


@app.route("/api/files/<int:file_id>/download", methods=["GET"])
def api_download_file(file_id: int):
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM uploaded_files WHERE id = ?", (file_id,)).fetchone()
    finally:
        conn.close()
    if not row:
        return jsonify({"error": "File not found."}), 404
    safe_name = os.path.basename(row["stored_name"])
    return send_from_directory(UPLOADS_DIR, safe_name, as_attachment=True, download_name=row["original_name"])


@app.route("/api/files/<int:file_id>/confirm", methods=["POST"])
def api_confirm_file(file_id: int):
    b = request.get_json(silent=True) or {}
    target_type = "payment" if b.get("target_type") == "payment" else "subscription"
    items = b.get("items") or []
    if not isinstance(items, list) or not items:
        return jsonify({"error": "Provide at least one valid item to import."}), 400

    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM uploaded_files WHERE id = ?", (file_id,)).fetchone()
        if not row:
            return jsonify({"error": "File not found."}), 404
        saved_count = 0
        for item in items:
            name = str(item.get("service_name", "")).strip()[:80]
            try:
                amount = float(item.get("amount", 0))
            except (TypeError, ValueError):
                amount = 0.0
            if not name or amount <= 0:
                continue
            date_str = item.get("billing_date") if is_valid_date_iso(item.get("billing_date")) else today_iso()
            cycle = item.get("cycle") if item.get("cycle") in VALID_CYCLES else "Monthly"
            category = str(item.get("category", "Software")).strip()[:50] or "Software"
            method = item.get("method") if item.get("method") in VALID_METHODS else "Card"
            notes = str(item.get("notes") or f"Imported from {row['original_name']}").strip()[:400]

            if target_type == "payment":
                conn.execute(
                    "INSERT INTO payments (subscription_id, service_name, amount, payment_date, method, status, notes) VALUES (NULL, ?, ?, ?, ?, 'Paid', ?)",
                    (name, amount, date_str, method, notes),
                )
            else:
                next_due = advance_date(date_str, cycle) if date_str < today_iso() else date_str
                conn.execute(
                    "INSERT INTO subscriptions (name, logo, plan, amount, cycle, custom_days, category, start_date, next_payment_date, method, reminder_days, status, notes) VALUES (?, ?, 'Imported', ?, ?, NULL, ?, ?, ?, ?, 3, 'Active', ?)",
                    (name, name[0].upper(), amount, cycle, category, date_str, next_due, method, notes),
                )
            saved_count += 1

        if saved_count == 0:
            return jsonify({"error": "No valid rows provided."}), 400
        conn.execute("UPDATE uploaded_files SET processing_status = 'Imported' WHERE id = ?", (file_id,))
        conn.commit()
    finally:
        conn.close()

    return jsonify({"imported": saved_count, "target_type": target_type})


@app.route("/api/files/<int:file_id>", methods=["DELETE"])
def api_delete_file(file_id: int):
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM uploaded_files WHERE id = ?", (file_id,)).fetchone()
        if not row:
            return jsonify({"error": "File not found."}), 404
        safe_path = os.path.abspath(os.path.join(UPLOADS_DIR, os.path.basename(row["stored_name"])))
        if safe_path.startswith(os.path.abspath(UPLOADS_DIR) + os.sep) and os.path.exists(safe_path):
            os.remove(safe_path)
        conn.execute("DELETE FROM uploaded_files WHERE id = ?", (file_id,))
        conn.commit()
    finally:
        conn.close()
    return jsonify({"deleted": True})


@app.route("/api/agents", methods=["GET"])
def api_agents():
    return jsonify({"agents": run_all_agents()})


@app.route("/api/chat", methods=["POST"])
def api_chat():
    b = request.get_json(silent=True) or {}
    msg = str(b.get("message", "")).strip()
    if not msg:
        return jsonify({"error": "Message cannot be empty."}), 400
    return jsonify(answer_chat_question(msg, b.get("history") or []))


@app.route("/api/settings", methods=["GET", "PUT"])
def api_settings():
    conn = get_connection()
    try:
        if request.method == "GET":
            rows = conn.execute("SELECT key, value FROM settings").fetchall()
            return jsonify({"settings": {r["key"]: r["value"] for r in rows}})
        b = request.get_json(silent=True) or {}
        limit = float(b.get("monthly_limit", 0))
        if limit <= 0:
            return jsonify({"error": "Enter a valid monthly spending limit."}), 400
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('monthly_limit', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (str(limit),),
        )
        conn.commit()
        return jsonify({"monthly_limit": limit})
    finally:
        conn.close()


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=False)
