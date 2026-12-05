import { db, getSubscriptions, PaymentRow, todayISO } from './db.js';

export interface AgentResult {
  id: string;
  name: string;
  role: string;
  status: string;
  headline: string;
  summary: string;
  insights: string[];
  details: Record<string, unknown>;
}

export function runMonitoringAgent(): AgentResult {
  const subs = getSubscriptions();
  const active = subs.filter((s) => s.status === 'Active');
  const inactive = subs.filter((s) => s.status === 'Cancelled' || s.status === 'Archived');

  const dueToday = active.filter((s) => s.days_left === 0);
  const dueIn3 = active.filter((s) => s.days_left > 0 && s.days_left <= 3);
  const dueIn7 = active.filter((s) => s.days_left > 3 && s.days_left <= 7);
  const overdue = active.filter((s) => s.days_left < 0);

  const insights: string[] = [];

  for (const s of overdue) {
    insights.push(
      `${s.name} (₹${Math.round(s.amount).toLocaleString('en-IN')}) is overdue by ${Math.abs(s.days_left)} day(s) (was due ${s.next_payment_date}).`
    );
  }
  for (const s of dueToday) {
    insights.push(
      `${s.name} (₹${Math.round(s.amount).toLocaleString('en-IN')}) is due today (${s.next_payment_date}).`
    );
  }
  for (const s of dueIn3) {
    insights.push(
      `${s.name} (₹${Math.round(s.amount).toLocaleString('en-IN')}) is due in ${s.days_left} day(s) (${s.next_payment_date}).`
    );
  }
  if (dueIn7.length > 0) {
    const names = dueIn7.map((s) => `${s.name} (${s.days_left}d)`).join(', ');
    insights.push(`${dueIn7.length} subscription(s) renew in 4–7 days: ${names}.`);
  }
  if (inactive.length > 0) {
    insights.push(`${inactive.length} cancelled or archived subscription record(s) are stored for reference.`);
  }
  if (insights.length === 0) {
    insights.push(
      active.length > 0
        ? 'No subscriptions are overdue or due within the next 7 days.'
        : 'No active subscriptions are currently tracked.'
    );
  }

  const urgentCount = overdue.length + dueToday.length + dueIn3.length;
  const status = overdue.length > 0 ? 'Attention Needed' : urgentCount > 0 ? 'Upcoming Renewals' : 'All Clear';

  const headline =
    overdue.length > 0
      ? `${overdue.length} overdue payment${overdue.length > 1 ? 's' : ''} detected`
      : dueToday.length + dueIn3.length > 0
        ? `${dueToday.length + dueIn3.length} renewal${dueToday.length + dueIn3.length > 1 ? 's' : ''} due within 3 days`
        : dueIn7.length > 0
          ? `${dueIn7.length} payment${dueIn7.length > 1 ? 's' : ''} due this week`
          : `Monitoring ${active.length} active subscription${active.length === 1 ? '' : 's'}`;

  return {
    id: 'monitoring',
    name: 'Subscription Monitoring Agent',
    role: 'Renewal Dates & Overdue Tracking',
    status,
    headline,
    summary: insights[0],
    insights,
    details: {
      active_count: active.length,
      inactive_count: inactive.length,
      overdue: overdue.map((s) => ({ id: s.id, name: s.name, amount: s.amount, next_payment_date: s.next_payment_date, days_left: s.days_left })),
      due_today: dueToday.map((s) => ({ id: s.id, name: s.name, amount: s.amount, next_payment_date: s.next_payment_date })),
      due_3_days: dueIn3.map((s) => ({ id: s.id, name: s.name, amount: s.amount, next_payment_date: s.next_payment_date, days_left: s.days_left })),
      due_7_days: dueIn7.map((s) => ({ id: s.id, name: s.name, amount: s.amount, next_payment_date: s.next_payment_date, days_left: s.days_left })),
      as_of: todayISO(),
    },
  };
}

