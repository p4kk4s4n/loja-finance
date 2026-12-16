import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatCurrency,
  parseFlexibleNumber,
  getSignedSubmissionAmount,
  stripRoleSuffix,
  formatMemberNameWithRole,
  computePartnerEquityValidation,
  doesMemberMatchPayday,
  groupExpenseDocs,
  normalizeUserRole,
  getEffectiveStoreFilter,
  getScopedLedgerData,
  resolveScanCode,
  getEffectiveDaySales,
  computeTallyLinesSummary,
  reconcileLedgerRevenue,
  createOpenOrder,
  addItemToOpenOrders,
  removeOpenOrderById,
  computeOpenOrderTotal,
  formatCnpj,
  isValidCnpj,
  findOrphanedStoreNames,
  normalizeSocialUrl,
  buildWhatsAppLink,
  computeTallyBreakdown,
  buildPastComandaSummaryLines,
  computeEffectiveTallyDayMetrics,
  sanitizeSheetCell,
  buildUnifiedSheetsLedgerRows
} from '../js/utils.js';
import {
  parseMachineReceiptText,
  parseZReportText,
  parseExpenseReceiptText
} from '../js/offline-ocr.js';
import {
  APPS_SCRIPT_WEBHOOK_SNIPPET,
  validateAppsScriptWebhookUrl,
  validateGoogleOAuthClientId,
  testAppsScriptWebhook,
  syncRowsViaWebhook
} from '../js/sheets-webhook.js';
import { isNewerVersion, detectGithubRepoFromUrl } from '../js/updater.js';
import {
  computeEan13CheckDigit,
  isValidEan13,
  generateInStoreEan13,
  encodeEan13Bits,
  encodeCode128BBits,
  renderBarcodeSvg
} from '../js/barcode-svg.js';

test('parseFlexibleNumber handles pt-BR and US decimal formats', () => {
  assert.equal(parseFlexibleNumber('2.345,67'), 2345.67);
  assert.equal(parseFlexibleNumber('2,345.67'), 2345.67);
  assert.equal(parseFlexibleNumber('2,345'), 2345);
  assert.equal(parseFlexibleNumber('1,000,000'), 1000000);
  assert.equal(parseFlexibleNumber('1.000.000'), 1000000);
  assert.equal(parseFlexibleNumber('R$ 150,50'), 150.5);
  assert.equal(parseFlexibleNumber(42.5), 42.5);
});

test('getSignedSubmissionAmount handles Cash Out and Fee negatively', () => {
  assert.equal(getSignedSubmissionAmount('Stone', '1.200,50'), 1200.5);
  assert.equal(getSignedSubmissionAmount('Cash In', 300), 300);
  assert.equal(getSignedSubmissionAmount('Cash Out', 75), -75);
  assert.equal(getSignedSubmissionAmount('Fee', '12,30'), -12.3);
});

test('stripRoleSuffix and formatMemberNameWithRole preserve role tags cleanly', () => {
  assert.equal(stripRoleSuffix('Thais (Partner)'), 'Thais');
  assert.equal(stripRoleSuffix('Leiliane (Sócio)'), 'Leiliane');
  assert.equal(formatMemberNameWithRole('Thais (Sócio)', 'Partner'), 'Thais (Partner)');
  assert.equal(formatMemberNameWithRole('Joseph', 'Admin'), 'Joseph (Admin)');
});

test('computePartnerEquityValidation requires 100% split per business', () => {
  const businesses = [{ name: 'Porteira Velho' }, { name: 'Sua Loja' }];
  const validRoster = [
    { name: 'Thais (Partner)', role: 'Partner', equity: { 'Porteira Velho': 0.45, 'Sua Loja': 0.45 } },
    { name: 'Leiliane (Partner)', role: 'Partner', equity: { 'Porteira Velho': 0.45 } },
    { name: 'Bruna (Partner)', role: 'Partner', equity: { 'Sua Loja': 0.5 } },
    { name: 'Dizimo (Partner)', role: 'Partner', equity: { 'Porteira Velho': 0.1, 'Sua Loja': 0.05 } }
  ];
  assert.equal(computePartnerEquityValidation(validRoster, businesses).valid, true);

  const invalidRoster = [
    { name: 'Thais (Partner)', role: 'Partner', equity: { 'Porteira Velho': 0.5, 'Sua Loja': 0.5 } }
  ];
  const res = computePartnerEquityValidation(invalidRoster, businesses);
  assert.equal(res.valid, false);
  assert.equal(res.invalidBizName, 'Porteira Velho');
  assert.equal(res.invalidBizTotal, 50);
});

test('doesMemberMatchPayday evaluates Daily, Weekly, and Monthly schedules', () => {
  const friday = new Date(2026, 10, 13); // 2026-11-13 is Friday (getDay() === 5)
  const firstOfMonth = new Date(2026, 10, 1);

  assert.equal(doesMemberMatchPayday({ salary: 100, payFrequency: 'Daily' }, friday), true);
  assert.equal(doesMemberMatchPayday({ salary: 500, payFrequency: 'Weekly', payDay: 5 }, friday), true);
  assert.equal(doesMemberMatchPayday({ salary: 500, payFrequency: 'Weekly', payDay: 1 }, friday), false);
  assert.equal(doesMemberMatchPayday({ salary: 2000, payFrequency: 'Monthly', payDay: 1 }, firstOfMonth), true);
  assert.equal(doesMemberMatchPayday({ salary: 0, payFrequency: 'Daily' }, friday), false);
});

