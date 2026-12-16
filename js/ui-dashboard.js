// Dashboard KPIs, Charts, Partner Profit Shares, History Tables, Duplicate & Receipt Modal
import { state } from './state.js';
import {
  escapeHtml,
  formatCurrency,
  getScopedLedgerData,
  hideLoadingScreen,
  parseFlexibleNumber,
  reconcileLedgerRevenue,
  round2,
  showLoadingScreen,
  showToast,
  stripRoleSuffix,
  normalizeUserRole
} from './utils.js';
import { getCategoryTranslation, getPaymentMethodTranslation, t } from './i18n.js';
import { getReceiptDataUrl, backfillMissingTallyBreakdowns } from './db.js';
import { renderDynamicStreams, calculateLiveTotal } from './ui-sales.js';
import { addExpenseLine, calculateExpenseTotal, toggleItemizedMode } from './ui-expenses.js';
import { exportHistoryCSV } from './sheets-export.js';
import { openTallyHistoryForDate } from './ui-tally.js';

let dashboardChartInstance = null;
let portfolioChartInstance = null;
let categoryChartInstance = null;
let platesChartInstance = null;
const attemptedBackfillIds = new Set();

export function bindDashboardEvents(switchTab) {
  document.getElementById('time-filter')?.addEventListener('change', renderDashboard);
  document.getElementById('dashboard-store-filter')?.addEventListener('change', renderDashboard);
  document.getElementById('btn-export-csv')?.addEventListener('click', exportHistoryCSV);

  const handleHistoryClick = async (e) => {
    const dupBtn = e.target.closest('.btn-duplicate');
    if (dupBtn) {
      duplicateHistoryEntry(dupBtn.closest('tr'), switchTab);
      return;
    }

    const receiptBtn = e.target.closest('button.receipt-btn[data-receipt-id]');
    if (receiptBtn) {
      await openReceiptModal(receiptBtn.dataset.receiptId);
    }
  };

  document.getElementById('history-tbody')?.addEventListener('click', handleHistoryClick);
  document.getElementById('history-expenses-tbody')?.addEventListener('click', handleHistoryClick);
  document.getElementById('history-daily-summary-tbody')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-open-tally-date]');
    if (btn) {
      openTallyHistoryForDate(btn.dataset.openTallyStore, btn.dataset.openTallyDate);
    }
  });

  const modal = document.getElementById('receipt-modal');
  document.getElementById('btn-close-receipt-modal')?.addEventListener('click', () => modal?.close());
  modal?.addEventListener('click', (e) => {
    if (e.target === modal) modal.close();
  });
}

export function showSkeletons() {
  ['kpi-revenue', 'kpi-expenses', 'kpi-netprofit', 'kpi-cards'].forEach((id) => {
    document.getElementById(id)?.classList.add('skeleton');
  });
}

function removeSkeletons() {
  ['kpi-revenue', 'kpi-expenses', 'kpi-netprofit', 'kpi-cards'].forEach((id) => {
    document.getElementById(id)?.classList.remove('skeleton');
  });
}