export function runSpendingAgent(): AgentResult {
  const subs = getSubscriptions();
  const active = subs.filter((s) => s.status === 'Active');
  const payments = db
    .prepare("SELECT * FROM payments WHERE status != 'Cancelled' ORDER BY payment_date DESC")
    .all() as unknown as PaymentRow[];

  const monthlyRecurring = active.reduce((acc, s) => acc + s.monthly_cost, 0);
  const yearlyRecurring = active.reduce((acc, s) => acc + s.yearly_cost, 0);

  const highest = [...active].sort((a, b) => b.monthly_cost - a.monthly_cost)[0] || null;

  const categoryMap = new Map<string, number>();
  for (const s of active) {
    categoryMap.set(s.category, (categoryMap.get(s.category) || 0) + s.monthly_cost);
  }
  const categories = [...categoryMap.entries()]
    .map(([category, monthly_amount]) => ({
      category,
      monthly_amount: Number(monthly_amount.toFixed(2)),
    }))
    .sort((a, b) => b.monthly_amount - a.monthly_amount);

  // Actual recorded payment totals by YYYY-MM
  const monthlyActualMap = new Map<string, number>();
  let totalActualRecorded = 0;
  for (const p of payments) {
    totalActualRecorded += Number(p.amount) || 0;
    const ym = String(p.payment_date || '').slice(0, 7);
    if (ym) {
      monthlyActualMap.set(ym, (monthlyActualMap.get(ym) || 0) + (Number(p.amount) || 0));
    }
  }
  const sortedMonths = [...monthlyActualMap.entries()].sort((a, b) => a[0].localeCompare(b[0]));

  const limitRow = db.prepare('SELECT value FROM settings WHERE key = ?').get('monthly_limit') as
    | { value: string }
    | undefined;
  const monthlyLimit = Number(limitRow?.value || 5000);

  const insights: string[] = [];
  insights.push(
    `Estimated recurring monthly spend across ${active.length} active subscription(s) is ₹${Math.round(monthlyRecurring).toLocaleString('en-IN')} (₹${Math.round(yearlyRecurring).toLocaleString('en-IN')}/year projected).`
  );
  if (highest) {
    insights.push(
      `Highest-cost subscription is ${highest.name} at ₹${Math.round(highest.monthly_cost).toLocaleString('en-IN')}/month equivalent (₹${Math.round(highest.amount).toLocaleString('en-IN')} billed ${highest.cycle.toLowerCase()}).`
    );
  }
  if (categories.length > 0) {
    insights.push(
      `Top spending category is ${categories[0].category} at ₹${Math.round(categories[0].monthly_amount).toLocaleString('en-IN')}/month estimated.`
    );
  }
  if (monthlyLimit > 0) {
    const pct = Math.round((monthlyRecurring / monthlyLimit) * 100);
    insights.push(
      monthlyRecurring > monthlyLimit
        ? `Estimated monthly recurring spend exceeds your ₹${monthlyLimit.toLocaleString('en-IN')} budget target by ₹${Math.round(monthlyRecurring - monthlyLimit).toLocaleString('en-IN')} (${pct}% of limit).`
        : `Estimated monthly recurring spend is ${pct}% of your ₹${monthlyLimit.toLocaleString('en-IN')} monthly budget target.`
    );
  }
  if (payments.length === 0) {
    insights.push(
      'No actual payment transactions have been recorded yet. Mark payments as paid or import statements to track historical spending separately from estimates.'
    );
  } else {
    insights.push(
      `Actual recorded spending: ₹${Math.round(totalActualRecorded).toLocaleString('en-IN')} across ${payments.length} recorded payment(s).`
    );
    if (sortedMonths.length >= 2) {
      const [prevMonth, prevVal] = sortedMonths[sortedMonths.length - 2];
      const [currMonth, currVal] = sortedMonths[sortedMonths.length - 1];
      const diff = currVal - prevVal;
      insights.push(
        `Actual recorded spend changed by ${diff >= 0 ? '+' : ''}₹${Math.round(diff).toLocaleString('en-IN')} from ${prevMonth} (₹${Math.round(prevVal).toLocaleString('en-IN')}) to ${currMonth} (₹${Math.round(currVal).toLocaleString('en-IN')}).`
      );
    }
  }

  return {
    id: 'spending',
    name: 'Spending Analysis Agent',
    role: 'Recurring Estimates & Actual Payment Ledger',
    status: monthlyRecurring > monthlyLimit ? 'Over Target' : 'Active Analysis',
    headline: `₹${Math.round(monthlyRecurring).toLocaleString('en-IN')}/mo estimated recurring`,
    summary: insights[0],
    insights,
    details: {
      estimated_monthly_recurring: Number(monthlyRecurring.toFixed(2)),
      estimated_yearly_recurring: Number(yearlyRecurring.toFixed(2)),
      actual_recorded_total: Number(totalActualRecorded.toFixed(2)),
      recorded_payments_count: payments.length,
      monthly_limit: monthlyLimit,
      highest_subscription: highest ? { name: highest.name, monthly_cost: highest.monthly_cost, amount: highest.amount, cycle: highest.cycle } : null,
      categories,
    },
  };
}

