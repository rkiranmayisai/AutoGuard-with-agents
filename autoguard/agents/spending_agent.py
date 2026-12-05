from database import fetch_subscriptions, get_connection


def run_spending_agent():
    active = [s for s in fetch_subscriptions() if s["status"] == "Active"]
    conn = get_connection()
    try:
        payments = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM payments WHERE status != 'Cancelled' ORDER BY payment_date DESC"
            ).fetchall()
        ]
        limit_row = conn.execute(
            "SELECT value FROM settings WHERE key = 'monthly_limit'"
        ).fetchone()
    finally:
        conn.close()

    monthly_limit = float(limit_row["value"]) if limit_row else 5000.0
    monthly_recurring = sum(s["monthly_cost"] for s in active)
    yearly_recurring = sum(s["yearly_cost"] for s in active)

    highest = max(active, key=lambda s: s["monthly_cost"], default=None)

    cat_totals: dict[str, float] = {}
    for s in active:
        cat_totals[s["category"]] = cat_totals.get(s["category"], 0.0) + s["monthly_cost"]

    categories = sorted(
        [{"category": k, "monthly_amount": round(v, 2)} for k, v in cat_totals.items()],
        key=lambda x: x["monthly_amount"],
        reverse=True,
    )

    monthly_actual: dict[str, float] = {}
    total_actual = 0.0
    for p in payments:
        amt = float(p["amount"] or 0.0)
        total_actual += amt
        ym = str(p["payment_date"] or "")[:7]
        if ym:
            monthly_actual[ym] = monthly_actual.get(ym, 0.0) + amt
    sorted_months = sorted(monthly_actual.items())

    insights = [
        f"Estimated recurring monthly spend across {len(active)} active subscription(s) is ₹{round(monthly_recurring):,} (₹{round(yearly_recurring):,}/year projected)."
    ]
    if highest:
        insights.append(
            f"Highest-cost subscription is {highest['name']} at ₹{round(highest['monthly_cost']):,}/month equivalent (₹{round(highest['amount']):,} billed {highest['cycle'].lower()})."
        )
    if categories:
        insights.append(
            f"Top spending category is {categories[0]['category']} at ₹{round(categories[0]['monthly_amount']):,}/month estimated."
        )
    if monthly_limit > 0:
        pct = round((monthly_recurring / monthly_limit) * 100)
        if monthly_recurring > monthly_limit:
            insights.append(
                f"Estimated monthly recurring spend exceeds your ₹{round(monthly_limit):,} budget target by ₹{round(monthly_recurring - monthly_limit):,} ({pct}% of limit)."
            )
        else:
            insights.append(
                f"Estimated monthly recurring spend is {pct}% of your ₹{round(monthly_limit):,} monthly budget target."
            )

    if not payments:
        insights.append(
            "No actual payment transactions have been recorded yet. Mark payments as paid or import statements to track historical spending separately from estimates."
        )
    else:
        insights.append(
            f"Actual recorded spending: ₹{round(total_actual):,} across {len(payments)} recorded payment(s)."
        )
        if len(sorted_months) >= 2:
            prev_m, prev_v = sorted_months[-2]
            curr_m, curr_v = sorted_months[-1]
            diff = curr_v - prev_v
            sign = "+" if diff >= 0 else ""
            insights.append(
                f"Actual recorded spend changed by {sign}₹{round(diff):,} from {prev_m} (₹{round(prev_v):,}) to {curr_m} (₹{round(curr_v):,})."
            )

    return {
        "id": "spending",
        "name": "Spending Analysis Agent",
        "role": "Recurring Estimates & Actual Payment Ledger",
        "status": "Over Target" if monthly_recurring > monthly_limit else "Active Analysis",
        "headline": f"₹{round(monthly_recurring):,}/mo estimated recurring",
        "summary": insights[0],
        "insights": insights,
        "details": {
            "estimated_monthly_recurring": round(monthly_recurring, 2),
            "estimated_yearly_recurring": round(yearly_recurring, 2),
            "actual_recorded_total": round(total_actual, 2),
            "recorded_payments_count": len(payments),
            "monthly_limit": monthly_limit,
            "highest_subscription": highest,
            "categories": categories,
        },
    }
