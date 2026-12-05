from database import fetch_subscriptions, today_iso


def run_monitoring_agent():
    subs = fetch_subscriptions()
    active = [s for s in subs if s["status"] == "Active"]
    inactive = [s for s in subs if s["status"] in ("Cancelled", "Archived")]

    due_today = [s for s in active if s["days_left"] == 0]
    due_in_3 = [s for s in active if 0 < s["days_left"] <= 3]
    due_in_7 = [s for s in active if 3 < s["days_left"] <= 7]
    overdue = [s for s in active if s["days_left"] < 0]

    insights = []
    for s in overdue:
        insights.append(
            f"{s['name']} (₹{round(s['amount']):,}) is overdue by {abs(s['days_left'])} day(s) (was due {s['next_payment_date']})."
        )
    for s in due_today:
        insights.append(
            f"{s['name']} (₹{round(s['amount']):,}) is due today ({s['next_payment_date']})."
        )
    for s in due_in_3:
        insights.append(
            f"{s['name']} (₹{round(s['amount']):,}) is due in {s['days_left']} day(s) ({s['next_payment_date']})."
        )
    if due_in_7:
        names = ", ".join(f"{s['name']} ({s['days_left']}d)" for s in due_in_7)
        insights.append(f"{len(due_in_7)} subscription(s) renew in 4–7 days: {names}.")
    if inactive:
        insights.append(f"{len(inactive)} cancelled or archived subscription record(s) are stored for reference.")
    if not insights:
        insights.append(
            "No subscriptions are overdue or due within the next 7 days."
            if active
            else "No active subscriptions are currently tracked."
        )

    urgent = len(overdue) + len(due_today) + len(due_in_3)
    status = "Attention Needed" if overdue else ("Upcoming Renewals" if urgent else "All Clear")

    if overdue:
        headline = f"{len(overdue)} overdue payment(s) detected"
    elif len(due_today) + len(due_in_3) > 0:
        headline = f"{len(due_today) + len(due_in_3)} renewal(s) due within 3 days"
    elif due_in_7:
        headline = f"{len(due_in_7)} payment(s) due this week"
    else:
        headline = f"Monitoring {len(active)} active subscription(s)"

    return {
        "id": "monitoring",
        "name": "Subscription Monitoring Agent",
        "role": "Renewal Dates & Overdue Tracking",
        "status": status,
        "headline": headline,
        "summary": insights[0],
        "insights": insights,
        "details": {
            "active_count": len(active),
            "inactive_count": len(inactive),
            "overdue": overdue,
            "due_today": due_today,
            "due_3_days": due_in_3,
            "due_7_days": due_in_7,
            "as_of": today_iso(),
        },
    }
