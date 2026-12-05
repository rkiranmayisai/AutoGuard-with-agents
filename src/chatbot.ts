import { GoogleGenAI } from '@google/genai';
import { db, getSubscriptions, PaymentRow } from './db.js';
import { runAllAgents } from './agents.js';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

function buildLiveContext() {
  const subs = getSubscriptions();
  const active = subs.filter((s) => s.status === 'Active');
  const cancelled = subs.filter((s) => s.status !== 'Active');
  const payments = db
    .prepare('SELECT id, service_name, amount, payment_date, method, status FROM payments ORDER BY payment_date DESC LIMIT 25')
    .all() as unknown as PaymentRow[];
  const agents = runAllAgents();
  const limitRow = db.prepare('SELECT value FROM settings WHERE key = ?').get('monthly_limit') as
    | { value: string }
    | undefined;

  return {
    currency: 'INR (₹)',
    monthly_budget_limit: Number(limitRow?.value || 5000),
    active_subscriptions: active.map((s) => ({
      name: s.name,
      plan: s.plan,
      amount: s.amount,
      cycle: s.cycle,
      monthly_equivalent: s.monthly_cost,
      yearly_equivalent: s.yearly_cost,
      category: s.category,
      next_payment_date: s.next_payment_date,
      days_left: s.days_left,
      payment_state: s.payment_state,
      method: s.method,
    })),
    cancelled_count: cancelled.length,
    recent_payments: payments,
    agents: {
      monitoring: agents.monitoring.insights,
      spending: agents.spending.insights,
      recommendation: agents.recommendation.insights,
    },
  };
}

function formatSubLine(s: ReturnType<typeof getSubscriptions>[number]): string {
  const dueText =
    s.status !== 'Active'
      ? s.status
      : s.days_left < 0
        ? `overdue by ${Math.abs(s.days_left)} day(s) (${s.next_payment_date})`
        : s.days_left === 0
          ? `due today (${s.next_payment_date})`
          : `due ${s.next_payment_date} (${s.days_left} day(s) left)`;
  return `• ${s.name} (${s.plan}): ₹${s.amount.toLocaleString('en-IN')}/${s.cycle} · ${s.category} · ${s.method} · ${dueText}`;
}

