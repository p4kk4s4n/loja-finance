// Pure Google Apps Script Webhook + OAuth Client ID validation helpers (Node & Browser safe)

export const APPS_SCRIPT_WEBHOOK_SNIPPET = `function doPost(e) {
  try {
    var payload = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var tabName = String(payload.tabName || 'LojaFinance_Data').trim() || 'LojaFinance_Data';
    var rows = Array.isArray(payload.rows) ? payload.rows : [];
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(tabName) || ss.insertSheet(tabName);
    sheet.clearContents();
    if (rows.length > 0 && rows[0].length > 0) {
      sheet.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
    }
    return ContentService
      .createTextOutput(JSON.stringify({ ok: true, tabName: tabName, rowsWritten: Math.max(0, rows.length - 1) }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService
      .createTextOutput(JSON.stringify({ ok: false, error: String(err && err.message || err) }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

function doGet() {
  return ContentService
    .createTextOutput(JSON.stringify({ ok: true, service: 'Loja Finance Sheets Webhook' }))
    .setMimeType(ContentService.MimeType.JSON);
}`;

const APPS_SCRIPT_EXEC_RE =
  /^https:\/\/script\.google\.com\/(?:a\/macros\/[^/]+|macros)\/s\/[A-Za-z0-9_-]+\/exec(?:[?#].*)?$/i;

const WEB_OAUTH_CLIENT_RE = /^[0-9]+-[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/i;

export function validateAppsScriptWebhookUrl(rawUrl, lang = 'en') {
  const url = String(rawUrl || '').trim();
  const pt = lang === 'pt';
  if (!url) {
    return {
      ok: false,
      error: pt
        ? 'Cole a URL do Web App do Google Apps Script antes de sincronizar.'
        : 'Paste your Google Apps Script Web App URL before syncing.'
    };
  }
  if (/docs\.google\.com\/spreadsheets/i.test(url)) {
    return {
      ok: false,
      error: pt
        ? 'Você colou o link da planilha em vez da URL do Web App do Apps Script (https://script.google.com/macros/s/.../exec).'
        : 'You pasted the Google Sheet URL instead of the deployed Apps Script Web App URL (https://script.google.com/macros/s/.../exec).'
    };
  }
  if (/^https:\/\/script\.google\.com\/.*\/dev(?:[?#]|$)/i.test(url)) {
    return {
      ok: false,
      error: pt
        ? 'A URL terminada em /dev é apenas de teste. Clique em Implantar → Web App e copie a URL finalizada em /exec.'
        : 'URLs ending in /dev only work for logged-in testing. Deploy as a Web App and paste the /exec URL.'
    };
  }
  if (!APPS_SCRIPT_EXEC_RE.test(url)) {
    return {
      ok: false,
      error: pt
        ? 'URL do Apps Script inválida. Ela deve começar com https://script.google.com/macros/s/ e terminar com /exec.'
        : 'Invalid Apps Script Webhook URL. Expected https://script.google.com/macros/s/.../exec.'
    };
  }
  return { ok: true, url };
}

export function validateGoogleOAuthClientId(rawClientId, lang = 'en') {
  const clientId = String(rawClientId || '').trim();
  const pt = lang === 'pt';
  if (!clientId) {
    return {
      ok: false,
      error: pt
        ? 'Configure a URL do Apps Script Webhook (recomendado) ou um Google OAuth Client ID válido.'
        : 'Configure the Apps Script Webhook URL (recommended) or a valid Google OAuth Client ID.'
    };
  }
  if (clientId.includes('@') || /gserviceaccount\.com/i.test(clientId)) {
    return {
      ok: false,
      error: pt
        ? 'E-mail de Service Account não funciona no OAuth do navegador (causa Error 401: invalid_client). Use a URL do Apps Script Webhook acima.'
        : 'A Service Account email cannot be used for browser OAuth (causes Error 401: invalid_client). Use the Apps Script Webhook URL above instead.'
    };
  }
  if (/^\d+$/.test(clientId)) {
    return {
      ok: false,
      error: pt
        ? 'ID numérico de Service Account não é um Client ID OAuth Web. Use a URL do Apps Script Webhook acima ou um ID terminado em .apps.googleusercontent.com.'
        : 'A numeric Service Account client_id is not a Web OAuth Client ID. Use the Apps Script Webhook URL above or an ID ending in .apps.googleusercontent.com.'
    };
  }
  if (!WEB_OAUTH_CLIENT_RE.test(clientId)) {
    return {
      ok: false,
      error: pt
        ? 'Google OAuth Client ID inválido (deve terminar em .apps.googleusercontent.com). Dica: use a URL do Apps Script Webhook acima para evitar configuração de OAuth.'
        : 'Invalid Google OAuth Client ID (must end with .apps.googleusercontent.com). Tip: use the Apps Script Webhook URL above to skip OAuth setup.'
    };
  }
  return { ok: true, clientId };
}

export async function syncRowsViaWebhook(
  webhookUrl,
  tabName,
  rows,
  { fetchImpl = fetch, timeoutMs = 30000, lang = 'en' } = {}
) {
  const check = validateAppsScriptWebhookUrl(webhookUrl, lang);
  if (!check.ok) throw new Error(check.error);

  const safeTab = String(tabName || 'LojaFinance_Data').trim() || 'LojaFinance_Data';
  const safeRows = Array.isArray(rows) ? rows : [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res;
  try {
    // Use text/plain to avoid a CORS OPTIONS preflight that Google Apps Script drops
    res = await fetchImpl(check.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ tabName: safeTab, rows: safeRows }),
      redirect: 'follow',
      signal: controller.signal
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error(
        lang === 'pt'
          ? 'Tempo esgotado ao enviar dados para o Apps Script Webhook (30s).'
          : 'Timed out waiting for the Apps Script Webhook (30s).'
      );
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }

  const rawText = await res.text();
  let parsed = null;
  try {
    parsed = rawText ? JSON.parse(rawText) : null;
  } catch (_) {
    parsed = null;
  }

  if (!parsed && /accounts\.google\.com|<html/i.test(rawText)) {
    throw new Error(
      lang === 'pt'
        ? 'O Apps Script pediu login do Google. Na implantação do Web App, defina "Quem pode acessar" como "Qualquer pessoa" (Anyone).'
        : 'Apps Script returned a Google login page. Re-deploy the Web App with "Who has access" set to "Anyone".'
    );
  }

  if (!res.ok) {
    throw new Error(parsed?.error || `Apps Script Webhook HTTP ${res.status}`);
  }
  if (parsed && parsed.ok === false) {
    throw new Error(parsed.error || 'Apps Script returned ok: false');
  }

  return {
    ok: true,
    tabName: parsed?.tabName || safeTab,
    rowsWritten: Number.isFinite(Number(parsed?.rowsWritten))
      ? Number(parsed.rowsWritten)
      : Math.max(0, safeRows.length - 1)
  };
}