export function renderDashboard() {
  removeSkeletons();

  const requestedStore = document.getElementById('dashboard-store-filter')?.value || 'All Stores';
  const timeFilter = document.getElementById('time-filter')?.value || '30';
  const scoped = getScopedLedgerData({
    rawSubmissions: state.rawSubmissions,
    groupedExpenses: state.groupedExpenses,
    tallyDays: state.tallyDays,
    teamRoster: state.teamRoster,
    businesses: state.businesses,
    currentUser: state.currentUser,
    selectedStore: requestedStore
  });

  const scopeBadge = document.getElementById('dashboard-scope-badge');
  if (scopeBadge) {
    if (scoped.roleKind === 'employee') {
      scopeBadge.innerText = t('scope_employee', 'Your Entries Only');
      scopeBadge.style.display = 'inline-flex';
    } else if (scoped.effectiveStore !== 'All Stores') {
      scopeBadge.innerText = `${t('scope_store', 'Scope: ')}${scoped.effectiveStore}`;
      scopeBadge.style.display = 'inline-flex';
    } else {
      scopeBadge.style.display = 'none';
    }
  }

  const partnerPanel = document.getElementById('partner-split-panel');
  if (partnerPanel) partnerPanel.style.display = scoped.roleKind === 'employee' ? 'none' : 'block';

  const storeSubmissions = scoped.scopedSubmissions;
  const storeExpenses = scoped.scopedExpenses;

  let filteredSubmissions = [...storeSubmissions];
  let filteredExpenses = [...storeExpenses];
  let filteredTallyDays = [...(scoped.scopedTallyDays || [])];

  if (timeFilter === '7') {
    const topDates = new Set(
      [...storeSubmissions.map((s) => s.date), ...filteredTallyDays.map((td) => td.date)]
        .filter(Boolean)
        .sort((a, b) => b.localeCompare(a))
        .slice(0, 7)
    );
    filteredSubmissions = filteredSubmissions.slice(0, 7);
    filteredTallyDays = filteredTallyDays.filter((td) => topDates.has(td.date));
  } else if (timeFilter === '30') {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 30);
    filteredSubmissions = filteredSubmissions.filter((item) => new Date(item.date) >= cutoff);
    filteredExpenses = filteredExpenses.filter((item) => new Date(item.date) >= cutoff);
    filteredTallyDays = filteredTallyDays.filter((td) => new Date(td.date) >= cutoff);
  }

  const rev = reconcileLedgerRevenue(filteredSubmissions, filteredTallyDays);
  const totalRevenue = rev.totalRevenue;
  const card1Total = rev.cardTotal;

  const bizProfit = {};
  scoped.visibleBusinesses.forEach((b) => {
    bizProfit[b.name] = 0;
  });
  for (const [st, val] of Object.entries(rev.bizRevenue)) {
    if (bizProfit[st] === undefined) bizProfit[st] = 0;
    bizProfit[st] += val;
  }

  let totalExpenses = 0;
  filteredExpenses.forEach((item) => {
    const amt = parseFlexibleNumber(item.amount) || 0;
    totalExpenses += amt;
    const st = item.store || 'Store 1';
    if (bizProfit[st] === undefined) bizProfit[st] = 0;
    bizProfit[st] -= amt;
  });

  const netProfit = totalRevenue - totalExpenses;

  document.getElementById('kpi-revenue').innerText = formatCurrency(totalRevenue);
  document.getElementById('kpi-expenses').innerText = formatCurrency(totalExpenses);
  document.getElementById('kpi-netprofit').innerText = formatCurrency(netProfit);
  document.getElementById('kpi-cards').innerText = formatCurrency(card1Total);

  renderPartnerSharesList(netProfit, bizProfit, scoped.visiblePartners);
  renderDashboardChart(rev.dateRevenue, filteredExpenses);
  renderCategoryAndPlatesHistograms(rev.dailyBreakdown, filteredTallyDays);
  renderPortfolioChart(rev.bizRevenue, filteredExpenses, scoped.visibleBusinesses);
  renderHistoryTables(filteredSubmissions, filteredExpenses, rev.dailyBreakdown, filteredTallyDays);

  const missingBreakdowns = (filteredTallyDays || []).filter(
    (td) => td && td.id && Number(td.total) > 0 && !td.breakdownVersion && !attemptedBackfillIds.has(td.id)
  );
  if (missingBreakdowns.length > 0) {
    missingBreakdowns.forEach((td) => attemptedBackfillIds.add(td.id));
    const roleKind = normalizeUserRole(state.currentUser?.role);
    const persist = roleKind === 'admin' || roleKind === 'partner';
    backfillMissingTallyBreakdowns(missingBreakdowns, persist)
      .then((count) => {
        if (count > 0) renderDashboard();
      })
      .catch(() => {});
  }
}