test('isNewerVersion and detectGithubRepoFromUrl parse GitHub Releases and Pages URLs', () => {
  assert.equal(isNewerVersion('v2.1.0', '2.0.0'), true);
  assert.equal(isNewerVersion('v.2.1.0', '2.0.0'), true);
  assert.equal(isNewerVersion('2.0.1', '2.0.0'), true);
  assert.equal(isNewerVersion('2.0.0', '2.0.0'), false);
  assert.equal(isNewerVersion('1.9.9', '2.0.0'), false);
  assert.equal(detectGithubRepoFromUrl('alice.github.io', '/Loja_Finance/'), 'alice/Loja_Finance');
});

test('groupExpenseDocs aggregates multi-line items sharing a groupId', () => {
  const grouped = groupExpenseDocs([
    { id: '1', groupId: 'g1', date: '2026-11-10', store: 'Sua Loja', submitter: 'Thais', category: 'Supplies', amount: 50, paymentMethod: 'Card', description: 'Paper', timestamp: '2026-11-10T10:00:00Z' },
    { id: '2', groupId: 'g1', date: '2026-11-10', store: 'Sua Loja', submitter: 'Thais', category: 'Marketing', amount: 120, paymentMethod: 'Card', description: 'Flyers', timestamp: '2026-11-10T10:00:00Z' }
  ]);
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].amount, 170);
  assert.equal(grouped[0].category, 'Supplies, Marketing');
  assert.equal(grouped[0].description, 'Paper | Flyers');
});

test('normalizeUserRole and getEffectiveStoreFilter enforce role and store assignments', () => {
  assert.equal(normalizeUserRole('Administrador'), 'admin');
  assert.equal(normalizeUserRole('Admin'), 'admin');
  assert.equal(normalizeUserRole('Sócio'), 'partner');
  assert.equal(normalizeUserRole('Partner'), 'partner');
  assert.equal(normalizeUserRole('Funcionário'), 'employee');
  assert.equal(normalizeUserRole(''), 'employee');

  assert.equal(getEffectiveStoreFilter({ storeAssignment: 'Porteira Velho' }, 'All Stores'), 'Porteira Velho');
  assert.equal(getEffectiveStoreFilter({ storeAssignment: 'Porteira Velho' }, 'Sua Loja'), 'Porteira Velho');
  assert.equal(getEffectiveStoreFilter({ storeAssignment: 'All Stores' }, 'Sua Loja'), 'Sua Loja');
  assert.equal(getEffectiveStoreFilter({ storeAssignment: 'All Stores' }, 'All Stores'), 'All Stores');
});

test('getScopedLedgerData locks Funcionário to self and single-store Sócio to assigned store', () => {
  const businesses = [{ name: 'Porteira Velho' }, { name: 'Sua Loja' }];
  const teamRoster = [
    { name: 'Thais (Partner)', role: 'Partner', storeAssignment: 'All Stores', equity: { 'Porteira Velho': 0.45, 'Sua Loja': 0.45 } },
    { name: 'Leiliane (Partner)', role: 'Sócio', storeAssignment: 'Porteira Velho', equity: { 'Porteira Velho': 0.45 } },
    { name: 'Bruna (Partner)', role: 'Partner', storeAssignment: 'Sua Loja', equity: { 'Sua Loja': 0.5 } },
    { name: 'Sonya (Employee)', role: 'Employee', storeAssignment: 'Porteira Velho', equity: {} }
  ];
  const rawSubmissions = [
    { id: 's1', store: 'Porteira Velho', submitter: 'Sonya (Employee)', amount: 100 },
    { id: 's2', store: 'Porteira Velho', submitter: 'Leiliane (Partner)', amount: 250 },
    { id: 's3', store: 'Sua Loja', submitter: 'Bruna (Partner)', amount: 400 }
  ];
  const groupedExpenses = [
    { id: 'e1', store: 'Porteira Velho', submitter: 'Sonya', amount: 20 },
    { id: 'e2', store: 'Porteira Velho', submitter: 'Leiliane', amount: 50 },
    { id: 'e3', store: 'Sua Loja', submitter: 'Bruna', amount: 80 }
  ];

  const empScope = getScopedLedgerData({
    rawSubmissions,
    groupedExpenses,
    teamRoster,
    businesses,
    currentUser: { name: 'Sonya (Employee)', role: 'Funcionário', storeAssignment: 'Porteira Velho' },
    selectedStore: 'All Stores'
  });
  assert.equal(empScope.roleKind, 'employee');
  assert.equal(empScope.effectiveStore, 'Porteira Velho');
  assert.deepEqual(empScope.scopedSubmissions.map((r) => r.id), ['s1']);
  assert.deepEqual(empScope.scopedExpenses.map((r) => r.id), ['e1']);
  assert.equal(empScope.visibleBusinesses.length, 0);
  assert.equal(empScope.visiblePartners.length, 0);

  const lockedPartnerScope = getScopedLedgerData({
    rawSubmissions,
    groupedExpenses,
    teamRoster,
    businesses,
    currentUser: { name: 'Leiliane (Partner)', role: 'Sócio', storeAssignment: 'Porteira Velho' },
    selectedStore: 'Sua Loja'
  });
  assert.equal(lockedPartnerScope.roleKind, 'partner');
  assert.equal(lockedPartnerScope.effectiveStore, 'Porteira Velho');
  assert.deepEqual(lockedPartnerScope.scopedSubmissions.map((r) => r.id), ['s1', 's2']);
  assert.deepEqual(lockedPartnerScope.scopedExpenses.map((r) => r.id), ['e1', 'e2']);
  assert.deepEqual(lockedPartnerScope.visibleBusinesses.map((b) => b.name), ['Porteira Velho']);
  assert.deepEqual(lockedPartnerScope.visiblePartners.map((p) => p.name), ['Thais (Partner)', 'Leiliane (Partner)']);
  assert.deepEqual(lockedPartnerScope.visiblePartners[0].equity, { 'Porteira Velho': 0.45 });

  const allStoresPartner = getScopedLedgerData({
    rawSubmissions,
    groupedExpenses,
    teamRoster,
    businesses,
    currentUser: { name: 'Thais (Partner)', role: 'Partner', storeAssignment: 'All Stores' },
    selectedStore: 'All Stores'
  });
  assert.equal(allStoresPartner.effectiveStore, 'All Stores');
  assert.equal(allStoresPartner.scopedSubmissions.length, 3);
  assert.equal(allStoresPartner.visibleBusinesses.length, 2);
  assert.equal(allStoresPartner.visiblePartners.length, 3);
});

