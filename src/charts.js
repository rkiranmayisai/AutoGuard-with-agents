import Chart from 'chart.js/auto';

const activeCharts = [];

export function destroyCharts() {
  while (activeCharts.length) {
    const c = activeCharts.pop();
    try {
      c.destroy();
    } catch {
      // ignore
    }
  }
}

function themeColors() {
  const light = document.body.classList.contains('light');
  return {
    text: light ? '#211b35' : '#f7f5ff',
    muted: light ? '#675f7d' : '#9b95b5',
    grid: light ? 'rgba(33, 27, 53, 0.08)' : 'rgba(247, 245, 255, 0.08)',
  };
}

const PALETTE = ['#8b5cf6', '#ec4899', '#f97316', '#38bdf8', '#22c55e', '#eab308', '#a78bfa', '#fb7185'];

export function renderAnalyticsCharts({ monthly, yearly, subscriptions, categories }) {
  destroyCharts();
  const colors = themeColors();
  const baseFont = { family: "'Plus Jakarta Sans', Arial, sans-serif", size: 12 };

  // 1. Monthly Spending (actual recorded payments)
  const monthlyCanvas = document.getElementById('chartMonthly');
  if (monthlyCanvas && monthly.length > 0) {
    activeCharts.push(
      new Chart(monthlyCanvas, {
        type: 'bar',
        data: {
          labels: monthly.map((m) => m.month),
          datasets: [
            {
              label: 'Actual Recorded Spend (₹)',
              data: monthly.map((m) => Number(m.total || 0)),
              backgroundColor: 'rgba(139, 92, 246, 0.78)',
              borderColor: '#c4a5fd',
              borderWidth: 1,
              borderRadius: 6,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { labels: { color: colors.text, font: baseFont } } },
          scales: {
            x: { ticks: { color: colors.muted }, grid: { color: colors.grid } },
            y: { ticks: { color: colors.muted }, grid: { color: colors.grid }, beginAtZero: true },
          },
        },
      })
    );
  }

  // 2. Yearly Spending (actual recorded payments)
  const yearlyCanvas = document.getElementById('chartYearly');
  if (yearlyCanvas && yearly.length > 0) {
    activeCharts.push(
      new Chart(yearlyCanvas, {
        type: 'bar',
        data: {
          labels: yearly.map((y) => y.year),
          datasets: [
            {
              label: 'Actual Annual Spend (₹)',
              data: yearly.map((y) => Number(y.total || 0)),
              backgroundColor: 'rgba(236, 72, 153, 0.78)',
              borderColor: '#f472b6',
              borderWidth: 1,
              borderRadius: 6,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { labels: { color: colors.text, font: baseFont } } },
          scales: {
            x: { ticks: { color: colors.muted }, grid: { color: colors.grid } },
            y: { ticks: { color: colors.muted }, grid: { color: colors.grid }, beginAtZero: true },
          },
        },
      })
    );
  }

  // 3. Subscription-wise Breakdown (estimated monthly equivalent)
  const subCanvas = document.getElementById('chartSubscriptions');
  if (subCanvas && subscriptions.length > 0) {
    activeCharts.push(
      new Chart(subCanvas, {
        type: 'bar',
        data: {
          labels: subscriptions.map((s) => s.name),
          datasets: [
            {
              label: 'Estimated Monthly Cost (₹)',
              data: subscriptions.map((s) => Number(s.monthly_cost || 0)),
              backgroundColor: subscriptions.map((_, i) => PALETTE[i % PALETTE.length]),
              borderRadius: 6,
            },
          ],
        },
        options: {
          indexAxis: 'y',
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: {
            x: { ticks: { color: colors.muted }, grid: { color: colors.grid }, beginAtZero: true },
            y: { ticks: { color: colors.text }, grid: { display: false } },
          },
        },
      })
    );
  }

  // 4. Category-wise Breakdown
  const catCanvas = document.getElementById('chartCategories');
  if (catCanvas && categories.length > 0) {
    activeCharts.push(
      new Chart(catCanvas, {
        type: 'doughnut',
        data: {
          labels: categories.map((c) => c.category),
          datasets: [
            {
              data: categories.map((c) => Number(c.monthly_cost || 0)),
              backgroundColor: categories.map((_, i) => PALETTE[i % PALETTE.length]),
              borderWidth: 0,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: {
              position: 'bottom',
              labels: { color: colors.text, font: baseFont, boxWidth: 12 },
            },
          },
        },
      })
    );
  }

  // 5. Monthly vs Yearly Comparison (Estimated)
  const compCanvas = document.getElementById('chartComparison');
  if (compCanvas && subscriptions.length > 0) {
    activeCharts.push(
      new Chart(compCanvas, {
        type: 'bar',
        data: {
          labels: subscriptions.map((s) => s.name),
          datasets: [
            {
              label: 'Monthly Recurring Estimate (₹)',
              data: subscriptions.map((s) => Number(s.monthly_cost || 0)),
              backgroundColor: 'rgba(249, 115, 22, 0.85)',
              borderRadius: 5,
            },
            {
              label: 'Annualized Estimate (₹)',
              data: subscriptions.map((s) => Number(s.yearly_cost || 0)),
              backgroundColor: 'rgba(139, 92, 246, 0.85)',
              borderRadius: 5,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { labels: { color: colors.text, font: baseFont } },
          },
          scales: {
            x: { ticks: { color: colors.muted }, grid: { color: colors.grid } },
            y: { ticks: { color: colors.muted }, grid: { color: colors.grid }, beginAtZero: true },
          },
        },
      })
    );
  }
}
