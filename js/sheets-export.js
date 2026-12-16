// CSV offline export, Apps Script Webhook (primary) & optional Google Identity Services OAuth fallback
import { state } from './state.js';
import {
  buildUnifiedSheetsLedgerRows,
  getScopedLedgerData,
  getSignedSubmissionAmount,
  hideLoadingScreen,
  normalizeUserRole,
  showLoadingScreen,
  showToast,
  stripRoleSuffix
} from './utils.js';
import { backfillMissingTallyBreakdowns } from './db.js';
import {
  validateAppsScriptWebhookUrl,
  validateGoogleOAuthClientId,
  syncRowsViaWebhook
} from './sheets-webhook.js';

export function exportHistoryCSV() {
  const pt = state.currentLanguage === 'pt';
  const requestedStore = document.getElementById('dashboard-store-filter')?.value || 'All Stores';
  const { scopedSubmissions, scopedExpenses, scopedTallyDays } = getScopedLedgerData({
    rawSubmissions: state.rawSubmissions,
    groupedExpenses: state.groupedExpenses,
    tallyDays: state.tallyDays,
    teamRoster: state.teamRoster,
    businesses: state.businesses,
    currentUser: state.currentUser,
    selectedStore: requestedStore
  });

  const rows = [
    pt
      ? 'Tipo,Data,Usuario,Loja,CategoriaOuFluxo,FormaPagamento,ValorAssinado (R$),NotasOuDescricao'
      : 'Type,Date,Submitter,Store,CategoryOrStream,PaymentMethod,SignedAmount (R$),NotesOrDescription'
  ];

  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;

  for (const r of scopedSubmissions) {
    const signed = getSignedSubmissionAmount(r.entryType, r.amount);
    rows.push(
      ['Sales', r.date, stripRoleSuffix(r.submitter), r.store, r.entryType, '', signed, r.notes || '']
        .map(q)
        .join(',')
    );
  }

  for (const td of scopedTallyDays || []) {
    if (!td || Number(td.total) <= 0) continue;
    rows.push(
      ['Tally', td.date, '', td.storeId || td.store || '', `${td.itemCount || 0} items`, '', Number(td.total) || 0, '']
        .map(q)
        .join(',')
    );
  }

  for (const e of scopedExpenses) {
    rows.push(
      [
        'Expense',
        e.date,
        stripRoleSuffix(e.submitter),
        e.store,
        e.category,
        e.paymentMethod,
        -(Number(e.amount) || 0),
        e.description || ''
      ]
        .map(q)
        .join(',')
    );
  }

  const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `loja_finance_export_${new Date().toISOString().split('T')[0]}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

// Loads Google Identity Services lazily only when an Admin clicks "Sync to Google Sheets Now"
function loadGisScript() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.onload = resolve;
    script.onerror = () => reject(new Error('Failed to load Google Identity Services.'));
    document.head.appendChild(script);
  });
}

function getOAuthAccessToken(clientId) {
  return new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: 'https://www.googleapis.com/auth/spreadsheets',
      callback: (resp) => {
        if (resp.error) reject(new Error(resp.error));
        else resolve(resp.access_token);
      }
    });
    client.requestAccessToken();
  });
}

async function ensureSheetTabExists(spreadsheetId, token, tabName) {
  const metaUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties.title`;
  const metaRes = await fetch(metaUrl, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!metaRes.ok) {
    const err = await metaRes.json().catch(() => ({}));
    throw new Error(err.error?.message || `Failed to inspect spreadsheet (${metaRes.status})`);
  }
  const meta = await metaRes.json();
  const exists = (meta.sheets || []).some((s) => s?.properties?.title === tabName);
  if (exists) return;

  const batchUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`;
  const addRes = await fetch(batchUrl, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requests: [{ addSheet: { properties: { title: tabName } } }]
    })
  });
  if (!addRes.ok) {
    const err = await addRes.json().catch(() => ({}));
    throw new Error(err.error?.message || `Failed to create tab "${tabName}" (${addRes.status})`);
  }
}

async function writeSheetRange(spreadsheetId, token, range, values) {
  const clearUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:clear`;
  await fetch(clearUrl, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
  });

  const putUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`;
  const res = await fetch(putUrl, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ range, majorDimension: 'ROWS', values })
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || `Sheets API error (${res.status})`);
  }
}

export async function syncSnapshotToGoogleSheets() {
  if (normalizeUserRole(state.currentUser?.role) !== 'admin') {
    showToast('Admin access required.', true);
    return;
  }
  const pt = state.currentLanguage === 'pt';
  const cfg = state.sheetsConfig || {};
  const sheetsWebhookUrl = (document.getElementById('set-sheets-webhook-url')?.value || cfg.sheetsWebhookUrl || '').trim();
  const spreadsheetId = (document.getElementById('set-spreadsheet-id')?.value || cfg.spreadsheetId || '').trim();
  const googleClientId = (document.getElementById('set-google-client-id')?.value || cfg.googleClientId || '').trim();
  const tabName = (document.getElementById('set-sheets-tab-name')?.value || cfg.sheetsTabName || 'LojaFinance_Data').trim() || 'LojaFinance_Data';
  const storeFilter = (document.getElementById('set-sheets-store-filter')?.value || cfg.sheetsStoreFilter || 'All Stores').trim() || 'All Stores';

  if (sheetsWebhookUrl) {
    const webhookCheck = validateAppsScriptWebhookUrl(sheetsWebhookUrl, state.currentLanguage);
    if (!webhookCheck.ok) {
      showToast(webhookCheck.error, true);
      return;
    }
    try {
      showLoadingScreen(pt ? 'Enviando para Google Sheets via Webhook...' : 'Syncing to Google Sheets via Webhook...');
      await backfillMissingTallyBreakdowns(state.tallyDays || [], true);

      const rows = buildUnifiedSheetsLedgerRows({
        submissions: state.rawSubmissions || [],
        expenses: state.rawExpenses || [],
        tallyDays: state.tallyDays || [],
        storeFilter
      });

      const res = await syncRowsViaWebhook(sheetsWebhookUrl, tabName, rows, {
        spreadsheetId,
        lang: state.currentLanguage
      });
      const destLabel = res.spreadsheetName ? `${res.spreadsheetName} → ${res.tabName}` : res.tabName;
      showToast(
        pt
          ? `Aba "${destLabel}" sincronizada via Webhook (${res.rowsWritten} registros)!`
          : `Tab "${destLabel}" synced via Webhook (${res.rowsWritten} rows)!`
      );
    } catch (err) {
      showToast('Sheets Webhook Sync Failed: ' + err.message, true);
    } finally {
      hideLoadingScreen();
    }
    return;
  }

  if (googleClientId) {
    const clientCheck = validateGoogleOAuthClientId(googleClientId, state.currentLanguage);
    if (!clientCheck.ok) {
      showToast(clientCheck.error, true);
      return;
    }
    if (!spreadsheetId) {
      showToast(
        pt
          ? 'Informe o Spreadsheet ID para sincronizar via OAuth.'
          : 'Enter a Backup Google Spreadsheet ID to sync via OAuth.',
        true
      );
      return;
    }
    try {
      showLoadingScreen(pt ? 'Conectando ao Google Sheets...' : 'Syncing to Google Sheets...');
      await loadGisScript();
      const token = await getOAuthAccessToken(clientCheck.clientId);

      await backfillMissingTallyBreakdowns(state.tallyDays || [], true);

      const rows = buildUnifiedSheetsLedgerRows({
        submissions: state.rawSubmissions || [],
        expenses: state.rawExpenses || [],
        tallyDays: state.tallyDays || [],
        storeFilter
      });

      await ensureSheetTabExists(spreadsheetId, token, tabName);
      const safeTab = `'${tabName.replace(/'/g, "''")}'`;
      await writeSheetRange(spreadsheetId, token, `${safeTab}!A:T`, rows);

      showToast(
        pt
          ? `Aba "${tabName}" sincronizada (${rows.length - 1} registros)!`
          : `Tab "${tabName}" synced (${rows.length - 1} rows)!`
      );
    } catch (err) {
      showToast('Sheets Sync Failed: ' + err.message, true);
    } finally {
      hideLoadingScreen();
    }
    return;
  }

  showToast(
    pt
      ? 'Configure a URL do Google Apps Script Webhook (recomendado) ou o OAuth Client ID nos Ajustes.'
      : 'Configure the Google Apps Script Webhook URL (recommended) or OAuth Client ID in Settings first.',
    true
  );
}