test('formatCurrency formats Brazilian Real (R$) consistently', () => {
  const pos = formatCurrency(1234.5).replace(/\u00a0/g, ' ');
  const neg = formatCurrency(-50).replace(/\u00a0/g, ' ');
  assert.equal(pos, 'R$ 1.234,50');
  assert.equal(neg, '-R$ 50,00');
});

test('getEffectiveDaySales reconciles tally and manual totals using max and unitemized diff', () => {
  const manualHigher = getEffectiveDaySales(1000, 800);
  assert.equal(manualHigher.reported, 1000);
  assert.equal(manualHigher.unitemized, 200);
  assert.equal(manualHigher.source, 'mixed');

  const tallyHigher = getEffectiveDaySales(650, 800);
  assert.equal(tallyHigher.reported, 800);
  assert.equal(tallyHigher.unitemized, 0);
  assert.equal(tallyHigher.source, 'tally');

  const onlyManual = getEffectiveDaySales(420, 0);
  assert.equal(onlyManual.reported, 420);
  assert.equal(onlyManual.unitemized, 0);
  assert.equal(onlyManual.source, 'manual');

  const onlyTally = getEffectiveDaySales(0, 310);
  assert.equal(onlyTally.reported, 310);
  assert.equal(onlyTally.unitemized, 0);
  assert.equal(onlyTally.source, 'tally');
});

test('resolveScanCode matches store catalog, strips control chars, ignores archived, handles UPC/EAN zero', () => {
  const items = [
    { id: '1', storeId: 'Porteira Velho', name: 'Heineken 600ml', barcode: '7891234567890', active: true },
    { id: '2', storeId: 'Porteira Velho', name: 'Old Beer', barcode: '111222333444', active: false },
    { id: '3', storeId: 'Sua Loja', name: 'Coca-Cola', barcode: '0123456789012', active: true }
  ];
  assert.equal(resolveScanCode(' 7891234567890\r\n', items, 'Porteira Velho')?.id, '1');
  assert.equal(resolveScanCode('7891234567890', items, 'Sua Loja'), null);
  assert.equal(resolveScanCode('111222333444', items, 'Porteira Velho'), null);
  assert.equal(resolveScanCode('123456789012', items, 'Sua Loja')?.id, '3');
});

test('computeTallyLinesSummary aggregates active lines and excludes voided lines', () => {
  const res = computeTallyLinesSummary([
    { itemId: 'a', name: 'Heineken', price: 15, qty: 2, payment: 'Card', voided: false },
    { itemId: 'a', name: 'Heineken', price: 15, qty: 1, payment: 'PIX', voided: false },
    { itemId: 'b', name: 'Prato Feito', price: 32, qty: 1, payment: 'Cash', voided: false },
    { itemId: 'c', name: 'Soda', price: 8, qty: 3, payment: 'PIX', voided: true }
  ]);
  assert.equal(res.total, 77);
  assert.equal(res.itemCount, 4);
  assert.equal(res.cardPixTotal, 45);
  assert.equal(res.byItem.length, 2);
  assert.equal(res.byItem[0].qty, 3);
});