function renderPartnerSharesList(netProfit, bizProfit, partners) {
  const container = document.getElementById('partner-shares-output-container');
  if (!container) return;
  container.innerHTML = '';

  if (!partners || partners.length === 0) {
    container.innerHTML = `<div style="color:var(--text-muted); text-align:center; padding:1rem; font-size:0.85rem;"><i class="fa-solid fa-circle-exclamation"></i> ${escapeHtml(t('txt_no_partners'))}</div>`;
    return;
  }

  partners.forEach((partner) => {
    let shareAmount = 0;
    if (partner.equity) {
      for (const biz in partner.equity) {
        if (bizProfit && bizProfit[biz]) {
          shareAmount += bizProfit[biz] * partner.equity[biz];
        }
      }
    }

    let displayName = partner.name || '';
    displayName =
      state.currentLanguage === 'en'
        ? displayName.replace('(Sócio)', '(Partner)')
        : displayName.replace('(Partner)', '(Sócio)');

    const breakdownArr = [];
    if (partner.equity) {
      for (const biz in partner.equity) {
        const pct = Math.round((partner.equity[biz] || 0) * 100);
        if (pct > 0) breakdownArr.push(`${biz}: ${pct}%`);
      }
    }

    const row = document.createElement('div');
    row.className = 'calc-row';
    row.innerHTML = `
      <span class="calc-partner-name" style="display:flex; flex-direction:column; gap:0.2rem;">
        <span><i class="fa-solid fa-user-tie" style="color: var(--primary); margin-right: 0.45rem;"></i> ${escapeHtml(displayName)}</span>
        <span style="font-size:0.75rem; color:var(--text-muted); font-weight:normal;">${escapeHtml(breakdownArr.join(' | ') || '0%')}</span>
      </span>
      <span class="calc-partner-share">${formatCurrency(shareAmount)}</span>
    `;
    container.appendChild(row);
  });

  const labelCombined = state.currentLanguage === 'pt' ? 'Total Combinado' : 'Combined Total';
  const totalRow = document.createElement('div');
  totalRow.className = 'calc-row';
  totalRow.style.background = 'rgba(16, 185, 129, 0.06)';
  totalRow.style.borderColor = 'rgba(16, 185, 129, 0.25)';
  totalRow.innerHTML = `
    <span class="calc-partner-name"><i class="fa-solid fa-circle-check" style="color: var(--success); margin-right: 0.45rem;"></i> ${labelCombined}</span>
    <span class="calc-partner-share" style="color: var(--success); font-size: 1.1rem;">${formatCurrency(netProfit)}</span>
  `;
  container.appendChild(totalRow);
}

function getChartThemeOptions() {
  const styles = getComputedStyle(document.documentElement);
  const textColor = styles.getPropertyValue('--text-secondary').trim() || '#94a3b8';
  const gridColor = styles.getPropertyValue('--panel-border').trim() || 'rgba(255,255,255,0.06)';
  return {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: { labels: { color: textColor } },
      tooltip: {
        callbacks: {
          label: (ctx) => `${ctx.dataset.label}: ${formatCurrency(ctx.parsed?.y ?? 0)}`
        }
      }
    },
    scales: {
      x: { ticks: { color: textColor }, grid: { color: gridColor } },
      y: {
        ticks: {
          color: textColor,
          callback: (value) => formatCurrency(value)
        },
        grid: { color: gridColor }
      }
    }
  };
}

function renderDashboardChart(dateRevenue, expenses) {
  const ctx = document.getElementById('finance-chart');
  if (!ctx || typeof Chart === 'undefined') return;
  if (dashboardChartInstance) dashboardChartInstance.destroy();

  const dateMap = {};
  for (const [dt, rev] of Object.entries(dateRevenue || {})) {
    dateMap[dt] = { rev: Number(rev) || 0, exp: 0 };
  }
  expenses.forEach((exp) => {
    if (!dateMap[exp.date]) dateMap[exp.date] = { rev: 0, exp: 0 };
    dateMap[exp.date].exp += parseFlexibleNumber(exp.amount) || 0;
  });

  const labels = Object.keys(dateMap).sort();
  const revData = labels.map((d) => dateMap[d].rev);
  const expData = labels.map((d) => dateMap[d].exp);
  const profitData = labels.map((d) => dateMap[d].rev - dateMap[d].exp);

  dashboardChartInstance = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          label: state.currentLanguage === 'pt' ? 'Receita Total' : 'Total Revenue',
          data: revData,
          borderColor: '#10b981',
          backgroundColor: 'rgba(16, 185, 129, 0.1)',
          borderWidth: 2,
          tension: 0.3,
          fill: true
        },
        {
          label: state.currentLanguage === 'pt' ? 'Despesas' : 'Expenses',
          data: expData,
          borderColor: '#ef4444',
          borderWidth: 2,
          tension: 0.3
        },
        {
          label: state.currentLanguage === 'pt' ? 'Lucro Líquido' : 'Net Profit',
          data: profitData,
          borderColor: '#06b6d4',
          borderWidth: 2,
          borderDash: [5, 5],
          tension: 0.3
        }
      ]
    },
    options: getChartThemeOptions()
  });
}

