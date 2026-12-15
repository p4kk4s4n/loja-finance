// Pure Google Apps Script Webhook + OAuth Client ID validation helpers (Node & Browser safe)

export const APPS_SCRIPT_WEBHOOK_SNIPPET = `function doPost(e) {
  try {
    var payload = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var tabName = String(payload.tabName || 'LojaFinance_Data').trim() || 'LojaFinance_Data';
    var rows = Array.isArray(payload.rows) ? payload.rows : [];
    var ssId = String(payload.spreadsheetId || '').trim();
    var ss = ssId ? SpreadsheetApp.openById(ssId) : SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) throw new Error('No target spreadsheet found. Pass spreadsheetId or bind script to a Sheet.');
    var sheet = ss.getSheetByName(tabName) || ss.insertSheet(tabName);
    sheet.clearContents();
    if (rows.length > 0 && rows[0].length > 0) {
      sheet.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
    }
    return ContentService
      .createTextOutput(JSON.stringify({
        ok: true,
        spreadsheetName: ss.getName(),
        tabName: tabName,
        rowsWritten: Math.max(0, rows.length - 1)
      }))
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
  if (/script\.google\.com\/.*\/(?:projects\/|edit(?:[?#]|$))/i.test(url)) {
    return {
      ok: false,
      error: pt
        ? 'Você colou a URL do editor (/edit). No Apps Script clique em Implantar → Gerenciar implantações e copie a URL do Web App terminada em /exec.'
        : 'You pasted the Apps Script editor URL (/edit). Click Deploy → Manage deployments and copy the Web App URL ending in /exec.'
    };
  }
  if (/^https:\/\/script\.google\.com\/.*\/dev(?:[?#]|$)/i.test(url)) {
    return {
      ok: false,
      error: pt
        ? 'A URL terminada em /dev é apenas de teste. Clique em Implantar → Gerenciar implantações e copie a URL finalizada em /exec.'
        : 'URLs ending in /dev only work for logged-in testing. Copy the deployed Web App /exec URL instead.'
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
  const clientId = String(rawClientId || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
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

function formatWebhookNetworkError(err, lang = 'en') {
  const pt = lang === 'pt';
  if (err?.name === 'AbortError') {
    return pt
      ? 'Tempo esgotado ao conectar no Apps Script Webhook.'
      : 'Timed out waiting for the Apps Script Webhook.';
  }
  const msg = String(err?.message || err || 'Network error');
  if (/failed to fetch|networkerror|load failed/i.test(msg)) {
    return pt
      ? 'Bloqueado pelo Google (sem cabeçalho CORS — geralmente 404 ou tela de erro/login). Verifique: 1) Após colar o código no Apps Script, clique em Implantar → Gerenciar implantações → Editar → Versão: Nova versão → Implantar. 2) Defina "Quem pode acessar" = "Qualquer pessoa". 3) Abra a URL /exec em aba anônima para ver o erro exato.'
      : 'Google blocked or returned an error page (no CORS headers). Check: 1) After pasting code into Apps Script, click Deploy → Manage deployments → Edit → Version: New version → Deploy. 2) Set "Who has access" to "Anyone". 3) Click Open URL to inspect Google\'s raw error page.';
  }
  return msg;
}

export async function testAppsScriptWebhook(
  webhookUrl,
  { fetchImpl = fetch, timeoutMs = 15000, lang = 'en' } = {}
) {
  const pt = lang === 'pt';
  const check = validateAppsScriptWebhookUrl(webhookUrl, lang);
  if (!check.ok) return { ok: false, latencyMs: 0, error: check.error, url: String(webhookUrl || '').trim() };

  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res;
  try {
    res = await fetchImpl(check.url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal
    });
  } catch (err) {
    const latencyMs = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0));
    return { ok: false, latencyMs, error: formatWebhookNetworkError(err, lang), url: check.url };
  } finally {
    clearTimeout(timer);
  }

  const latencyMs = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0));
  const rawText = await res.text();
  let parsed = null;
  try {
    parsed = rawText ? JSON.parse(rawText) : null;
  } catch (_) {
    parsed = null;
  }

  if (!parsed && /accounts\.google\.com|<html/i.test(rawText)) {
    return {
      ok: false,
      latencyMs,
      url: check.url,
      error: pt
        ? 'O Apps Script retornou HTML/login do Google. Reimplante como "Nova versão" com acesso "Qualquer pessoa" (Anyone) e verifique doGet().'
        : 'Apps Script returned Google HTML/login instead of JSON. Re-deploy a "New version" with "Who has access: Anyone" and make sure doGet() is present.'
    };
  }

  if (!res.ok || (parsed && parsed.ok === false)) {
    return {
      ok: false,
      latencyMs,
      url: check.url,
      error: parsed?.error || `Apps Script HTTP ${res.status}`
    };
  }

  return {
    ok: true,
    latencyMs,
    url: check.url,
    service: parsed?.service || 'Loja Finance Sheets Webhook'
  };
}

export async function syncRowsViaWebhook(
  webhookUrl,
  tabName,
  rows,
  { spreadsheetId = '', fetchImpl = fetch, timeoutMs = 30000, lang = 'en' } = {}
) {
  const check = validateAppsScriptWebhookUrl(webhookUrl, lang);
  if (!check.ok) throw new Error(check.error);

  const safeTab = String(tabName || 'LojaFinance_Data').trim() || 'LojaFinance_Data';
  const safeRows = Array.isArray(rows) ? rows : [];
  const safeSpreadsheetId = String(spreadsheetId || '').trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res;
  try {
    // Use text/plain to avoid a CORS OPTIONS preflight that Google Apps Script drops
    res = await fetchImpl(check.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ spreadsheetId: safeSpreadsheetId, tabName: safeTab, rows: safeRows }),
      redirect: 'follow',
      signal: controller.signal
    });
  } catch (err) {
    throw new Error(formatWebhookNetworkError(err, lang));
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
    spreadsheetName: parsed?.spreadsheetName || '',
    tabName: parsed?.tabName || safeTab,
    rowsWritten: Number.isFinite(Number(parsed?.rowsWritten))
      ? Number(parsed.rowsWritten)
      : Math.max(0, safeRows.length - 1)
  };
}
