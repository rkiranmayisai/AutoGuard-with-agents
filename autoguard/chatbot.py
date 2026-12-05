import json
import os
import re
from groq import Groq
from agents import run_all_agents
from database import fetch_subscriptions, get_connection


def _build_live_context():
    subs = fetch_subscriptions()
    active = [s for s in subs if s["status"] == "Active"]
    cancelled = [s for s in subs if s["status"] != "Active"]

    conn = get_connection()
    try:
        payments = [
            dict(r)
            for r in conn.execute(
                "SELECT id, service_name, amount, payment_date, method, status FROM payments ORDER BY payment_date DESC LIMIT 25"
            ).fetchall()
        ]
        limit_row = conn.execute("SELECT value FROM settings WHERE key = 'monthly_limit'").fetchone()
    finally:
        conn.close()

    agents = run_all_agents()
    return {
        "currency": "INR (₹)",
        "monthly_budget_limit": float(limit_row["value"]) if limit_row else 5000.0,
        "active_subscriptions": [
            {
                "name": s["name"],
                "plan": s["plan"],
                "amount": s["amount"],
                "cycle": s["cycle"],
                "monthly_equivalent": s["monthly_cost"],
                "yearly_equivalent": s["yearly_cost"],
                "category": s["category"],
                "next_payment_date": s["next_payment_date"],
                "days_left": s["days_left"],
                "payment_state": s["payment_state"],
                "method": s["method"],
            }
            for s in active
        ],
        "cancelled_count": len(cancelled),
        "recent_payments": payments,
        "agents": {
            "monitoring": agents["monitoring"]["insights"],
            "spending": agents["spending"]["insights"],
            "recommendation": agents["recommendation"]["insights"],
        },
    }


def _format_num(val) -> str:
    n = float(val)
    if n.is_integer():
        return f"{int(n):,}"
    return f"{n:,.2f}"


def _format_sub_line(s: dict) -> str:
    if s["status"] != "Active":
        due_text = s["status"]
    elif s["days_left"] < 0:
        due_text = f"overdue by {abs(s['days_left'])} day(s) ({s['next_payment_date']})"
    elif s["days_left"] == 0:
        due_text = f"due today ({s['next_payment_date']})"
    else:
        due_text = f"due {s['next_payment_date']} ({s['days_left']} day(s) left)"
    amt = _format_num(s["amount"])
    return f"• {s['name']} ({s['plan']}): ₹{amt}/{s['cycle']} · {s['category']} · {s['method']} · {due_text}"


def _find_mentioned_subscriptions(q: str, subs: list) -> list:
    matches = []
    for s in subs:
        name_lower = s["name"].lower()
        first_word = name_lower.split()[0] if name_lower.split() else ""
        if name_lower in q or (
            len(first_word) >= 4 and re.search(r"\b" + re.escape(first_word) + r"\b", q, re.IGNORECASE)
        ):
            matches.append(s)
    return matches