function renderCategoryAndPlatesHistograms(dailyBreakdown = [], filteredTallyDays = []) {
  const pt = state.currentLanguage === 'pt';
  const catCanvas = document.getElementById('category-breakdown-chart');
  const platesCanvas = document.getElementById('plates-histogram-chart');
  const pillsEl = document.getElementById('dashboard-breakdown-pills');
  if (categoryChartInstance) {
    categoryChartInstance.destroy();
    categoryChartInstance = null;
  }
  if (platesChartInstance) {
    platesChartInstance.destroy();
    platesChartInstance = null;
  }

  const dayMap = new Map();
  const getDay = (date) => {
    const dt = (date || '').toString().trim();
    if (!dayMap.has(dt)) {
      dayMap.set(dt, {
        reported: 0,
        comida: 0,
        salgados: 0,
        drinks: 0,
        doces: 0,
        plates27: 0,
        plates22: 0
      });
    }
    return dayMap.get(dt);
  };

  for (const row of dailyBreakdown || []) {
    if (!row || !row.date) continue;
    getDay(row.date).reported = round2(getDay(row.date).reported + (Number(row.reported) || 0));
  }

  for (const td of filteredTallyDays || []) {
    if (!td || !td.date) continue;
    const d = getDay(td.date);
    d.comida = round2(d.comida + (Number(td.comidaTotal) || 0));
    d.salgados = round2(d.salgados + (Number(td.salgadosTotal) || 0));
    d.drinks = round2(d.drinks + (Number(td.drinksTotal) || 0));
    d.doces = round2(d.doces + (Number(td.docesTotal) || 0));
    d.plates27 += Math.round(Number(td.plates27Qty) || 0);
    d.plates22 += Math.round(Number(td.plates22Qty) || 0);
  }

  const labels = Array.from(dayMap.keys()).filter(Boolean).sort();
  const comidaData = [];
  const salgadosData = [];
  const drinksData = [];
  const docesData = [];
  const remainderData = [];
  const p27Data = [];
  const p22Data = [];

  let sumComida = 0;
  let sumSalgados = 0;
  let sumDrinks = 0;
  let sumDoces = 0;
  let sumRemainder = 0;
  let sumP27 = 0;
  let sumP22 = 0;

  for (const dt of labels) {
    const d = dayMap.get(dt);
    const rem = round2(d.reported - d.comida - d.salgados - d.drinks - d.doces);
    comidaData.push(d.comida);
    salgadosData.push(d.salgados);
    drinksData.push(d.drinks);
    docesData.push(d.doces);
    remainderData.push(rem);
    p27Data.push(d.plates27);
    p22Data.push(d.plates22);

    sumComida = round2(sumComida + d.comida);
    sumSalgados = round2(sumSalgados + d.salgados);
    sumDrinks = round2(sumDrinks + d.drinks);
    sumDoces = round2(sumDoces + d.doces);
    sumRemainder = round2(sumRemainder + rem);
    sumP27 += d.plates27;
    sumP22 += d.plates22;
  }

  if (pillsEl) {
    pillsEl.innerHTML = [
      `<span class="badge">${escapeHtml(pt ? 'Comida' : 'Food')}: <strong>${formatCurrency(sumComida)}</strong></span>`,
      `<span class="badge">${escapeHtml('Salgados')}: <strong>${formatCurrency(sumSalgados)}</strong></span>`,
      `<span class="badge">${escapeHtml(pt ? 'Bebidas/Cerv./Pinga' : 'Drinks/Beer/Spirits')}: <strong>${formatCurrency(sumDrinks)}</strong></span>`,
      `<span class="badge">${escapeHtml(pt ? 'Doces' : 'Sweets')}: <strong>${formatCurrency(sumDoces)}</strong></span>`,
      `<span class="badge">${escapeHtml(pt ? 'Restante' : 'Remainder')}: <strong>${formatCurrency(sumRemainder)}</strong></span>`,
      `<span class="badge">${escapeHtml(pt ? 'Pratos R$27' : 'R$27 Plates')}: <strong>${sumP27}</strong></span>`,
      `<span class="badge">${escapeHtml(pt ? 'Pratos R$22' : 'R$22 Plates')}: <strong>${sumP22}</strong></span>`
    ].join('');
  }

  if (typeof Chart === 'undefined') return;
  const baseOpts = getChartThemeOptions();

  if (catCanvas) {
    categoryChartInstance = new Chart(catCanvas, {
      type: 'bar',
      data: {
        labels,
        datasets: [
          { label: pt ? 'Comida (R$)' : 'Food (R$)', data: comidaData, backgroundColor: '#d97706', stack: 'rev' },
          { label: 'Salgados (R$)', data: salgadosData, backgroundColor: '#0d9488', stack: 'rev' },
          { label: pt ? 'Bebidas / Cervejas / Pingas (R$)' : 'Drinks / Beer / Spirits (R$)', data: drinksData, backgroundColor: '#0284c7', stack: 'rev' },
          { label: pt ? 'Doces (R$)' : 'Sweets (R$)', data: docesData, backgroundColor: '#db2777', stack: 'rev' },
          { label: pt ? 'Restante (R$)' : 'Remainder (R$)', data: remainderData, backgroundColor: '#64748b', stack: 'rev' }
        ]
      },
      options: {
        ...baseOpts,
        scales: {
          x: { ...baseOpts.scales.x, stacked: true },
          y: { ...baseOpts.scales.y, stacked: true }
        }
      }
    });
  }

  if (platesCanvas) {
    platesChartInstance = new Chart(platesCanvas, {
      type: 'bar',
      data: {
        labels,
        datasets: [
          { label: pt ? 'Pratos R$27 (Qtd)' : 'R$27 Plates (Qty)', data: p27Data, backgroundColor: '#16a34a', stack: 'plates' },
          { label: pt ? 'Pratos R$22 (Qtd)' : 'R$22 Plates (Qty)', data: p22Data, backgroundColor: '#0d9488', stack: 'plates' }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: baseOpts.plugins.legend,
          tooltip: {
            callbacks: {
              label: (ctx) => `${ctx.dataset.label}: ${ctx.parsed?.y ?? 0}`
            }
          }
        },
        scales: {
          x: { ...baseOpts.scales.x, stacked: true },
          y: {
            stacked: true,
            beginAtZero: true,
            ticks: { color: baseOpts.scales.y.ticks.color, precision: 0, stepSize: 1 },
            grid: baseOpts.scales.y.grid
          }
        }
      }
    });
  }
}

