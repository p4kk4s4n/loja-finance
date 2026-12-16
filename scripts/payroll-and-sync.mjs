/**
 * Headless GitHub Actions Daily Cron:
 * 1) Executes Automated Payroll against Firestore with atomic duplicate guard.
 * 2) Optionally mirrors Firestore data back to Google Sheets for archival backup.
 */
import fs from 'node:fs';
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { google } from 'googleapis';
import { doesMemberMatchPayday, computeEffectiveTallyDayMetrics, buildUnifiedSheetsLedgerRows } from '../js/utils.js';
import { syncRowsViaWebhook } from '../js/sheets-webhook.js';

function loadJsonEnv(envName) {
  const val = process.env[envName];
  if (!val) return null;
  return val.trim().startsWith('{') ? JSON.parse(val) : JSON.parse(fs.readFileSync(val, 'utf8'));
}

function getSaoPauloDateInfo() {
  const tz = process.env.PAYROLL_TIMEZONE || 'America/Sao_Paulo';
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(now);

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const isoDate = `${map.year}-${map.month}-${map.day}`;
  const localMidnight = new Date(Number(map.year), Number(map.month) - 1, Number(map.day));
  return { isoDate, localDateObj: localMidnight, nowIso: now.toISOString() };
}

async function runPayroll(db) {
  const { isoDate, localDateObj, nowIso } = getSaoPauloDateInfo();
  const teamSnap = await db.collection('teamMembers').get();
  let logged = 0;

  for (const docSnap of teamSnap.docs) {
    const member = { id: docSnap.id, ...docSnap.data() };
    if (!doesMemberMatchPayday(member, localDateObj)) continue;

    const store = member.storeAssignment || 'All Stores';
    const safeKey = `${isoDate}_${member.id}_${store}`.replace(/[^a-zA-Z0-9_-]/g, '_');
    const runRef = db.collection('payrollRuns').doc(safeKey);
    const existing = await runRef.get();
    if (existing.exists) {
      console.log(`Skipping duplicate payroll for ${member.name} (${isoDate})`);
      continue;
    }

    const batch = db.batch();
    const expRef = db.collection('expenses').doc();
    batch.set(expRef, {
      groupId: `autopay_${safeKey}`,
      timestamp: nowIso,
      date: isoDate,
      store,
      submitter: member.name,
      category: 'Salaries',
      amount: Number(member.salary) || 0,
      paymentMethod: 'Bank Transfer',
      description: `Auto-Pay (${member.payFrequency}): ${member.name}`,
      receiptId: '',
      legacyLink: ''
    });
    batch.set(runRef, {
      date: isoDate,
      memberId: member.id,
      memberName: member.name,
      expenseId: expRef.id,
      createdAt: nowIso
    });
    await batch.commit();
    logged++;
  }

  console.log(`Automated Payroll complete for ${isoDate}: ${logged} entry/entries logged.`);
}