def _grounded_fallback(question: str) -> str:
    raw_q = question.strip()
    q = raw_q.lower()
    subs = fetch_subscriptions()
    active = [s for s in subs if s["status"] == "Active"]
    inactive = [s for s in subs if s["status"] != "Active"]
    agents = run_all_agents()
    spending = agents["spending"]["details"]

    # 1. Greetings / Help
    if re.match(r"^(hi|hello|hey|good\s+(morning|afternoon|evening)|help|what can you do)[!?. ]*$", raw_q, re.IGNORECASE):
        monthly_est = f"{round(spending['estimated_monthly_recurring']):,}"
        return "\n".join(
            [
                f"Hi! I'm AutoGuard AI. You currently track {len(active)} active subscription(s) totaling ₹{monthly_est}/month estimated.",
                "Try asking simple questions like:",
                '• "List my subscriptions"',
                '• "How much is Netflix?" or "When is Spotify due?"',
                '• "What payments are due this week?"',
                '• "Which category costs the most?" or "What is my budget limit?"',
            ]
        )

    # 2. Specific subscription lookup by name
    mentioned = _find_mentioned_subscriptions(q, subs)
    if mentioned:
        blocks = []
        for s in mentioned:
            if s["status"] != "Active":
                cancel_suffix = f" on {s['cancelled_on']}" if s.get("cancelled_on") else ""
                status_desc = f"{s['status']}{cancel_suffix}"
            elif s["days_left"] < 0:
                status_desc = f"Overdue by {abs(s['days_left'])} day(s) (was due {s['next_payment_date']})"
            elif s["days_left"] == 0:
                status_desc = f"Due today ({s['next_payment_date']})"
            else:
                status_desc = f"Due on {s['next_payment_date']} ({s['days_left']} day(s) left)"
            amt = _format_num(s["amount"])
            mo_cost = f"{round(s['monthly_cost']):,}"
            lines = [
                f"{s['name']} ({s['plan']} · {s['category']}):",
                f"• Billed amount: ₹{amt} / {s['cycle']} (≈ ₹{mo_cost}/month)",
                f"• Status & next date: {status_desc}",
                f"• Payment method: {s['method']} · Reminder: {s['reminder_days']} day(s) before",
            ]
            if s.get("notes"):
                lines.append(f"• Notes: {s['notes']}")
            blocks.append("\n".join(lines))
        return "\n\n".join(blocks)

    # 3. Cancelled / Archived subscriptions
    if re.search(r"\b(cancel|cancelled|canceled|archive|archived|inactive)\b", q):
        if not inactive:
            return "You have no cancelled or archived subscriptions right now."
        lines = [_format_sub_line(s) for s in inactive]
        return f"You have {len(inactive)} cancelled/archived subscription(s):\n" + "\n".join(lines)

    if not active:
        return "You currently have no active subscriptions tracked in AutoGuard. Add a subscription or upload a billing statement to get started."

    # 4. Payment history / recorded transactions
    if re.search(r"\b(history|paid|transaction|transactions|receipt|receipts|logged)\b", q):
        conn = get_connection()
        try:
            recent = [
                dict(r)
                for r in conn.execute(
                    "SELECT service_name, amount, payment_date, method, status FROM payments ORDER BY payment_date DESC, id DESC LIMIT 10"
                ).fetchall()
            ]
        finally:
            conn.close()
        if not recent:
            return 'No actual payments have been recorded in Payment History yet. Click "Mark Paid" on any subscription or log a payment manually to start tracking payment history.'
        total_rec = f"{round(spending['actual_recorded_total']):,}"
        lines = [
            f"• {p['service_name']}: ₹{_format_num(p['amount'])} on {p['payment_date']} ({p['method']} · {p['status']})"
            for p in recent
        ]
        return (
            f"Recorded Payment History ({spending['recorded_payments_count']} payment(s), total ₹{total_rec}):\n"
            + "\n".join(lines)
        )

    # 5. Budget / Spending limit
    if re.search(r"\b(budget|limit|target|threshold)\b", q):
        limit_val = float(spending.get("monthly_limit") or 5000)
        est_mo = float(spending["estimated_monthly_recurring"])
        diff = limit_val - est_mo
        limit_str = f"{round(limit_val):,}"
        est_str = f"{round(est_mo):,}"
        if diff >= 0:
            diff_str = f"{round(diff):,}"
            return f"Your monthly spending target is ₹{limit_str}. Your current estimated monthly recurring spend is ₹{est_str}, which is ₹{diff_str} under your target."
        over_str = f"{round(abs(diff)):,}"
        return f"Your monthly spending target is ₹{limit_str}. Your current estimated monthly recurring spend is ₹{est_str}, which exceeds your target by ₹{over_str}."

    # 6. Category breakdown / highest category
    if re.search(r"\b(category|categories)\b", q):
        cats = spending.get("categories") or []
        if not cats:
            return "No category data is available."
        top = cats[0]
        top_amt = f"{round(top['monthly_amount']):,}"
        lines = [
            f"Top category: {top['category']} at ₹{top_amt}/month estimated.",
            "All categories (monthly recurring equivalent):",
        ]
        for c in cats:
            c_amt = f"{round(c['monthly_amount']):,}"
            lines.append(f"• {c['category']}: ₹{c_amt}/month")
        return "\n".join(lines)

    # 7. Payment method filter (UPI / Card / NetBanking)
    if re.search(r"\b(upi|card|netbanking)\b", q):
        method = "UPI" if "upi" in q else ("Card" if "card" in q else "NetBanking")
        matched = [s for s in active if s["method"].lower() == method.lower()]
        if not matched:
            return f"You have no active subscriptions set to {method}."
        return f"Active subscriptions using {method} ({len(matched)}):\n" + "\n".join(
            _format_sub_line(s) for s in matched
        )

    # 8. List / Count subscriptions
    if re.search(r"\b(list|all|show|what are|how many|count|which subscriptions|my subscriptions)\b", q) and not re.search(
        r"\b(due|overdue|week|reduce|save)\b", q
    ):
        est_str = f"{round(spending['estimated_monthly_recurring']):,}"
        return f"You have {len(active)} active subscription(s) (estimated ₹{est_str}/month):\n" + "\n".join(
            _format_sub_line(s) for s in active
        )

    # 9. Cheapest / Lowest cost
    if re.search(r"\b(cheap|cheapest|lowest|least|min|minimum)\b", q):
        lowest = sorted(active, key=lambda x: x["monthly_cost"])[0]
        mo_str = f"{round(lowest['monthly_cost']):,}"
        amt_str = _format_num(lowest["amount"])
        cyc = lowest["cycle"].lower()
        return f"Your lowest-cost active subscription is {lowest['name']} at ₹{mo_str}/month (billed ₹{amt_str} {cyc})."

    # 10. Highest / Most expensive
    if re.search(r"\b(most|highest|expensive|costliest|priciest|top|max|maximum)\b", q):
        sorted_subs = sorted(active, key=lambda x: x["monthly_cost"], reverse=True)
        h = sorted_subs[0]
        mo_str = f"{round(h['monthly_cost']):,}"
        amt_str = _format_num(h["amount"])
        cyc = h["cycle"].lower()
        top3 = [
            f"{idx + 1}. {sub['name']}: ₹{round(sub['monthly_cost']):,}/mo"
            for idx, sub in enumerate(sorted_subs[:3])
        ]
        return (
            f"Your highest-cost subscription on a monthly equivalent basis is {h['name']} at ₹{mo_str}/month (billed ₹{amt_str} {cyc}).\n"
            + "Top 3 by monthly cost:\n"
            + "\n".join(top3)
        )

    # 11. Overdue
    if re.search(r"\b(overdue|missed|late|past due)\b", q):
        overdue = [s for s in active if s["days_left"] < 0]
        if not overdue:
            return "You have no overdue subscriptions right now."
        lines = [
            f"• {s['name']}: ₹{_format_num(s['amount'])} (was due {s['next_payment_date']})" for s in overdue
        ]
        return f"You have {len(overdue)} overdue subscription(s):\n" + "\n".join(lines)

    # 12. Due today / tomorrow / this week / upcoming
    if re.search(r"\b(today|tomorrow|week|due|upcoming|soon|next|renew|renewal|schedule)\b", q):
        if "today" in q:
            due_today = [s for s in active if s["days_left"] == 0]
            if due_today:
                return f"Payments due today ({len(due_today)}):\n" + "\n".join(
                    _format_sub_line(s) for s in due_today
                )
            future = sorted([s for s in active if s["days_left"] > 0], key=lambda x: x["days_left"])
            if future:
                nxt = future[0]
                return f"No payments are due today. Your next upcoming payment is {nxt['name']} (₹{_format_num(nxt['amount'])}) on {nxt['next_payment_date']} ({nxt['days_left']} day(s) left)."
            return "No payments are due today."
        if "tomorrow" in q:
            due_tmrw = [s for s in active if s["days_left"] == 1]
            if due_tmrw:
                return f"Payments due tomorrow ({len(due_tmrw)}):\n" + "\n".join(
                    _format_sub_line(s) for s in due_tmrw
                )
            return "No payments are due tomorrow."
        if "week" in q or "soon" in q:
            due_week = [s for s in active if 0 <= s["days_left"] <= 7]
            if not due_week:
                future = sorted([s for s in active if s["days_left"] > 7], key=lambda x: x["days_left"])
                if future:
                    nxt = future[0]
                    return f"No payments are due in the next 7 days. The next scheduled renewal is {nxt['name']} (₹{_format_num(nxt['amount'])}) on {nxt['next_payment_date']}."
                return "No active subscriptions are due within the next 7 days."
            lines = []
            for s in due_week:
                when = "today" if s["days_left"] == 0 else "in " + str(s["days_left"]) + " day(s)"
                lines.append(f"• {s['name']}: ₹{_format_num(s['amount'])} on {s['next_payment_date']} ({when})")
            return f"Upcoming payments in the next 7 days ({len(due_week)}):\n" + "\n".join(lines)
        upcoming = sorted([s for s in active if s["days_left"] >= 0], key=lambda x: x["days_left"])
        if upcoming:
            return f"Next upcoming payments ({len(upcoming)}):\n" + "\n".join(
                _format_sub_line(s) for s in upcoming[:5]
            )
        return "No upcoming payments scheduled."

    # 13. Reduce / Save / Recommendations
    if re.search(r"\b(reduce|save|savings|review|recommend|recommendation|cut|overlap|advice|tip)\b", q):
        return "Here are data-backed suggestions from your Financial Recommendation Agent:\n" + "\n".join(
            f"• {i}" for i in agents["recommendation"]["insights"]
        )

    # 14. Yearly / Annual spend
    if re.search(r"\b(year|yearly|annual|annually)\b", q):
        yr_str = f"{round(spending['estimated_yearly_recurring']):,}"
        rec_str = f"{round(spending['actual_recorded_total']):,}"
        return (
            f"Your projected annual recurring subscription cost across {len(active)} active subscription(s) is ₹{yr_str}/year (estimated from active billing cycles). "
            f"Actual recorded payments in history: ₹{rec_str} across {spending['recorded_payments_count']} payment(s)."
        )

    # 15. Monthly / Spend / Summary
    if re.search(r"\b(month|monthly|spend|spending|cost|total|how much|summary|summarize|overview)\b", q):
        mo_str = f"{round(spending['estimated_monthly_recurring']):,}"
        yr_str = f"{round(spending['estimated_yearly_recurring']):,}"
        rec_str = f"{round(spending['actual_recorded_total']):,}"
        lines = [
            f"Summary across {len(active)} active subscription(s):",
            f"• Estimated monthly recurring cost: ₹{mo_str}/month",
            f"• Projected annual recurring cost: ₹{yr_str}/year",
            f"• Actual recorded payment history: ₹{rec_str} ({spending['recorded_payments_count']} transaction(s))",
        ]
        h = spending.get("highest_subscription")
        if h:
            h_mo = f"{round(h['monthly_cost']):,}"
            lines.append(f"• Top subscription: {h['name']} (₹{h_mo}/mo)")
        lines.append(f"• Monitoring status: {agents['monitoring']['headline']}")
        return "\n".join(lines)

    # Default helpful summary
    mo_str = f"{round(spending['estimated_monthly_recurring']):,}"
    yr_str = f"{round(spending['estimated_yearly_recurring']):,}"
    return "\n".join(
        [
            f"Based on your AutoGuard database ({len(active)} active subscriptions):",
            f"• Monthly recurring estimate: ₹{mo_str}",
            f"• Yearly recurring estimate: ₹{yr_str}",
            f"• Monitoring: {agents['monitoring']['headline']}",
            '• Tip: You can ask about any specific service (e.g. "How much is Netflix?"), "List my subscriptions", "What is due this week?", or "Which category costs the most?".',
        ]
    )


