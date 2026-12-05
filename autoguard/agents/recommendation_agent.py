import re
from database import fetch_subscriptions


def run_recommendation_agent():
    active = [s for s in fetch_subscriptions() if s["status"] == "Active"]
    total_monthly = sum(s["monthly_cost"] for s in active)
    threshold = max(400.0, total_monthly * 0.2)

    high_cost = sorted(
        [s for s in active if s["monthly_cost"] >= threshold],
        key=lambda s: s["monthly_cost"],
        reverse=True,
    )

    insights = []
    if high_cost:
        top_names = ", ".join(f"{s['name']} (₹{round(s['monthly_cost']):,}/mo)" for s in high_cost[:3])
        share = round((sum(s["monthly_cost"] for s in high_cost) / total_monthly) * 100) if total_monthly > 0 else 0
        insights.append(
            f"High-cost review candidates: {top_names} represent {share}% of your estimated monthly recurring budget."
        )

    by_cat: dict[str, list] = {}
    for s in active:
        by_cat.setdefault(s["category"], []).append(s)

    overlaps = []
    for cat, items in by_cat.items():
        if len(items) >= 2:
            combined = sum(i["monthly_cost"] for i in items)
            overlaps.append(
                {"category": cat, "services": [i["name"] for i in items], "combined_monthly": round(combined, 2)}
            )
            names = " and ".join(i["name"] for i in items)
            insights.append(
                f"Overlapping category ({cat}): You track {names} (combined ₹{round(combined):,}/month). Consider checking whether you actively need all services in this category."
            )

    monthly_plans = [s for s in active if s["cycle"] == "Monthly" and s["monthly_cost"] >= 149]
    if monthly_plans:
        preview = ", ".join(s["name"] for s in monthly_plans[:3])
        suffix = ", ..." if len(monthly_plans) > 3 else ""
        insights.append(
            f"{len(monthly_plans)} active service(s) are billed monthly ({preview}{suffix}). Check if providers offer lower effective annual rates for plans you keep year-round."
        )

    noted_review = [s for s in active if re.search(r"unused|rarely|pause|trial|review", s.get("notes", ""), re.I)]
    if noted_review:
        insights.append(f"Notes flagged for review on: {', '.join(s['name'] for s in noted_review)}.")
    elif active:
        insights.append(
            "Tip: Add usage notes to subscriptions so recommendations can factor in how frequently you use each plan."
        )

    if not active:
        insights.append("Add active subscriptions to receive cost-optimization and overlap checks.")

    return {
        "id": "recommendation",
        "name": "Financial Recommendation Agent",
        "role": "Cost Optimization & Overlap Detection",
        "status": "Opportunities Found" if (overlaps or high_cost) else "Balanced",
        "headline": (
            f"{len(overlaps)} overlapping category(s) to review"
            if overlaps
            else (f"{len(high_cost)} high-cost subscription(s) to evaluate" if high_cost else "No immediate overlap detected")
        ),
        "summary": insights[0],
        "insights": insights,
        "details": {
            "high_cost_items": high_cost,
            "overlapping_categories": overlaps,
            "monthly_to_annual_candidates": monthly_plans,
        },
    }