async function syncToGoogleSheets(db) {
  const aiDoc = await db.collection('config').doc('ai').get();
  const aiCfg = aiDoc.exists ? aiDoc.data() : {};
  const spreadsheetId = process.env.SPREADSHEET_ID || aiCfg.spreadsheetId || '';
  const sheetsWebhookUrl = (process.env.SHEETS_WEBHOOK_URL || aiCfg.sheetsWebhookUrl || '').trim();
  const tabName = (aiCfg.sheetsTabName || 'LojaFinance_Data').toString().trim() || 'LojaFinance_Data';
  const storeFilter = (aiCfg.sheetsStoreFilter || 'All Stores').toString().trim() || 'All Stores';
  const gsCred = loadJsonEnv('GOOGLE_SHEETS_CREDENTIALS') || loadJsonEnv('FIREBASE_SERVICE_ACCOUNT');
  if ((!spreadsheetId || !gsCred) && !sheetsWebhookUrl) {
    console.log('Google Sheets sync skipped (no Service Account / Spreadsheet ID or Webhook URL configured).');
    return;
  }

  const [subsSnap, expSnap, tallySnap] = await Promise.all([
    db.collection('dailySubmissions').orderBy('date', 'asc').get(),
    db.collection('expenses').orderBy('date', 'asc').get(),
    db.collection('tallyDays').orderBy('date', 'asc').get()
  ]);

  const submissions = subsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const expenses = expSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const tallyDays = tallySnap.docs.map((d) => ({ id: d.id, ...d.data() }));

  // Backfill any historical tallyDays missing category/plate/salgados breakdown (v2)
  for (const td of tallyDays) {
    if ((Number(td.total) > 0 || td.hasSummaryLines) && Number(td.breakdownVersion || 0) < 2) {
      const linesSnap = await db.collection('tallyDays').doc(td.id).collection('lines').get();
      const lines = linesSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const m = computeEffectiveTallyDayMetrics(lines);
      const patch = {
        total: m.total,
        itemCount: m.itemCount,
        orderCount: m.orderCount,
        cardPixTotal: m.cardPixTotal,
        plates27Qty: m.plates27Qty,
        plates22Qty: m.plates22Qty,
        comidaTotal: m.comidaTotal,
        salgadosTotal: m.salgadosTotal,
        drinksTotal: m.drinksTotal,
        docesTotal: m.docesTotal,
        otherTotal: m.otherTotal,
        itemizedTotal: m.itemizedTotal,
        summaryTotal: m.summaryTotal,
        hasSummaryLines: m.hasSummaryLines,
        effectiveSource: m.effectiveSource,
        breakdownVersion: 2
      };
      Object.assign(td, patch);
      await db.collection('tallyDays').doc(td.id).set(patch, { merge: true });
    }
  }

  const values = buildUnifiedSheetsLedgerRows({
    submissions,
    expenses,
    tallyDays,
    storeFilter
  });

  if (spreadsheetId && gsCred) {
    try {
      const auth = new google.auth.GoogleAuth({
        credentials: gsCred,
        scopes: ['https://www.googleapis.com/auth/spreadsheets']
      });
      const sheets = google.sheets({ version: 'v4', auth });

      // Auto-create target tab if missing (never touches existing tabs)
      const meta = await sheets.spreadsheets.get({
        spreadsheetId,
        fields: 'sheets.properties.title'
      });
      const exists = (meta.data.sheets || []).some((s) => s?.properties?.title === tabName);
      if (!exists) {
        await sheets.spreadsheets.batchUpdate({
          spreadsheetId,
          requestBody: {
            requests: [{ addSheet: { properties: { title: tabName } } }]
          }
        });
      }

      const safeTab = `'${tabName.replace(/'/g, "''")}'`;
      const range = `${safeTab}!A:T`;
      await sheets.spreadsheets.values.clear({ spreadsheetId, range });
      await sheets.spreadsheets.values.update({
        spreadsheetId,
        range,
        valueInputOption: 'USER_ENTERED',
        requestBody: { values }
      });

      console.log(`Google Sheets sync complete (Service Account): tab "${tabName}" (${values.length - 1} rows, store="${storeFilter}").`);
      return;
    } catch (err) {
      if (!sheetsWebhookUrl) throw err;
      console.warn(`Service Account Sheets sync failed (${err.message}); falling back to Apps Script Webhook...`);
    }
  }

  if (sheetsWebhookUrl) {
    const res = await syncRowsViaWebhook(sheetsWebhookUrl, tabName, values, { spreadsheetId });
    console.log(`Google Sheets sync complete (Webhook): tab "${res.tabName}" (${res.rowsWritten} rows, store="${storeFilter}").`);
  }
}

async function main() {
  const fbCred = loadJsonEnv('FIREBASE_SERVICE_ACCOUNT');
  if (!fbCred) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT environment variable is required.');
  }
  initializeApp({ credential: cert(fbCred) });
  const db = getFirestore();

  await runPayroll(db);
  await syncToGoogleSheets(db);
}

main().catch((err) => {
  console.error('Cron failed:', err);
  process.exit(1);
});