test('reconcileLedgerRevenue and getScopedLedgerData enforce store/role scoping across tallies', () => {
  const subs = [
    { store: 'Porteira Velho', date: '2026-11-20', entryType: 'Stone', amount: 600 },
    { store: 'Porteira Velho', date: '2026-11-20', entryType: 'Cash In', amount: 400 }
  ];
  const tallies = [
    { storeId: 'Porteira Velho', date: '2026-11-20', total: 800, cardPixTotal: 500 },
    { storeId: 'Sua Loja', date: '2026-11-20', total: 350, cardPixTotal: 200 }
  ];
  const rec = reconcileLedgerRevenue(subs, tallies);
  assert.equal(rec.totalRevenue, 1350);
  assert.equal(rec.dailyBreakdown.length, 2);
  assert.equal(rec.dailyBreakdown[0].unitemized, 200);

  const emp = getScopedLedgerData({
    rawSubmissions: [],
    groupedExpenses: [],
    tallyDays: tallies,
    currentUser: { name: 'Ana', role: 'Employee', storeAssignment: 'Porteira Velho' }
  });
  assert.equal(emp.scopedTallyDays.length, 1);

  const socio = getScopedLedgerData({
    rawSubmissions: [],
    groupedExpenses: [],
    tallyDays: tallies,
    currentUser: { name: 'Leo', role: 'Sócio', storeAssignment: 'Porteira Velho' },
    selectedStore: 'Sua Loja'
  });
  assert.equal(socio.scopedTallyDays.length, 1);
  assert.equal(socio.scopedTallyDays[0].storeId, 'Porteira Velho');
});

test('computeEan13CheckDigit, isValidEan13, and generateInStoreEan13 produce valid collision-free codes', () => {
  assert.equal(computeEan13CheckDigit('789490001151'), '7');
  assert.equal(computeEan13CheckDigit('400638133393'), '1');
  assert.equal(isValidEan13('7894900011517'), true);
  assert.equal(isValidEan13('7894900011518'), false);

  const used = new Set();
  const c1 = generateInStoreEan13('Porteira Velho', used);
  used.add(c1);
  const c2 = generateInStoreEan13('Porteira Velho', used);
  assert.equal(c1.startsWith('20'), true);
  assert.equal(isValidEan13(c1), true);
  assert.equal(isValidEan13(c2), true);
  assert.notEqual(c1, c2);
});

test('encodeEan13Bits, encodeCode128BBits, and renderBarcodeSvg emit valid vector SVG barcodes', () => {
  const eanBits = encodeEan13Bits('7894900011517');
  assert.equal(eanBits.length, 95);
  assert.equal(eanBits.startsWith('101'), true);
  assert.equal(eanBits.slice(45, 50), '01010');
  assert.equal(eanBits.endsWith('101'), true);

  const c128Bits = encodeCode128BBits('PRATO-01');
  assert.equal(c128Bits.length, (1 + 8 + 1) * 11 + 13);
  assert.equal(c128Bits.startsWith('11010010000'), true); // Start B

  const svgEan = renderBarcodeSvg('7894900011517');
  assert.equal(svgEan.includes('<svg ') && svgEan.includes('<rect ') && svgEan.includes('7894900011517'), true);

  const svg128 = renderBarcodeSvg('PRATO-01');
  assert.equal(svg128.includes('<svg ') && svg128.includes('<rect ') && svg128.includes('PRATO-01'), true);
});

test('createOpenOrder, addItemToOpenOrders, removeOpenOrderById manage concurrent table orders', () => {
  const itemA = { id: 'a', name: 'Heineken', price: 15, barcode: '2000000000015', category: 'Cervejas' };
  const itemB = { id: 'b', name: 'Prato Feito', price: 30, barcode: '2000000000022', category: 'Pratos' };

  const first = addItemToOpenOrders([], '', itemA, { tableNumber: 'Mesa 4', createdBy: 'Ana' });
  assert.equal(first.orders.length, 1);
  assert.equal(first.orders[0].tableNumber, 'Mesa 4');
  assert.equal(computeOpenOrderTotal(first.orders[0]), 15);

  const secondEmpty = createOpenOrder({ tableNumber: 'Mesa 7', createdBy: 'Ana' });
  const withTwo = [...first.orders, secondEmpty];
  const afterSecondScan = addItemToOpenOrders(withTwo, secondEmpty.id, itemB);
  assert.equal(afterSecondScan.orders.length, 2);
  assert.equal(afterSecondScan.orders[0].items.length, 1);
  assert.equal(afterSecondScan.orders[1].items.length, 1);
  assert.equal(computeOpenOrderTotal(afterSecondScan.orders[1]), 30);

  const afterRemove = removeOpenOrderById(afterSecondScan.orders, first.orders[0].id);
  assert.equal(afterRemove.orders.length, 1);
  assert.equal(afterRemove.orders[0].tableNumber, 'Mesa 7');
  assert.equal(afterRemove.nextActiveOrderId, secondEmpty.id);
});

test('formatCnpj, isValidCnpj, and findOrphanedStoreNames validate CNPJ and detect legacy stores', () => {
  assert.equal(formatCnpj('11222333000181'), '11.222.333/0001-81');
  assert.equal(isValidCnpj('11.222.333/0001-81'), true);
  assert.equal(isValidCnpj('11.222.333/0001-82'), false);
  const orphans = findOrphanedStoreNames({
    businesses: [{ name: 'SL Utilidades' }],
    menuItems: [{ storeId: 'Sua Loja' }, { storeId: 'SL Utilidades' }],
    tallyDays: [{ storeId: 'Sua Loja', date: '2026-11-28' }]
  });
  assert.deepEqual(orphans, ['Sua Loja']);
});