function findMentionedSubscription(
  q: string,
  subs: ReturnType<typeof getSubscriptions>
): ReturnType<typeof getSubscriptions> {
  const matches: ReturnType<typeof getSubscriptions> = [];
  for (const s of subs) {
    const nameLower = s.name.toLowerCase();
    const firstWord = nameLower.split(/\s+/)[0];
    if (
      q.includes(nameLower) ||
      (firstWord.length >= 4 && new RegExp(`\\b${firstWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(q))
    ) {
      matches.push(s);
    }
  }
  return matches;
}

function groundedFallbackAnswer(question: string): string {
  const rawQ = question.trim();
  const q = rawQ.toLowerCase();
  const subs = getSubscriptions();
  const active = subs.filter((s) => s.status === 'Active');
  const inactive = subs.filter((s) => s.status !== 'Active');
  const agents = runAllAgents();
  const spending = agents.spending.details as {
    estimated_monthly_recurring: number;
    estimated_yearly_recurring: number;
    actual_recorded_total: number;
    recorded_payments_count: number;
    monthly_limit: number;
    highest_subscription: { name: string; monthly_cost: number; amount: number; cycle: string } | null;
    categories: { category: string; monthly_amount: number }[];
  };

  // 1. Greetings / Help
  if (/^(hi|hello|hey|good\s+(morning|afternoon|evening)|help|what can you do)[!?. ]*$/i.test(rawQ)) {
    return [
      `Hi! I'm AutoGuard AI. You currently track ${active.length} active subscription(s) totaling ₹${Math.round(spending.estimated_monthly_recurring).toLocaleString('en-IN')}/month estimated.`,
      'Try asking simple questions like:',
      '• "List my subscriptions"',
      '• "How much is Netflix?" or "When is Spotify due?"',
      '• "What payments are due this week?"',
      '• "Which category costs the most?" or "What is my budget limit?"',
    ].join('\n');
  }

  // 2. Specific subscription lookup by name (works for any existing or newly added service)
  const mentioned = findMentionedSubscription(q, subs);
  if (mentioned.length > 0) {
    return mentioned
      .map((s) => {
        const statusDesc =
          s.status !== 'Active'
            ? `${s.status}${s.cancelled_on ? ` on ${s.cancelled_on}` : ''}`
            : s.days_left < 0
              ? `Overdue by ${Math.abs(s.days_left)} day(s) (was due ${s.next_payment_date})`
              : s.days_left === 0
                ? `Due today (${s.next_payment_date})`
                : `Due on ${s.next_payment_date} (${s.days_left} day(s) left)`;
        return [
          `${s.name} (${s.plan} · ${s.category}):`,
          `• Billed amount: ₹${s.amount.toLocaleString('en-IN')} / ${s.cycle} (≈ ₹${Math.round(s.monthly_cost).toLocaleString('en-IN')}/month)`,
          `• Status & next date: ${statusDesc}`,
          `• Payment method: ${s.method} · Reminder: ${s.reminder_days} day(s) before`,
          s.notes ? `• Notes: ${s.notes}` : '',
        ]
          .filter(Boolean)
          .join('\n');
      })
      .join('\n\n');
  }

  // 3. Cancelled / Archived subscriptions
  if (/\b(cancel|cancelled|canceled|archive|archived|inactive)\b/.test(q)) {
    if (inactive.length === 0) {
      return 'You have no cancelled or archived subscriptions right now.';
    }
    return `You have ${inactive.length} cancelled/archived subscription(s):\n` + inactive.map(formatSubLine).join('\n');
  }

  if (active.length === 0) {
    return 'You currently have no active subscriptions tracked in AutoGuard. Add a subscription or upload a billing statement to get started.';
  }

  // 4. Payment history / recorded transactions
  if (/\b(history|paid|transaction|transactions|receipt|receipts|logged)\b/.test(q)) {
    const recent = db
      .prepare('SELECT service_name, amount, payment_date, method, status FROM payments ORDER BY payment_date DESC, id DESC LIMIT 10')
      .all() as unknown as PaymentRow[];
    if (recent.length === 0) {
      return 'No actual payments have been recorded in Payment History yet. Click "Mark Paid" on any subscription or log a payment manually to start tracking payment history.';
    }
    return (
      `Recorded Payment History (${spending.recorded_payments_count} payment(s), total ₹${Math.round(spending.actual_recorded_total).toLocaleString('en-IN')}):\n` +
      recent
        .map((p) => `• ${p.service_name}: ₹${Number(p.amount).toLocaleString('en-IN')} on ${p.payment_date} (${p.method} · ${p.status})`)
        .join('\n')
    );
  }

  // 5. Budget / Spending limit
  if (/\b(budget|limit|target|threshold)\b/.test(q)) {
    const limit = spending.monthly_limit || 5000;
    const diff = limit - spending.estimated_monthly_recurring;
    return diff >= 0
      ? `Your monthly spending target is ₹${Math.round(limit).toLocaleString('en-IN')}. Your current estimated monthly recurring spend is ₹${Math.round(spending.estimated_monthly_recurring).toLocaleString('en-IN')}, which is ₹${Math.round(diff).toLocaleString('en-IN')} under your target.`
      : `Your monthly spending target is ₹${Math.round(limit).toLocaleString('en-IN')}. Your current estimated monthly recurring spend is ₹${Math.round(spending.estimated_monthly_recurring).toLocaleString('en-IN')}, which exceeds your target by ₹${Math.round(Math.abs(diff)).toLocaleString('en-IN')}.`;
  }

  // 6. Category breakdown / highest category
  if (/\b(category|categories)\b/.test(q)) {
    if (spending.categories.length === 0) return 'No category data is available.';
    const top = spending.categories[0];
    return [
      `Top category: ${top.category} at ₹${Math.round(top.monthly_amount).toLocaleString('en-IN')}/month estimated.`,
      'All categories (monthly recurring equivalent):',
      ...spending.categories.map(
        (c) => `• ${c.category}: ₹${Math.round(c.monthly_amount).toLocaleString('en-IN')}/month`
      ),
    ].join('\n');
  }

  // 7. Payment method filter (UPI / Card)
  if (/\b(upi|card|netbanking)\b/.test(q)) {
    const method = q.includes('upi') ? 'UPI' : q.includes('card') ? 'Card' : 'NetBanking';
    const matched = active.filter((s) => s.method.toLowerCase() === method.toLowerCase());
    if (matched.length === 0) return `You have no active subscriptions set to ${method}.`;
    return `Active subscriptions using ${method} (${matched.length}):\n` + matched.map(formatSubLine).join('\n');
  }

  // 8. List / Count subscriptions
  if (/\b(list|all|show|what are|how many|count|which subscriptions|my subscriptions)\b/.test(q) && !/\b(due|overdue|week|reduce|save)\b/.test(q)) {
    return (
      `You have ${active.length} active subscription(s) (estimated ₹${Math.round(spending.estimated_monthly_recurring).toLocaleString('en-IN')}/month):\n` +
      active.map(formatSubLine).join('\n')
    );
  }

  // 9. Cheapest / Lowest cost
  if (/\b(cheap|cheapest|lowest|least|min|minimum)\b/.test(q)) {
    const lowest = [...active].sort((a, b) => a.monthly_cost - b.monthly_cost)[0];
    return `Your lowest-cost active subscription is ${lowest.name} at ₹${Math.round(lowest.monthly_cost).toLocaleString('en-IN')}/month (billed ₹${lowest.amount.toLocaleString('en-IN')} ${lowest.cycle.toLowerCase()}).`;
  }

  // 10. Highest / Most expensive
  if (/\b(most|highest|expensive|costliest|priciest|top|max|maximum)\b/.test(q)) {
    const sorted = [...active].sort((a, b) => b.monthly_cost - a.monthly_cost);
    const h = sorted[0];
    return (
      `Your highest-cost subscription on a monthly equivalent basis is ${h.name} at ₹${Math.round(h.monthly_cost).toLocaleString('en-IN')}/month (billed ₹${h.amount.toLocaleString('en-IN')} ${h.cycle.toLowerCase()}).\n` +
      `Top 3 by monthly cost:\n` +
      sorted.slice(0, 3).map((s, i) => `${i + 1}. ${s.name}: ₹${Math.round(s.monthly_cost).toLocaleString('en-IN')}/mo`).join('\n')
    );
  }

  // 11. Overdue
  if (/\b(overdue|missed|late|past due)\b/.test(q)) {
    const overdue = active.filter((s) => s.days_left < 0);
    if (overdue.length === 0) return 'You have no overdue subscriptions right now.';
    return (
      `You have ${overdue.length} overdue subscription(s):\n` +
      overdue.map((s) => `• ${s.name}: ₹${s.amount.toLocaleString('en-IN')} (was due ${s.next_payment_date})`).join('\n')
    );
  }

  // 12. Due today / tomorrow / this week / upcoming / next
  if (/\b(today|tomorrow|week|due|upcoming|soon|next|renew|renewal|schedule)\b/.test(q)) {
    if (q.includes('today')) {
      const dueToday = active.filter((s) => s.days_left === 0);
      if (dueToday.length > 0) {
        return `Payments due today (${dueToday.length}):\n` + dueToday.map(formatSubLine).join('\n');
      }
      const nextOne = active.filter((s) => s.days_left > 0).sort((a, b) => a.days_left - b.days_left)[0];
      return nextOne
        ? `No payments are due today. Your next upcoming payment is ${nextOne.name} (₹${nextOne.amount.toLocaleString('en-IN')}) on ${nextOne.next_payment_date} (${nextOne.days_left} day(s) left).`
        : 'No payments are due today.';
    }
    if (q.includes('tomorrow')) {
      const dueTomorrow = active.filter((s) => s.days_left === 1);
      return dueTomorrow.length > 0
        ? `Payments due tomorrow (${dueTomorrow.length}):\n` + dueTomorrow.map(formatSubLine).join('\n')
        : 'No payments are due tomorrow.';
    }
    if (q.includes('week') || q.includes('soon')) {
      const dueWeek = active.filter((s) => s.days_left >= 0 && s.days_left <= 7);
      if (dueWeek.length === 0) {
        const nextOne = active.filter((s) => s.days_left > 7).sort((a, b) => a.days_left - b.days_left)[0];
        return nextOne
          ? `No payments are due in the next 7 days. The next scheduled renewal is ${nextOne.name} (₹${nextOne.amount.toLocaleString('en-IN')}) on ${nextOne.next_payment_date}.`
          : 'No active subscriptions are due within the next 7 days.';
      }
      return (
        `Upcoming payments in the next 7 days (${dueWeek.length}):\n` +
        dueWeek
          .map(
            (s) =>
              `• ${s.name}: ₹${s.amount.toLocaleString('en-IN')} on ${s.next_payment_date} (${s.days_left === 0 ? 'today' : `in ${s.days_left} day(s)`})`
          )
          .join('\n')
      );
    }
    const upcoming = active.filter((s) => s.days_left >= 0).sort((a, b) => a.days_left - b.days_left);
    return upcoming.length > 0
      ? `Next upcoming payments (${upcoming.length}):\n` + upcoming.slice(0, 5).map(formatSubLine).join('\n')
      : 'No upcoming payments scheduled.';
  }

  // 13. Reduce / Save / Recommendations
  if (/\b(reduce|save|savings|review|recommend|recommendation|cut|overlap|advice|tip)\b/.test(q)) {
    return (
      `Here are data-backed suggestions from your Financial Recommendation Agent:\n` +
      agents.recommendation.insights.map((i) => `• ${i}`).join('\n')
    );
  }

  // 14. Yearly / Annual spend
  if (/\b(year|yearly|annual|annually)\b/.test(q)) {
    return `Your projected annual recurring subscription cost across ${active.length} active subscription(s) is ₹${Math.round(spending.estimated_yearly_recurring).toLocaleString('en-IN')}/year (estimated from active billing cycles). Actual recorded payments in history: ₹${Math.round(spending.actual_recorded_total).toLocaleString('en-IN')} across ${spending.recorded_payments_count} payment(s).`;
  }

  // 15. Monthly / Spend / Summary
  if (/\b(month|monthly|spend|spending|cost|total|how much|summary|summarize|overview)\b/.test(q)) {
    return [
      `Summary across ${active.length} active subscription(s):`,
      `• Estimated monthly recurring cost: ₹${Math.round(spending.estimated_monthly_recurring).toLocaleString('en-IN')}/month`,
      `• Projected annual recurring cost: ₹${Math.round(spending.estimated_yearly_recurring).toLocaleString('en-IN')}/year`,
      `• Actual recorded payment history: ₹${Math.round(spending.actual_recorded_total).toLocaleString('en-IN')} (${spending.recorded_payments_count} transaction(s))`,
      spending.highest_subscription
        ? `• Top subscription: ${spending.highest_subscription.name} (₹${Math.round(spending.highest_subscription.monthly_cost).toLocaleString('en-IN')}/mo)`
        : '',
      `• Monitoring status: ${agents.monitoring.headline}`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  // Default helpful summary
  return [
    `Based on your AutoGuard database (${active.length} active subscriptions):`,
    `• Monthly recurring estimate: ₹${Math.round(spending.estimated_monthly_recurring).toLocaleString('en-IN')}`,
    `• Yearly recurring estimate: ₹${Math.round(spending.estimated_yearly_recurring).toLocaleString('en-IN')}`,
    `• Monitoring: ${agents.monitoring.headline}`,
    `• Tip: You can ask about any specific service (e.g. "How much is Netflix?"), "List my subscriptions", "What is due this week?", or "Which category costs the most?".`,
  ].join('\n');
}

export async function answerChatQuestion(
  message: string,
  history: ChatMessage[] = []
): Promise<{ reply: string; provider: string }> {
  const context = buildLiveContext();
  const systemPrompt = [
    'You are AutoGuard AI, a concise, accurate personal subscription financial assistant.',
    'Answer ONLY using the provided JSON snapshot of the user’s real AutoGuard database and agent insights.',
    'Rules:',
    '1. Never invent subscriptions, amounts, dates, or payment history.',
    '2. Clearly distinguish estimated recurring costs from actual recorded payments.',
    '3. Format currency in Indian Rupees (₹) unless otherwise shown.',
    '4. Be clear, practical, and concise (use short bullet points when listing items).',
    '',
    'LIVE_AUTOGUARD_DATA:',
    JSON.stringify(context),
  ].join('\n');

  const safeHistory = history
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-8)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 1200) }));

  const groqKey = (process.env.GROQ_API_KEY || '').trim();
  if (groqKey) {
    try {
      const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${groqKey}`,
        },
        body: JSON.stringify({
          model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
          temperature: 0.2,
          max_tokens: 600,
          messages: [
            { role: 'system', content: systemPrompt },
            ...safeHistory,
            { role: 'user', content: message.slice(0, 1200) },
          ],
        }),
      });
      if (response.ok) {
        const data = (await response.json()) as { choices?: { message?: { content?: string } }[] };
        const text = data.choices?.[0]?.message?.content?.trim();
        if (text) return { reply: text, provider: 'Groq Llama' };
      }
    } catch {
      // Fall through to Gemini / local engine
    }
  }

  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (geminiKey && geminiKey !== 'MY_GEMINI_API_KEY') {
    try {
      const ai = new GoogleGenAI({ apiKey: geminiKey });
      const historyText = safeHistory.map((m) => `${m.role.toUpperCase()}: ${m.content}`).join('\n');
      const prompt = historyText ? `${historyText}\nUSER: ${message}` : message;
      const resp = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: prompt,
        config: {
          systemInstruction: systemPrompt,
          temperature: 0.2,
        },
      });
      const text = resp.text?.trim();
      if (text) return { reply: text, provider: 'AI Financial Assistant' };
    } catch {
      // Fall through to deterministic grounded fallback
    }
  }

  return {
    reply: groundedFallbackAnswer(message),
    provider: 'Local Data Engine',
  };
}