export function runRecommendationAgent(): AgentResult {
  const subs = getSubscriptions();
  const active = subs.filter((s) => s.status === 'Active');
  const totalMonthly = active.reduce((acc, s) => acc + s.monthly_cost, 0);

  const insights: string[] = [];
  const highCostThreshold = Math.max(400, totalMonthly * 0.2);
  const highCost = active
    .filter((s) => s.monthly_cost >= highCostThreshold)
    .sort((a, b) => b.monthly_cost - a.monthly_cost);

  if (highCost.length > 0) {
    const topNames = highCost.slice(0, 3).map((s) => `${s.name} (₹${Math.round(s.monthly_cost).toLocaleString('en-IN')}/mo)`).join(', ');
    const share = totalMonthly > 0 ? Math.round((highCost.reduce((n, s) => n + s.monthly_cost, 0) / totalMonthly) * 100) : 0;
    insights.push(
      `High-cost review candidates: ${topNames} represent ${share}% of your estimated monthly recurring budget.`
    );
  }

  // Group by category to find overlapping services
  const byCategory = new Map<string, typeof active>();
  for (const s of active) {
    const arr = byCategory.get(s.category) || [];
    arr.push(s);
    byCategory.set(s.category, arr);
  }

  const overlaps: { category: string; services: string[]; combined_monthly: number }[] = [];
  for (const [category, items] of byCategory.entries()) {
    if (items.length >= 2) {
      const combined = items.reduce((n, s) => n + s.monthly_cost, 0);
      overlaps.push({
        category,
        services: items.map((i) => i.name),
        combined_monthly: Number(combined.toFixed(2)),
      });
      insights.push(
        `Overlapping category (${category}): You track ${items.map((i) => i.name).join(' and ')} (combined ₹${Math.round(combined).toLocaleString('en-IN')}/month). Consider checking whether you actively need all services in this category.`
      );
    }
  }

  // Monthly plans that might offer annual discounts
  const monthlyPlans = active.filter((s) => s.cycle === 'Monthly' && s.monthly_cost >= 149);
  if (monthlyPlans.length > 0) {
    insights.push(
      `${monthlyPlans.length} active service(s) are billed monthly (${monthlyPlans.slice(0, 3).map((s) => s.name).join(', ')}${monthlyPlans.length > 3 ? ', ...' : ''}). Check if the providers offer lower effective annual rates for plans you keep year-round.`
    );
  }

  // Usage note checks (never claim usage unless notes mention it)
  const notedLowUse = active.filter((s) => /unused|rarely|pause|trial|review/i.test(s.notes));
  if (notedLowUse.length > 0) {
    insights.push(
      `Notes flagged for review on: ${notedLowUse.map((s) => s.name).join(', ')}.`
    );
  } else if (active.length > 0) {
    insights.push(
      'Tip: Add usage notes to subscriptions so recommendations can factor in how frequently you actually use each plan.'
    );
  }

  if (active.length === 0) {
    insights.push('Add active subscriptions to receive cost-optimization and overlap checks.');
  }

  return {
    id: 'recommendation',
    name: 'Financial Recommendation Agent',
    role: 'Cost Optimization & Overlap Detection',
    status: overlaps.length > 0 || highCost.length > 0 ? 'Opportunities Found' : 'Balanced',
    headline:
      overlaps.length > 0
        ? `${overlaps.length} overlapping categor${overlaps.length > 1 ? 'ies' : 'y'} to review`
        : highCost.length > 0
          ? `${highCost.length} high-cost subscription${highCost.length > 1 ? 's' : ''} to evaluate`
          : 'No immediate overlap detected',
    summary: insights[0],
    insights,
    details: {
      high_cost_items: highCost.map((s) => ({ id: s.id, name: s.name, monthly_cost: s.monthly_cost, category: s.category })),
      overlapping_categories: overlaps,
      monthly_to_annual_candidates: monthlyPlans.map((s) => ({ id: s.id, name: s.name, monthly_cost: s.monthly_cost })),
    },
  };
}

export function runAllAgents(): {
  monitoring: AgentResult;
  spending: AgentResult;
  recommendation: AgentResult;
} {
  return {
    monitoring: runMonitoringAgent(),
    spending: runSpendingAgent(),
    recommendation: runRecommendationAgent(),
  };
}