function renderPortfolioChart(bizRevenue, expenses, visibleBusinesses = state.businesses) {
  const ctx = document.getElementById('portfolio-chart');
  if (!ctx || typeof Chart === 'undefined') return;
  if (portfolioChartInstance) portfolioChartInstance.destroy();
  if (!visibleBusinesses || visibleBusinesses.length === 0) return;

  const bizMap = {};
  visibleBusinesses.forEach((b) => {
    bizMap[b.name] = { rev: 0, exp: 0 };
  });

  for (const [storeName, revVal] of Object.entries(bizRevenue || {})) {
    if (!bizMap[storeName]) bizMap[storeName] = { rev: 0, exp: 0 };
    bizMap[storeName].rev += Number(revVal) || 0;
  }

  expenses.forEach((exp) => {
    const storeName = exp.store || 'Store 1';
    if (!bizMap[storeName]) bizMap[storeName] = { rev: 0, exp: 0 };
    bizMap[storeName].exp += parseFlexibleNumber(exp.amount) || 0;
  });

  const labels = Object.keys(bizMap);
  portfolioChartInstance = new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          label: state.currentLanguage === 'pt' ? 'Receita Total' : 'Total Revenue',
          data: labels.map((l) => bizMap[l].rev),
          backgroundColor: '#10b981'
        },
        {
          label: state.currentLanguage === 'pt' ? 'Despesas' : 'Expenses',
          data: labels.map((l) => bizMap[l].exp),
          backgroundColor: '#ef4444'
        },
        {
          label: state.currentLanguage === 'pt' ? 'Lucro Líquido' : 'Net Profit',
          data: labels.map((l) => bizMap[l].rev - bizMap[l].exp),
          backgroundColor: '#06b6d4'
        }
      ]
    },
    options: getChartThemeOptions()
  });
}

