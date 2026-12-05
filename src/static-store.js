const STORE_KEY = 'autoguard_static_store_v1';

function isoToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function shiftDays(offset) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function daysBetween(targetISO, fromISO = isoToday()) {
  const a = new Date(`${targetISO}T12:00:00Z`).getTime();
  const b = new Date(`${fromISO}T12:00:00Z`).getTime();
  return Math.round((a - b) / 86400000);
}

function advanceDate(dateISO, cycle, customDays) {
  const d = new Date(`${dateISO}T12:00:00Z`);
  if (cycle === 'Weekly') d.setUTCDate(d.getUTCDate() + 7);
  else if (cycle === 'Quarterly') d.setUTCMonth(d.getUTCMonth() + 3);
  else if (cycle === 'Yearly') d.setUTCFullYear(d.getUTCFullYear() + 1);
  else if (cycle === 'Custom') d.setUTCDate(d.getUTCDate() + Math.max(1, Number(customDays) || 30));
  else d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 10);
}

function monthlyEq(amount, cycle, customDays) {
  const a = Number(amount || 0);
  if (cycle === 'Yearly') return a / 12;
  if (cycle === 'Quarterly') return a / 3;
  if (cycle === 'Weekly') return (a * 52) / 12;
  if (cycle === 'Custom') return (a * 30.4375) / Math.max(1, Number(customDays) || 30);
  return a;
}

function yearlyEq(amount, cycle, customDays) {
  const a = Number(amount || 0);
  if (cycle === 'Yearly') return a;
  if (cycle === 'Quarterly') return a * 4;
  if (cycle === 'Weekly') return a * 52;
  if (cycle === 'Custom') return (a * 365) / Math.max(1, Number(customDays) || 30);
  return a * 12;
}

function initialStore() {
  return {
    nextId: 8,
    nextPayId: 1,
    nextFileId: 1,
    subscriptions: [
      { id: 1, name: 'Netflix', logo: 'N', plan: 'Standard HD', amount: 649, cycle: 'Monthly', custom_days: null, category: 'Entertainment', start_date: shiftDays(-120), next_payment_date: shiftDays(5), method: 'Card', reminder_days: 3, status: 'Active', notes: '', cancelled_on: null, reminder_read_for_date: null },
      { id: 2, name: 'Spotify', logo: 'S', plan: 'Individual', amount: 119, cycle: 'Monthly', custom_days: null, category: 'Music', start_date: shiftDays(-90), next_payment_date: shiftDays(2), method: 'UPI', reminder_days: 3, status: 'Active', notes: '', cancelled_on: null, reminder_read_for_date: null },
      { id: 3, name: 'YouTube Premium', logo: 'YT', plan: 'Individual', amount: 149, cycle: 'Monthly', custom_days: null, category: 'Entertainment', start_date: shiftDays(-75), next_payment_date: shiftDays(9), method: 'UPI', reminder_days: 3, status: 'Active', notes: '', cancelled_on: null, reminder_read_for_date: null },
      { id: 4, name: 'Amazon Prime', logo: 'AP', plan: 'Annual Prime', amount: 1499, cycle: 'Yearly', custom_days: null, category: 'Shopping & Video', start_date: shiftDays(-180), next_payment_date: shiftDays(28), method: 'Card', reminder_days: 7, status: 'Active', notes: '', cancelled_on: null, reminder_read_for_date: null },
      { id: 5, name: 'Google One', logo: 'G1', plan: '100 GB Cloud', amount: 130, cycle: 'Monthly', custom_days: null, category: 'Cloud Storage', start_date: shiftDays(-60), next_payment_date: shiftDays(11), method: 'UPI', reminder_days: 3, status: 'Active', notes: '', cancelled_on: null, reminder_read_for_date: null },
      { id: 6, name: 'Canva', logo: 'C', plan: 'Pro', amount: 499, cycle: 'Monthly', custom_days: null, category: 'Design', start_date: shiftDays(-45), next_payment_date: shiftDays(1), method: 'Card', reminder_days: 3, status: 'Active', notes: '', cancelled_on: null, reminder_read_for_date: null },
      { id: 7, name: 'ChatGPT', logo: 'AI', plan: 'Plus', amount: 1999, cycle: 'Monthly', custom_days: null, category: 'AI & Productivity', start_date: shiftDays(-30), next_payment_date: shiftDays(-1), method: 'Card', reminder_days: 3, status: 'Active', notes: '', cancelled_on: null, reminder_read_for_date: null },
    ],
    payments: [],
    files: [],
    settings: { monthly_limit: '5000' },
  };
}