test('normalizeSocialUrl and buildWhatsAppLink normalize handles and BR WhatsApp numbers', () => {
  assert.equal(normalizeSocialUrl('instagram', '@loja'), 'https://instagram.com/loja');
  assert.equal(normalizeSocialUrl('instagram', 'https://instagram.com/minhaloja'), 'https://instagram.com/minhaloja');
  assert.equal(normalizeSocialUrl('facebook', 'minhapagina'), 'https://facebook.com/minhapagina');
  assert.equal(normalizeSocialUrl('website', 'loja.com.br'), 'https://loja.com.br');
  assert.equal(normalizeSocialUrl('instagram', '   '), '');
  assert.equal(buildWhatsAppLink('(11) 98765-4321'), 'https://wa.me/5511987654321');
  assert.equal(buildWhatsAppLink('+55 11 98765-4321'), 'https://wa.me/5511987654321');
  assert.equal(buildWhatsAppLink('12345'), '');
});

test('computeTallyBreakdown separates Salgados from Food and counts R$27/R$22 plates', () => {
  const bd = computeTallyBreakdown([
    { name: 'Prato de Bife', category: 'Comida', price: 27, qty: 2, voided: false },
    { name: 'Prato de Frango', category: 'Comida', price: 22, qty: 3, voided: false },
    { name: 'Pastel', category: 'Comida', price: 10, qty: 1, voided: false },
    { name: 'Coxinha Especial', category: 'Salgados', price: 27, qty: 1, voided: false },
    { name: 'Heineken 600ml', category: 'Cervejas', price: 15, qty: 2, voided: false },
    { name: 'Coca-Cola', category: 'Bebidas', price: 8, qty: 1, voided: false },
    { name: 'Cachaça', category: 'Pinga', price: 6, qty: 2, voided: false },
    { name: 'Brigadeiro', category: 'Doces', price: 5, qty: 4, voided: false },
    { name: 'Red Bull', category: 'Energéticas', price: 14, qty: 1, voided: false },
    { name: 'Prato Estornado', category: 'Comida', price: 27, qty: 5, voided: true }
  ]);
  assert.equal(bd.plates27Qty, 2);
  assert.equal(bd.plates22Qty, 3);
  assert.equal(bd.comidaTotal, 120); // 54 + 66 (excludes Pastel/Salgados)
  assert.equal(bd.salgadosTotal, 37); // 10 + 27 (never increments R$27 plate count)
  assert.equal(bd.drinksTotal, 50); // 30 + 8 + 12
  assert.equal(bd.docesTotal, 20);
  assert.equal(bd.otherTotal, 14);
});

test('buildPastComandaSummaryLines & computeEffectiveTallyDayMetrics enforce visibility-only unless summary > itemized', () => {
  const summaryLines = buildPastComandaSummaryLines({
    plates22Qty: 2,
    plates27Qty: 3,
    salgadosTotal: 27,
    drinksTotal: 50,
    docesTotal: 15,
    otherTotal: 10
  });
  // Total = 44 + 81 + 27 + 50 + 15 + 10 = 227
  const summaryOnly = computeEffectiveTallyDayMetrics(summaryLines);
  assert.equal(summaryOnly.effectiveSource, 'summary');
  assert.equal(summaryOnly.total, 227);
  assert.equal(summaryOnly.plates22Qty, 2);
  assert.equal(summaryOnly.plates27Qty, 3); // R$27 Salgados never increments plate count
  assert.equal(summaryOnly.comidaTotal, 125);
  assert.equal(summaryOnly.salgadosTotal, 27);
  assert.equal(summaryOnly.drinksTotal, 50);
  assert.equal(summaryOnly.docesTotal, 15);
  assert.equal(summaryOnly.otherTotal, 10);

  const smallerSummary = buildPastComandaSummaryLines({ plates22Qty: 2, drinksTotal: 30 }); // 74
  const largerItemized = [
    { itemId: 'p1', orderId: 'o1', name: 'Prato de Bife', category: 'Comida', price: 27, qty: 4 }, // 108
    { itemId: 's1', orderId: 'o1', name: 'Coxinha', category: 'Salgados', price: 12, qty: 1 } // 12 -> total 120
  ];
  const keptItemized = computeEffectiveTallyDayMetrics([...largerItemized, ...smallerSummary]);
  assert.equal(keptItemized.effectiveSource, 'itemized');
  assert.equal(keptItemized.total, 120);
  assert.equal(keptItemized.summaryTotal, 74);
  assert.equal(keptItemized.itemizedTotal, 120);
  assert.equal(keptItemized.plates27Qty, 4);
  assert.equal(keptItemized.salgadosTotal, 12);

  const overridesItemized = computeEffectiveTallyDayMetrics([...largerItemized, ...summaryLines]);
  assert.equal(overridesItemized.effectiveSource, 'summary');
  assert.equal(overridesItemized.total, 227);
  assert.equal(overridesItemized.itemizedTotal, 120);
  assert.equal(overridesItemized.summaryTotal, 227);
});

test('sanitizeSheetCell escapes leading formula characters and preserves numbers', () => {
  assert.equal(sanitizeSheetCell('=SUM(A1)'), "'=SUM(A1)");
  assert.equal(sanitizeSheetCell('+123'), "'+123");
  assert.equal(sanitizeSheetCell('-note'), "'-note");
  assert.equal(sanitizeSheetCell('@cmd'), "'@cmd");
  assert.equal(sanitizeSheetCell(42.5), 42.5);
  assert.equal(sanitizeSheetCell('Normal note'), 'Normal note');
});