def answer_chat_question(message: str, history: list | None = None):
    api_key = os.getenv("GROQ_API_KEY", "").strip()
    model = os.getenv("GROQ_MODEL", "llama-3.3-70b-versatile").strip() or "llama-3.3-70b-versatile"

    if not api_key:
        return {"reply": _grounded_fallback(message), "provider": "Local Data Engine"}

    context = _build_live_context()
    system_prompt = (
        "You are AutoGuard AI, a concise personal subscription financial assistant.\n"
        "Answer ONLY using the provided JSON snapshot of the user's real AutoGuard database and AI agent insights.\n"
        "Never invent transactions, subscriptions, or payment history.\n"
        "Clearly distinguish estimated recurring costs from actual recorded payments.\n\n"
        f"LIVE_AUTOGUARD_DATA:\n{json.dumps(context)}"
    )

    messages = [{"role": "system", "content": system_prompt}]
    for item in (history or [])[-8:]:
        if isinstance(item, dict) and item.get("role") in ("user", "assistant"):
            messages.append({"role": item["role"], "content": str(item.get("content", ""))[:1200]})
    messages.append({"role": "user", "content": message[:1200]})

    try:
        client = Groq(api_key=api_key)
        completion = client.chat.completions.create(
            model=model,
            messages=messages,
            temperature=0.2,
            max_tokens=600,
        )
        reply = (completion.choices[0].message.content or "").strip()
        if reply:
            return {"reply": reply, "provider": f"Groq ({model})"}
    except Exception:
        pass

    return {"reply": _grounded_fallback(message), "provider": "Local Data Engine"}