function readStore() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    // ignore
  }
  const fresh = initialStore();
  writeStore(fresh);
  return fresh;
}

function writeStore(store) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
  } catch {
    // ignore
  }
}

function decorateSub(s) {
  const days_left = daysBetween(s.next_payment_date);
  let payment_state = 'Active';
  if (s.status !== 'Active') payment_state = s.status;
  else if (days_left < 0) payment_state = 'Overdue';
  else if (days_left === 0) payment_state = 'Due Today';
  else if (days_left <= s.reminder_days) payment_state = 'Due Soon';
  return {
    ...s,
    days_left,
    payment_state,
    monthly_cost: Number(monthlyEq(s.amount, s.cycle, s.custom_days).toFixed(2)),
    yearly_cost: Number(yearlyEq(s.amount, s.cycle, s.custom_days).toFixed(2)),
  };
}

function rs(n) {
  return `₹${Math.round(Number(n || 0)).toLocaleString('en-IN')}`;
}

export async function staticApiFallback(url, options = {}) {
  const store = readStore();
  const method = String(options.method || 'GET').toUpperCase();
  const path = url.split('?')[0];
  const body = typeof options.body === 'string' ? JSON.parse(options.body || '{}') : {};

  if (path === '/api/subscriptions' && method === 'GET') {
    return { subscriptions: store.subscriptions.map(decorateSub) };
  }

  if (path === '/api/subscriptions' && method === 'POST') {
    const sub = {
      id: store.nextId++,
      name: String(body.name || 'Subscription').trim(),
      logo: String(body.logo || body.name?.[0] || 'S').slice(0, 3).toUpperCase(),
      plan: String(body.plan || 'Standard').trim(),
      amount: Number(body.amount || 0),
      cycle: body.cycle || 'Monthly',
      custom_days: body.custom_days ? Number(body.custom_days) : null,
      category: body.category || 'Software',
      start_date: body.start_date || isoToday(),
      next_payment_date: body.next_payment_date || isoToday(),
      method: body.method || 'UPI',
      reminder_days: Number(body.reminder_days || 3),
      status: body.status || 'Active',
      notes: String(body.notes || ''),
      cancelled_on: null,
      reminder_read_for_date: null,
    };
    store.subscriptions.push(sub);
    writeStore(store);
    return { subscription: decorateSub(sub) };
  }

  const subMatch = path.match(/^\/api\/subscriptions\/(\d+)$/);
  if (subMatch) {
    const id = Number(subMatch[1]);
    const idx = store.subscriptions.findIndex((s) => s.id === id);
    if (idx < 0) throw new Error('Subscription not found.');
    if (method === 'PUT') {
      store.subscriptions[idx] = { ...store.subscriptions[idx], ...body };
      writeStore(store);
      return { subscription: decorateSub(store.subscriptions[idx]) };
    }
    if (method === 'DELETE') {
      store.subscriptions.splice(idx, 1);
      writeStore(store);
      return { deleted: true };
    }
  }

  const paidMatch = path.match(/^\/api\/subscriptions\/(\d+)\/mark-paid$/);
  if (paidMatch && method === 'POST') {
    const id = Number(paidMatch[1]);
    const sub = store.subscriptions.find((s) => s.id === id);
    if (!sub) throw new Error('Subscription not found.');
    store.payments.unshift({
      id: store.nextPayId++,
      subscription_id: sub.id,
      service_name: sub.name,
      amount: sub.amount,
      payment_date: isoToday(),
      method: sub.method,
      status: 'Paid',
      notes: 'Marked paid',
    });
    sub.next_payment_date = advanceDate(sub.next_payment_date, sub.cycle, sub.custom_days);
    writeStore(store);
    return { next_payment_date: sub.next_payment_date };
  }

  const readMatch = path.match(/^\/api\/reminders\/(\d+)\/read$/);
  if (readMatch && method === 'POST') {
    const id = Number(readMatch[1]);
    const sub = store.subscriptions.find((s) => s.id === id);
    if (sub) {
      sub.reminder_read_for_date = sub.next_payment_date;
      writeStore(store);
    }
    return { ok: true };
  }

  if (path === '/api/payments' && method === 'GET') {
    return { payments: store.payments };
  }

  if (path === '/api/payments' && method === 'POST') {
    const p = {
      id: store.nextPayId++,
      subscription_id: null,
      service_name: body.service_name || 'Payment',
      amount: Number(body.amount || 0),
      payment_date: body.payment_date || isoToday(),
      method: body.method || 'UPI',
      status: 'Paid',
      notes: body.notes || '',
    };
    store.payments.unshift(p);
    writeStore(store);
    return { payment: p };
  }

  if (path === '/api/files' && method === 'GET') {
    return { files: store.files };
  }

  if (path === '/api/settings' && method === 'GET') {
    return { settings: store.settings };
  }
  if (path === '/api/settings' && method === 'PUT') {
    store.settings = { ...store.settings, ...body };
    writeStore(store);
    return { settings: store.settings };
  }

  const subs = store.subscriptions.map(decorateSub);
  const active = subs.filter((s) => s.status === 'Active');

  if (path === '/api/upcoming') {
    const overdue = active.filter((s) => s.days_left < 0);
    const due_today = active.filter((s) => s.days_left === 0);
    const due_3_days = active.filter((s) => s.days_left > 0 && s.days_left <= 3);
    const due_7_days = active.filter((s) => s.days_left > 3 && s.days_left <= 7);
    const unread_reminders = active.filter((s) => s.days_left <= s.reminder_days && s.reminder_read_for_date !== s.next_payment_date);
    return { overdue, due_today, due_3_days, due_7_days, unread_reminders, all_upcoming: active };
  }

  if (path === '/api/analytics/summary') {
    const monthly = active.reduce((a, s) => a + s.monthly_cost, 0);
    const annual = active.reduce((a, s) => a + s.yearly_cost, 0);
    return {
      total_active: active.length,
      monthly_recurring_estimate: Math.round(monthly),
      annual_recurring_estimate: Math.round(annual),
      due_soon_count: active.filter((s) => s.days_left >= 0 && s.days_left <= 7).length,
      overdue_count: active.filter((s) => s.days_left < 0).length,
      recorded_payments_count: store.payments.length,
    };
  }

  if (path === '/api/analytics/monthly') {
    const map = new Map();
    for (const p of store.payments) {
      const m = String(p.payment_date || '').slice(0, 7);
      if (m) map.set(m, (map.get(m) || 0) + Number(p.amount || 0));
    }
    return { monthly: [...map.entries()].map(([month, total]) => ({ month, total })) };
  }

  if (path === '/api/analytics/yearly') {
    const map = new Map();
    for (const p of store.payments) {
      const y = String(p.payment_date || '').slice(0, 4);
      if (y) map.set(y, (map.get(y) || 0) + Number(p.amount || 0));
    }
    return { yearly: [...map.entries()].map(([year, total]) => ({ year, total })) };
  }

  if (path === '/api/analytics/subscriptions') {
    return { subscriptions: active.map((s) => ({ name: s.name, monthly_amount: s.monthly_cost, yearly_amount: s.yearly_cost })) };
  }

  if (path === '/api/analytics/categories') {
    const map = new Map();
    for (const s of active) map.set(s.category, (map.get(s.category) || 0) + s.monthly_cost);
    return { categories: [...map.entries()].map(([category, monthly_amount]) => ({ category, monthly_amount: Number(monthly_amount.toFixed(2)) })) };
  }

  if (path === '/api/agents') {
    const monthly = active.reduce((a, s) => a + s.monthly_cost, 0);
    const overdue = active.filter((s) => s.days_left < 0);
    const soon = active.filter((s) => s.days_left >= 0 && s.days_left <= 7);
    const highest = [...active].sort((a, b) => b.monthly_cost - a.monthly_cost)[0];
    return {
      agents: {
        monitoring: {
          name: 'Subscription Monitoring Agent',
          role: 'Renewal Dates & Overdue Tracking',
          status: overdue.length ? 'Attention Needed' : soon.length ? 'Upcoming Renewals' : 'All Clear',
          headline: overdue.length ? `${overdue.length} overdue payment(s)` : `${soon.length} upcoming within 7 days`,
          summary: overdue[0] ? `${overdue[0].name} (${rs(overdue[0].amount)}) is overdue.` : `Tracking ${active.length} active subscriptions.`,
          insights: active.slice(0, 4).map((s) => `${s.name}: ${rs(s.amount)} due ${s.next_payment_date}`),
        },
        spending: {
          name: 'Spending Analysis Agent',
          role: 'Monthly & Category Breakdown',
          status: 'Active Analysis',
          headline: `${rs(monthly)} / month estimated`,
          summary: highest ? `Highest recurring plan is ${highest.name} (${rs(highest.monthly_cost)}/mo).` : 'No active plans.',
          insights: [
            `Estimated monthly spend: ${rs(monthly)} across ${active.length} active subscriptions.`,
            `Monthly target limit: ${rs(store.settings.monthly_limit || 5000)}.`,
          ],
        },
        recommendation: {
          name: 'Financial Recommendation Agent',
          role: 'Optimization & Savings Opportunities',
          status: 'Suggestions Ready',
          headline: `${active.filter((s) => s.cycle === 'Monthly').length} monthly plans reviewable`,
          summary: 'Consider switching high-frequency monthly services to annual billing where discounts exist.',
          insights: [
            highest ? `Review ${highest.name} (${rs(highest.amount)}/${highest.cycle}) if usage has dropped.` : 'Add subscriptions to inspect savings.',
          ],
        },
      },
    };
  }

  if (path === '/api/chat' && method === 'POST') {
    const q = String(body.message || '').toLowerCase();
    const monthly = active.reduce((a, s) => a + s.monthly_cost, 0);
    const highest = [...active].sort((a, b) => b.monthly_cost - a.monthly_cost)[0];
    const hit = subs.find((s) => q.includes(s.name.toLowerCase()));
    let reply = `You have ${active.length} active subscriptions totaling ${rs(monthly)}/month (${rs(monthly * 12)}/year estimated).`;
    if (hit) {
      reply = `${hit.name} (${hit.plan}, ${hit.status}) costs ${rs(hit.amount)} / ${hit.cycle} via ${hit.method}. Next payment date: ${hit.next_payment_date}.`;
    } else if (q.includes('highest') || q.includes('expensive') || q.includes('most')) {
      reply = highest ? `Your highest subscription is ${highest.name} at ${rs(highest.monthly_cost)}/month.` : 'No active subscriptions found.';
    } else if (q.includes('overdue') || q.includes('upcoming') || q.includes('due') || q.includes('week')) {
      const due = active.filter((s) => s.days_left <= 7);
      reply = due.length ? `Due or overdue: ${due.map((s) => `${s.name} (${rs(s.amount)}, ${s.next_payment_date})`).join(', ')}.` : 'No subscriptions due within 7 days.';
    } else if (q.includes('list') || q.includes('all')) {
      reply = active.map((s) => `• ${s.name}: ${rs(s.amount)}/${s.cycle} (${s.next_payment_date})`).join('\n');
    }
    return { reply, provider: 'Browser Local Engine' };
  }

  throw new Error('Backend server required for this action.');
}