function getReceiptMarkup(row) {
  const viewText = t('btn_view_receipt', 'View Receipt');
  if (row.receiptId) {
    return `<button type="button" class="receipt-btn" data-receipt-id="${escapeHtml(row.receiptId)}"><i class="fa-solid fa-image"></i> ${escapeHtml(viewText)}</button>`;
  }
  const legacyUrl = (row.legacyLink || row.link || '').toString();
  if (legacyUrl.startsWith('http')) {
    return `<a href="${escapeHtml(legacyUrl)}" target="_blank" rel="noopener noreferrer" class="receipt-btn"><i class="fa-solid fa-image"></i> ${escapeHtml(viewText)}</a>`;
  }
  return `<span class="receipt-btn-missing"><i class="fa-solid fa-slash"></i> ${escapeHtml(t('txt_no_image'))}</span>`;
}

async function openReceiptModal(receiptId) {
  const modal = document.getElementById('receipt-modal');
  const img = document.getElementById('receipt-modal-img');
  if (!modal || !img) return;
  showLoadingScreen(state.currentLanguage === 'pt' ? 'Carregando comprovante...' : 'Loading receipt...');
  try {
    const dataUrl = await getReceiptDataUrl(receiptId);
    if (!dataUrl) {
      showToast('Receipt image not found.', true);
      return;
    }
    img.src = dataUrl;
    modal.showModal();
  } catch (err) {
    showToast('Error loading receipt: ' + err.message, true);
  } finally {
    hideLoadingScreen();
  }
}

function renderDailySummaryTable(dailyBreakdown = [], expLogs = [], tallyDays = []) {
  const tbody = document.getElementById('history-daily-summary-tbody');
  const countEl = document.getElementById('history-daily-summary-count');
  if (!tbody) return;

  const pt = state.currentLanguage === 'pt';
  const expByKey = new Map();
  for (const exp of expLogs || []) {
    const key = `${exp.date || ''}__${(exp.store || 'Store 1').trim()}`;
    expByKey.set(key, (expByKey.get(key) || 0) + (parseFlexibleNumber(exp.amount) || 0));
  }
  const tallyMetaByKey = new Map();
  for (const td of tallyDays || []) {
    const key = `${td.date || ''}__${(td.storeId || td.store || '').trim()}`;
    tallyMetaByKey.set(key, td);
  }

  const allKeys = new Set((dailyBreakdown || []).map((r) => `${r.date}__${r.store}`));
  for (const k of expByKey.keys()) allKeys.add(k);

  const rows = Array.from(allKeys)
    .map((key) => {
      const [date, store] = key.split('__');
      const bd = (dailyBreakdown || []).find((r) => r.date === date && r.store === store);
      const td = tallyMetaByKey.get(key);
      const expTotal = expByKey.get(key) || 0;
      return {
        date,
        store,
        tally: bd ? bd.tally : Number(td?.total) || 0,
        manual: bd ? bd.manual : 0,
        reported: bd ? bd.reported : Number(td?.total) || 0,
        expenses: expTotal,
        orderCount: Number(td?.orderCount) || 0,
        itemCount: Number(td?.itemCount) || 0
      };
    })
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (a.store || '').localeCompare(b.store || ''));

  if (countEl) countEl.textContent = String(rows.length);

  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; color:var(--text-muted);">${escapeHtml(t('txt_no_records'))}</td></tr>`;
    return;
  }

  tbody.innerHTML = rows
    .map((r) => {
      const ordersMeta =
        r.tally > 0
          ? `<div style="font-size:0.72rem; color:var(--text-muted); font-weight:400;">${
              r.orderCount > 0 ? `${r.orderCount} ${pt ? 'ped.' : 'ord.'} · ` : ''
            }${r.itemCount} ${pt ? 'itens' : 'items'}</div>`
          : '';
      return `
      <tr>
        <td style="font-weight:600;">${escapeHtml(r.date)}</td>
        <td><span class="badge">${escapeHtml(r.store)}</span></td>
        <td style="color:var(--primary); font-weight:600;">${formatCurrency(r.tally)}${ordersMeta}</td>
        <td>${formatCurrency(r.manual)}</td>
        <td style="color:var(--danger);">${formatCurrency(r.expenses)}</td>
        <td style="font-weight:700; color:var(--success);">${formatCurrency(r.reported)}</td>
        <td style="text-align:right;">
          <button type="button" class="btn-secondary" style="padding:0.25rem 0.65rem; font-size:0.75rem;" data-open-tally-store="${escapeHtml(r.store)}" data-open-tally-date="${escapeHtml(r.date)}">
            <i class="fa-solid fa-eye"></i> ${escapeHtml(pt ? 'Abrir na Comanda' : 'Open in Tally')}
          </button>
        </td>
      </tr>
    `;
    })
    .join('');
}