test('buildUnifiedSheetsLedgerRows emits consolidated daily Sales + grouped Expense rows with zero double-counting', () => {
  const rows = buildUnifiedSheetsLedgerRows({
    submissions: [
      { date: '2026-12-01', store: 'Porteira Velha', submitter: 'Ana (Employee)', entryType: 'Stone', amount: 420, notes: 'Morning', timestamp: '2026-12-01T14:00Z' },
      { date: '2026-12-01', store: 'Porteira Velha', submitter: 'Ana (Employee)', entryType: 'PagBank', amount: 150, notes: 'Terminal 2', timestamp: '2026-12-01T18:00Z' },
      { date: '2026-12-01', store: 'Porteira Velha', submitter: 'Ana (Employee)', entryType: 'PIX Direct', amount: 60, notes: '', timestamp: '2026-12-01T19:00Z' },
      { date: '2026-12-01', store: 'Porteira Velha', submitter: 'Ana (Employee)', entryType: 'Fee', amount: 10, notes: '', timestamp: '2026-12-01T21:00Z' },
      { date: '2026-12-01', store: 'Porteira Velha', submitter: 'Ana (Employee)', entryType: 'Cash In', amount: 300, notes: 'Cash', timestamp: '2026-12-01T22:01Z' },
      { date: '2026-12-01', store: 'Porteira Velha', submitter: 'Ana (Employee)', entryType: 'Cash Out', amount: 20, notes: '', timestamp: '2026-12-01T22:02Z' },
      { date: '2026-12-02', store: 'Porteira Velha', submitter: 'Ana (Employee)', entryType: 'Stone', amount: 400, notes: 'Terminal', timestamp: '2026-12-02T22:00Z' }
    ],
    tallyDays: [
      { storeId: 'Porteira Velha', date: '2026-12-01', total: 850, plates27Qty: 12, plates22Qty: 8, comidaTotal: 450, salgadosTotal: 50, drinksTotal: 260, docesTotal: 40, otherTotal: 50 },
      { storeId: 'Porteira Velha', date: '2026-12-02', total: 540, plates27Qty: 10, plates22Qty: 5, comidaTotal: 340, salgadosTotal: 40, drinksTotal: 120, docesTotal: 20, otherTotal: 20 },
      { storeId: 'SL Utilidades', date: '2026-12-02', total: 100, plates27Qty: 0, plates22Qty: 0, comidaTotal: 0, salgadosTotal: 0, drinksTotal: 0, docesTotal: 0, otherTotal: 100 }
    ],
    expenses: [
      { groupId: 'rcpt-1', date: '2026-12-01', store: 'Porteira Velha', submitter: 'Boss (Admin)', category: 'Supplies', amount: 65, paymentMethod: 'Cash', description: 'Tomate', timestamp: '2026-12-01T15:00Z' },
      { groupId: 'rcpt-1', date: '2026-12-01', store: 'Porteira Velha', submitter: 'Boss (Admin)', category: 'Supplies', amount: 35, paymentMethod: 'Cash', description: 'Cebola', timestamp: '2026-12-01T15:00Z' },
      { groupId: 'sal-1', date: '2026-12-01', store: 'Porteira Velha', submitter: 'Boss (Admin)', category: 'Salaries', amount: 150, paymentMethod: 'PIX', employeeName: 'João', description: '=Payroll', timestamp: '2026-12-01T22:15Z' }
    ],
    storeFilter: 'Porteira Velha'
  });

  // Header (20 cols A:T) + 1 Sale (Dec 1) + 2 Grouped Expenses (Dec 1) + 1 Merged Sale+Tally (Dec 2) = 5 rows
  assert.equal(rows.length, 5);
  assert.equal(rows[0].length, 20);
  assert.equal(rows[0][0], 'Date');
  assert.equal(rows[0][4], 'Signed Amount (R$)');
  assert.equal(rows[0][5], 'Machines / Digital (R$)');
  assert.equal(rows[0][6], 'Cash Net (R$)');
  assert.equal(rows[0][8], 'R$27 Plates (Qty)');
  assert.equal(rows[0][11], 'Salgados (R$)');

  const dataRows = rows.slice(1);
  const netProfitSum = dataRows.reduce((s, r) => s + Number(r[4] || 0), 0);
  // Day 1 rev max(620+280=900, 850)=900; Day 2 rev max(400,540)=540; Exp=100+150=250 -> Net = 1190
  assert.equal(netProfitSum, 1190);

  // Day 1 single Sale row sums machines/PIX-fee = 420+150+60-10 = 620 and cash net = 300-20 = 280
  assert.equal(dataRows[0][2], 'Sale');
  assert.equal(dataRows[0][4], 900);
  assert.equal(dataRows[0][5], 620);
  assert.equal(dataRows[0][6], 280);
  assert.equal(dataRows[0][7], 850);
  assert.equal(dataRows[0][8], 12);
  assert.equal(dataRows[0][10], 450);
  assert.equal(dataRows[0][11], 50); // Salgados (R$)
  assert.equal(dataRows[0][14], 100); // Remainder = 900 - 450 - 50 - 260 - 40
  assert.equal(dataRows[0][15], 'Digital + Cash');

  // Day 1 grouped scanned receipt (65 + 35 = 100) collapses into 1 Expense row
  assert.equal(dataRows[1][2], 'Expense');
  assert.equal(dataRows[1][4], -100);
  assert.equal(dataRows[1][5], '');
  assert.equal(dataRows[1][18], 'Tomate | Cebola');

  // Day 1 salary row preserves employee and sanitizes leading '=' formula
  assert.equal(dataRows[2][2], 'Expense');
  assert.equal(dataRows[2][4], -150);
  assert.equal(dataRows[2][16], 'João');
  assert.equal(dataRows[2][18], "'=Payroll");

  // Day 2 merges manual Sale (400) + Order Tally (540) into 1 single Sale row (no extra Tally Surplus row)
  assert.equal(dataRows[3][2], 'Sale');
  assert.equal(dataRows[3][4], 540);
  assert.equal(dataRows[3][5], 400);
  assert.equal(dataRows[3][6], 0);
  assert.equal(dataRows[3][7], 540);
  assert.match(dataRows[3][18], /\+140\.00/);
});