export function renderHistoryTables(subsLogs, expLogs, dailyBreakdown = [], tallyDays = []) {
  renderDailySummaryTable(dailyBreakdown, expLogs, tallyDays);
  const tbodySubs = document.getElementById('history-tbody');
  document.getElementById('history-count').innerText = subsLogs.length;
  const dupLabel = t('btn_duplicate', 'Duplicate');

  if (subsLogs.length === 0) {
    tbodySubs.innerHTML = `<tr><td colspan="8" style="text-align:center; color:var(--text-muted);">${escapeHtml(t('txt_no_records'))}</td></tr>`;
  } else {
    tbodySubs.innerHTML = subsLogs
      .map((row) => {
        const safeSub = (row.submitter || '').toString();
        const isPartner = safeSub.includes('Partner') || safeSub.includes('Sócio');
        const badgeClass = isPartner ? 'badge-partner' : 'badge-employee';
        const badgeText = isPartner ? t('txt_partner_badge') : t('txt_employee_badge');
        const isNeg = row.entryType === 'Cash Out' || row.entryType === 'Fee';
        return `
          <tr data-swipe-type="sale" data-store="${escapeHtml(row.store)}" data-entry-type="${escapeHtml(row.entryType)}" data-amount="${escapeHtml(row.amount)}" data-notes="${escapeHtml(row.notes)}">
            <td data-label="Date" style="font-weight:600;">${escapeHtml(row.date)}</td>
            <td data-label="Submitter">${escapeHtml(stripRoleSuffix(safeSub))} <span class="badge ${badgeClass}">${escapeHtml(badgeText)}</span></td>
            <td data-label="Store"><span class="badge">${escapeHtml(row.store)}</span></td>
            <td data-label="Type" style="font-weight:600; color:var(--accent);">${escapeHtml(row.entryType)}</td>
            <td data-label="Amount" style="font-weight:700; color:${isNeg ? 'var(--danger)' : 'var(--text-primary)'};">${isNeg ? '-' : ''}${formatCurrency(Math.abs(row.amount || 0))}</td>
            <td data-label="Receipt">${getReceiptMarkup(row)}</td>
            <td data-label="Notes" style="max-width:200px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--text-secondary);" title="${escapeHtml(row.notes)}">${escapeHtml(row.notes || '-')}</td>
            <td class="td-duplicate-action"><button type="button" class="btn-duplicate"><i class="fa-solid fa-copy"></i> ${escapeHtml(dupLabel)}</button></td>
          </tr>
        `;
      })
      .join('');
  }

  const tbodyExp = document.getElementById('history-expenses-tbody');
  document.getElementById('history-expenses-count').innerText = expLogs.length;

  if (expLogs.length === 0) {
    tbodyExp.innerHTML = `<tr><td colspan="7" style="text-align:center; color:var(--text-muted);">${escapeHtml(t('txt_no_expenses'))}</td></tr>`;
  } else {
    tbodyExp.innerHTML = expLogs
      .map((row) => {
        const catClass = (row.category || '').toString().toLowerCase().split(',')[0].trim();
        const catName = getCategoryTranslation(row.category);
        const methodLabel = getPaymentMethodTranslation(row.paymentMethod);
        return `
          <tr data-swipe-type="expense" data-store="${escapeHtml(row.store)}" data-category="${escapeHtml(row.category)}" data-amount="${escapeHtml(row.amount)}" data-payment-method="${escapeHtml(row.paymentMethod)}" data-description="${escapeHtml(row.description)}">
            <td data-label="Date" style="font-weight:600;">${escapeHtml(row.date)}</td>
            <td data-label="Paid By">${escapeHtml(stripRoleSuffix(row.submitter))}</td>
            <td data-label="Category"><span class="badge badge-category ${escapeHtml(catClass)}">${escapeHtml(catName)}</span></td>
            <td data-label="Amount" style="font-family:var(--font-display); font-weight:700; color:var(--danger);">${formatCurrency(row.amount)}</td>
            <td data-label="Payment Method"><span style="font-size:0.85rem; color:var(--text-secondary);"><i class="fa-solid fa-credit-card" style="font-size:0.75rem; margin-right:0.35rem;"></i>${escapeHtml(methodLabel)}</span></td>
            <td data-label="Description" style="color:var(--text-secondary);">${escapeHtml(row.description)}</td>
            <td class="td-duplicate-action"><button type="button" class="btn-duplicate"><i class="fa-solid fa-copy"></i> ${escapeHtml(dupLabel)}</button></td>
          </tr>
        `;
      })
      .join('');
  }
}

export function duplicateHistoryEntry(tr, switchTab) {
  if (!tr?.dataset) return;
  const { swipeType, store, entryType, amount, notes, category, paymentMethod, description } = tr.dataset;

  if (swipeType === 'sale') {
    switchTab('submit');
    const storeEl = document.getElementById('store-select');
    if (storeEl && store) {
      storeEl.value = store;
      renderDynamicStreams(store);
    }

    if (entryType === 'Cash In') {
      document.getElementById('cash-in').value = amount;
    } else if (entryType === 'PIX Direct') {
      const pixEl = document.getElementById('pix-direct');
      if (pixEl) pixEl.value = amount;
    } else if (entryType === 'Cash Out') {
      document.getElementById('cash-out').value = amount;
    } else if (entryType === 'Fee') {
      document.getElementById('fees-taxes').value = amount;
    } else {
      const targetInput =
        Array.from(document.querySelectorAll('.dynamic-stream-input')).find(
          (i) => i.dataset.streamName === entryType
        ) || document.querySelector('.dynamic-stream-input');
      if (targetInput) targetInput.value = amount;
    }

    const notesEl = document.getElementById('notes');
    if (notesEl) notesEl.value = notes || '';
    calculateLiveTotal();
    showToast(state.currentLanguage === 'pt' ? 'Entrada duplicada! Revise e envie.' : 'Entry duplicated! Review & submit.');
  } else if (swipeType === 'expense') {
    switchTab('expense');
    const storeEl = document.getElementById('expense-store');
    if (storeEl && store) storeEl.value = store;

    const methodEl = document.getElementById('expense-method');
    if (methodEl && paymentMethod) methodEl.value = paymentMethod;

    const masterCat = document.getElementById('expense-master-category');
    const cats = (category || '').split(',').map((s) => s.trim()).filter(Boolean);
    const linesContainer = document.getElementById('expense-lines-container');
    linesContainer.innerHTML = '';

    if (cats.length === 1 && masterCat && state.globalExpenseCategories.includes(cats[0])) {
      masterCat.value = cats[0];
    } else if (masterCat) {
      masterCat.value = 'Itemized';
    }

    addExpenseLine(cats[0] || '', amount || '', description || '');
    toggleItemizedMode();
    calculateExpenseTotal();
    showToast(state.currentLanguage === 'pt' ? 'Despesa duplicada! Revise e envie.' : 'Expense duplicated! Review & submit.');
  }
}