test('negative custom Misc discounts subtract accurately across orders, tally summaries, and Sheets', () => {
  const discountedOrder = {
    id: 'ord-disc',
    items: [
      { itemId: 'p1', name: 'Prato de Bife', category: 'Comida', price: 27, qty: 1 },
      { itemId: 'misc_disc', name: 'Desconto', category: 'Outro', price: -5, qty: 1 }
    ]
  };
  assert.equal(computeOpenOrderTotal(discountedOrder), 22);

  const summary = computeTallyLinesSummary(discountedOrder.items);
  assert.equal(summary.total, 22);
  assert.equal(summary.itemCount, 2);

  const bd = computeTallyBreakdown(discountedOrder.items);
  assert.equal(bd.comidaTotal, 27);
  assert.equal(bd.otherTotal, -5);

  const rows = buildUnifiedSheetsLedgerRows({
    submissions: [],
    expenses: [],
    tallyDays: [
      { storeId: 'Store 1', date: '2026-12-09', total: 22, plates27Qty: 1, plates22Qty: 0, comidaTotal: 27, drinksTotal: 0, docesTotal: 0, otherTotal: -5 }
    ],
    storeFilter: 'Store 1'
  });
  // Food (27) + Remainder (-5) === Reported (22)
  assert.equal(rows[1][10], 27);
  assert.equal(rows[1][14], -5);
  assert.equal(rows[1][4], 22);
});

test('parseMachineReceiptText extracts total and fee from Brazilian POS slips and PIX screenshots', () => {
  const posSlip = [
    'STONE PAGAMENTOS S.A.',
    'COMPROVANTE DE FECHAMENTO',
    'CREDITO A VISTA   R$ 120,00',
    'DEBITO            R$  65,40',
    'VALOR TOTAL       R$ 185,40',
    'TAXA MDR           R$   3,20'
  ].join('\n');
  const posParsed = parseMachineReceiptText(posSlip);
  assert.equal(posParsed.total, 185.4);
  assert.equal(posParsed.fee, 3.2);

  const pixScreenshot = [
    'Comprovante de transferencia',
    'Valor recebido',
    'R$ 94,50',
    '10/12/2026 - 14:22'
  ].join('\n');
  const pixParsed = parseMachineReceiptText(pixScreenshot);
  assert.equal(pixParsed.total, 94.5);
  assert.equal(pixParsed.fee, 0);
});

test('parseZReportText maps machine streams, card, pix, cash and fees without PIX/Debit confusion', () => {
  const zText = [
    'FECHAMENTO DE CAIXA / Z-REPORT',
    'Stone: R$ 410,00',
    'Stone PIX: R$ 195,50',
    'PagBank: 220,00',
    'DEBITO R$ 210,00',
    'CREDITO R$ 200,00',
    'PIX R$ 195,50',
    'DINHEIRO EM CAIXA R$ 150,25',
    'TAXAS DESCONTADAS R$ 12,40'
  ].join('\n');
  const parsed = parseZReportText(zText, ['Stone', 'Stone PIX', 'PagBank']);
  assert.equal(parsed.streams['Stone'], 410);
  assert.equal(parsed.streams['Stone PIX'], 195.5);
  assert.equal(parsed.streams['PagBank'], 220);
  assert.equal(parsed.pix, 195.5);
  assert.equal(parsed.cash, 150.25);
  assert.equal(parsed.fee, 12.4);
  assert.equal(parsed.card, 410);
});

test('parseExpenseReceiptText extracts itemized Brazilian NFC-e lines and falls back to total', () => {
  const nfce = [
    'SUPERMERCADO MODELO LTDA',
    '1x COCA COLA 2L 12,50',
    '2x ARROZ TIPO 1 5KG R$ 34,90',
    'SUBTOTAL 47,40',
    'VALOR TOTAL R$ 47,40'
  ].join('\n');
  const items = parseExpenseReceiptText(nfce, ['Food', 'Supplies', 'General']);
  assert.ok(items.length >= 2);
  assert.equal(items[0].amount, 12.5);
  assert.equal(items[1].amount, 34.9);

  const summaryOnly = [
    'POSTO CENTRAL',
    'COMBUSTIVEL DIESEL',
    'VALOR A PAGAR R$ 89,90'
  ].join('\n');
  const fallback = parseExpenseReceiptText(summaryOnly, ['Supplies', 'General']);
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].amount, 89.9);
});

test('validateAppsScriptWebhookUrl validates /exec URLs and rejects spreadsheets, /edit, or /dev URLs', () => {
  assert.match(APPS_SCRIPT_WEBHOOK_SNIPPET, /function doPost\(/);
  assert.match(APPS_SCRIPT_WEBHOOK_SNIPPET, /SpreadsheetApp\.openById/);
  assert.equal(
    validateAppsScriptWebhookUrl('https://script.google.com/macros/s/AKfycbx12345_abc/exec').ok,
    true
  );
  assert.equal(
    validateAppsScriptWebhookUrl('https://script.google.com/a/macros/domain.com/s/AKfycbx12345/exec').ok,
    true
  );

  const editRes = validateAppsScriptWebhookUrl('https://script.google.com/u/0/home/projects/1LaZKI3t5gp/edit');
  assert.equal(editRes.ok, false);
  assert.match(editRes.error, /\/edit|Manage deployments/);

  const devRes = validateAppsScriptWebhookUrl('https://script.google.com/macros/s/AKfycbx123/dev');
  assert.equal(devRes.ok, false);
  assert.match(devRes.error, /\/exec/);

  const sheetRes = validateAppsScriptWebhookUrl('https://docs.google.com/spreadsheets/d/12345/edit');
  assert.equal(sheetRes.ok, false);
  assert.match(sheetRes.error, /script\.google\.com/);

  assert.equal(validateAppsScriptWebhookUrl('').ok, false);
});

test('validateGoogleOAuthClientId strips accidental https:// prefix and rejects service account IDs', () => {
  assert.equal(
    validateGoogleOAuthClientId('123456789012-abc123def456.apps.googleusercontent.com').ok,
    true
  );

  const httpsStripped = validateGoogleOAuthClientId('https://37690286729-abc123.apps.googleusercontent.com/');
  assert.equal(httpsStripped.ok, true);
  assert.equal(httpsStripped.clientId, '37690286729-abc123.apps.googleusercontent.com');

  const svcEmailRes = validateGoogleOAuthClientId('firebase-adminsdk-fbsvc@loja-finance.iam.gserviceaccount.com');
  assert.equal(svcEmailRes.ok, false);
  assert.match(svcEmailRes.error, /401|Service Account/i);

  const numericRes = validateGoogleOAuthClientId('109876543210987654321');
  assert.equal(numericRes.ok, false);
  assert.match(numericRes.error, /apps\.googleusercontent\.com/);
});

test('syncRowsViaWebhook posts spreadsheetId + text/plain JSON payload and handles network/error responses', async () => {
  const url = 'https://script.google.com/macros/s/AKfycbxValidTest/exec';
  let captured = null;
  const okRes = await syncRowsViaWebhook(
    url,
    'LojaFinance_Data',
    [['Date', 'Amount'], ['2026-12-14', 100]],
    {
      spreadsheetId: '1mVDcX1QxpzfG39RZRbd',
      fetchImpl: async (targetUrl, opts) => {
        captured = { targetUrl, opts };
        return new Response(
          JSON.stringify({ ok: true, spreadsheetName: 'My Sheet', tabName: 'LojaFinance_Data', rowsWritten: 1 }),
          { status: 200 }
        );
      }
    }
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.rowsWritten, 1);
  assert.equal(okRes.spreadsheetName, 'My Sheet');
  assert.equal(captured.targetUrl, url);
  assert.equal(captured.opts.headers['Content-Type'], 'text/plain;charset=utf-8');
  assert.deepEqual(JSON.parse(captured.opts.body), {
    spreadsheetId: '1mVDcX1QxpzfG39RZRbd',
    tabName: 'LojaFinance_Data',
    rows: [['Date', 'Amount'], ['2026-12-14', 100]]
  });

  await assert.rejects(
    syncRowsViaWebhook(url, 'LojaFinance_Data', [['Date']], {
      fetchImpl: async () => {
        throw new TypeError('Failed to fetch');
      }
    }),
    /Manage deployments|New version/i
  );

  await assert.rejects(
    syncRowsViaWebhook(url, 'LojaFinance_Data', [['Date']], {
      fetchImpl: async () => new Response('<html><title>Sign in</title>accounts.google.com</html>', { status: 200 })
    }),
    /Anyone/i
  );

  await assert.rejects(
    syncRowsViaWebhook(url, 'LojaFinance_Data', [['Date']], {
      fetchImpl: async () => new Response(JSON.stringify({ ok: false, error: 'Sheet locked' }), { status: 200 })
    }),
    /Sheet locked/
  );
});

test('testAppsScriptWebhook verifies GET healthcheck and diagnoses Failed to fetch', async () => {
  const url = 'https://script.google.com/macros/s/AKfycbxHealth/exec';
  const okRes = await testAppsScriptWebhook(url, {
    fetchImpl: async () =>
      new Response(JSON.stringify({ ok: true, service: 'Loja Finance Sheets Webhook' }), { status: 200 })
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.service, 'Loja Finance Sheets Webhook');

  const failRes = await testAppsScriptWebhook(url, {
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    }
  });
  assert.equal(failRes.ok, false);
  assert.match(failRes.error, /Manage deployments|New version/i);
});
