// Per-Order Cupom / Recibo Generator (80mm / 58mm thermal print + PNG / WhatsApp share)
import { state } from './state.js';
import {
  escapeHtml,
  formatCnpj,
  formatCpf,
  formatCurrency,
  getTodayISO,
  round2,
  showToast
} from './utils.js';
import { getPaymentMethodTranslation } from './i18n.js';

let receiptState = {
  storeName: '',
  order: null,
  width: '80mm',
  customerCpf: ''
};

export function buildOrderReceiptHtml({
  storeName = '',
  biz = {},
  branding = {},
  order = {},
  width = '80mm',
  customerCpf = '',
  lang = 'pt'
} = {}) {
  const pt = lang === 'pt';
  const safeWidth = width === '58mm' ? '58mm' : '80mm';
  const cnpjFmt = formatCnpj(biz?.cnpj || '');
  const cpfFmt = formatCpf(customerCpf || '');
  const legalName = (biz?.legalName || '').trim();
  const ie = (biz?.ie || '').trim();
  const address = (biz?.address || '').trim();
  const phone = (biz?.phone || '').trim();
  const subtitle = (branding?.menuSubtitle || '').trim();
  const logoUrl = (branding?.logoDataUrl || '').trim();

  const items = Array.isArray(order?.items) ? order.items : [];
  let computedTotal = 0;
  items.forEach((line) => {
    const qty = Number(line.qty) || 1;
    const price = Number(line.price) || 0;
    computedTotal = round2(computedTotal + round2(qty * price));
  });
  const total = Number.isFinite(Number(order?.total)) ? round2(Number(order.total)) : computedTotal;

  const dateText = order?.date || getTodayISO();
  const timeText = order?.timeText || '';
  const tableText = (order?.tableNumber || '').toString().trim();
  const orderCode = (order?.id || '').toString().slice(-6).toUpperCase();
  const paymentRaw = (order?.payment || '').toString().trim();
  const paymentText = paymentRaw ? getPaymentMethodTranslation(paymentRaw) : pt ? 'A Combinar' : 'TBD';
  const operator = (order?.operator || '').toString().trim();

  return `
    <div class="oreceipt oreceipt--${safeWidth}">
      <div class="oreceipt-head">
        ${logoUrl ? `<img class="oreceipt-logo" src="${escapeHtml(logoUrl)}" alt="${escapeHtml(storeName)}">` : ''}
        <div class="oreceipt-store">${escapeHtml(storeName || 'Loja')}</div>
        ${legalName ? `<div class="oreceipt-meta">${escapeHtml(legalName)}</div>` : ''}
        ${cnpjFmt ? `<div class="oreceipt-meta">CNPJ: ${escapeHtml(cnpjFmt)}</div>` : ''}
        ${ie ? `<div class="oreceipt-meta">IE: ${escapeHtml(ie)}</div>` : ''}
        ${address ? `<div class="oreceipt-meta">${escapeHtml(address)}</div>` : ''}
        ${phone ? `<div class="oreceipt-meta">${escapeHtml(phone)}</div>` : ''}
      </div>
      <div class="oreceipt-divider"></div>
      <div class="oreceipt-title">${escapeHtml(pt ? 'CUPOM NÃO FISCAL / RECIBO' : 'SALES RECEIPT')}</div>
      <div class="oreceipt-meta-row">
        <span>${escapeHtml(dateText)}${timeText ? ` ${escapeHtml(timeText)}` : ''}</span>
        ${orderCode ? `<span>#${escapeHtml(orderCode)}</span>` : ''}
      </div>
      ${tableText ? `<div class="oreceipt-meta">${escapeHtml(pt ? 'Mesa / Ref:' : 'Table / Ref:')} <strong>${escapeHtml(tableText)}</strong></div>` : ''}
      ${operator ? `<div class="oreceipt-meta">${escapeHtml(pt ? 'Atendente:' : 'Operator:')} ${escapeHtml(operator)}</div>` : ''}
      ${cpfFmt ? `<div class="oreceipt-meta">CPF: <strong>${escapeHtml(cpfFmt)}</strong></div>` : ''}
      <div class="oreceipt-divider"></div>
      <div class="oreceipt-items">
        ${
          items.length === 0
            ? `<div class="oreceipt-meta">${escapeHtml(pt ? 'Sem itens' : 'No items')}</div>`
            : items
                .map((line) => {
                  const qty = Number(line.qty) || 1;
                  const unit = Number(line.price) || 0;
                  const sub = round2(qty * unit);
                  const discCls = sub < 0 ? ' oreceipt-discount' : '';
                  return `
                    <div class="oreceipt-item${discCls}">
                      <div class="oreceipt-item-name">${escapeHtml(line.name || '')}</div>
                      <div class="oreceipt-item-calc">
                        <span>${qty} × ${escapeHtml(formatCurrency(unit))}</span>
                        <strong>${escapeHtml(formatCurrency(sub))}</strong>
                      </div>
                    </div>
                  `;
                })
                .join('')
        }
      </div>
      <div class="oreceipt-divider"></div>
      <div class="oreceipt-total-row">
        <span>${escapeHtml(pt ? 'TOTAL' : 'TOTAL')}</span>
        <strong>${escapeHtml(formatCurrency(total))}</strong>
      </div>
      <div class="oreceipt-meta-row" style="margin-top:3px;">
        <span>${escapeHtml(pt ? 'Pagamento:' : 'Payment:')}</span>
        <strong>${escapeHtml(paymentText)}</strong>
      </div>
      ${subtitle ? `<div class="oreceipt-divider"></div><div class="oreceipt-foot">${escapeHtml(subtitle)}</div>` : ''}
      <div class="oreceipt-foot">${escapeHtml(pt ? 'Obrigado pela preferência!' : 'Thank you for your business!')}</div>
    </div>
  `;
}

export async function renderReceiptToPngBlob({
  storeName = '',
  biz = {},
  branding = {},
  order = {},
  width = '80mm',
  customerCpf = '',
  lang = 'pt'
} = {}) {
  const pt = lang === 'pt';
  const scale = 2;
  const pxWidth = width === '58mm' ? 360 : 480;
  const pad = 22;
  const lineH = 22;

  const lines = [];
  const pushCenter = (text, opts = {}) => lines.push({ align: 'center', text, ...opts });
  const pushLeft = (text, opts = {}) => lines.push({ align: 'left', text, ...opts });
  const pushPair = (left, right, opts = {}) => lines.push({ align: 'pair', left, right, ...opts });
  const pushRule = () => lines.push({ rule: true });

  pushCenter(storeName || 'Loja', { bold: true, size: 20 });
  if (biz?.legalName) pushCenter(biz.legalName.trim(), { size: 13 });
  const cnpjFmt = formatCnpj(biz?.cnpj || '');
  if (cnpjFmt) pushCenter(`CNPJ: ${cnpjFmt}`, { size: 13 });
  if (biz?.ie) pushCenter(`IE: ${biz.ie.trim()}`, { size: 13 });
  if (biz?.address) pushCenter(biz.address.trim(), { size: 13 });
  if (biz?.phone) pushCenter(biz.phone.trim(), { size: 13 });
  pushRule();
  pushCenter(pt ? 'CUPOM NÃO FISCAL / RECIBO' : 'SALES RECEIPT', { bold: true, size: 15 });
  const orderCode = (order?.id || '').toString().slice(-6).toUpperCase();
  pushPair(`${order?.date || getTodayISO()}${order?.timeText ? ` ${order.timeText}` : ''}`, orderCode ? `#${orderCode}` : '');
  if (order?.tableNumber) pushLeft(`${pt ? 'Mesa / Ref:' : 'Table:'} ${order.tableNumber}`, { bold: true });
  const cpfFmt = formatCpf(customerCpf || '');
  if (cpfFmt) pushLeft(`CPF: ${cpfFmt}`, { bold: true });
  pushRule();

  const items = Array.isArray(order?.items) ? order.items : [];
  let computedTotal = 0;
  items.forEach((line) => {
    const qty = Number(line.qty) || 1;
    const unit = Number(line.price) || 0;
    const sub = round2(qty * unit);
    computedTotal = round2(computedTotal + sub);
    pushLeft(line.name || '', { bold: true, size: 14 });
    pushPair(`  ${qty} x ${formatCurrency(unit)}`, formatCurrency(sub), { size: 14 });
  });
  const total = Number.isFinite(Number(order?.total)) ? round2(Number(order.total)) : computedTotal;

  pushRule();
  pushPair('TOTAL', formatCurrency(total), { bold: true, size: 19 });
  const payText = order?.payment ? getPaymentMethodTranslation(order.payment) : pt ? 'A Combinar' : 'TBD';
  pushPair(pt ? 'Pagamento:' : 'Payment:', payText, { size: 14 });
  if (branding?.menuSubtitle) {
    pushRule();
    pushCenter(branding.menuSubtitle.trim(), { size: 12 });
  }
  pushCenter(pt ? 'Obrigado pela preferência!' : 'Thank you for your business!', { size: 13 });

  const canvas = document.createElement('canvas');
  canvas.width = pxWidth * scale;
  canvas.height = (pad * 2 + lines.length * lineH + 24) * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, pxWidth, canvas.height / scale);
  ctx.fillStyle = '#111827';
  ctx.textBaseline = 'middle';

  let y = pad + 10;
  for (const row of lines) {
    if (row.rule) {
      ctx.strokeStyle = '#9ca3af';
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(pad, y);
      ctx.lineTo(pxWidth - pad, y);
      ctx.stroke();
      ctx.setLineDash([]);
      y += lineH;
      continue;
    }
    const sz = row.size || 14;
    ctx.font = `${row.bold ? 'bold ' : ''}${sz}px "Courier New", monospace`;
    if (row.align === 'center') {
      ctx.textAlign = 'center';
      ctx.fillText(row.text || '', pxWidth / 2, y, pxWidth - pad * 2);
    } else if (row.align === 'pair') {
      ctx.textAlign = 'left';
      ctx.fillText(row.left || '', pad, y, (pxWidth - pad * 2) * 0.65);
      ctx.textAlign = 'right';
      ctx.fillText(row.right || '', pxWidth - pad, y, (pxWidth - pad * 2) * 0.45);
    } else {
      ctx.textAlign = 'left';
      ctx.fillText(row.text || '', pad, y, pxWidth - pad * 2);
    }
    y += lineH;
  }

  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

function getActiveReceiptPayload() {
  const storeName = receiptState.storeName || '';
  const biz = (state.businesses || []).find((b) => (b.name || '').trim() === storeName) || {};
  const branding = state.storeBranding?.[storeName] || {};
  return {
    storeName,
    biz,
    branding,
    order: receiptState.order || {},
    width: receiptState.width,
    customerCpf: receiptState.customerCpf,
    lang: state.currentLanguage || 'pt'
  };
}

function renderOrderReceiptPreview() {
  const box = document.getElementById('order-receipt-preview');
  if (!box) return;
  box.innerHTML = buildOrderReceiptHtml(getActiveReceiptPayload());
}

function triggerPngDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

let receiptEventsBound = false;
export function bindOrderReceiptEvents() {
  if (receiptEventsBound) return;
  receiptEventsBound = true;

  const modal = document.getElementById('order-receipt-modal');
  document.getElementById('btn-close-order-receipt')?.addEventListener('click', () => modal?.close());
  modal?.addEventListener('click', (e) => {
    if (e.target === modal) modal.close();
  });

  document.getElementById('order-receipt-width')?.addEventListener('change', (e) => {
    receiptState.width = e.target.value === '58mm' ? '58mm' : '80mm';
    renderOrderReceiptPreview();
  });

  document.getElementById('order-receipt-cpf')?.addEventListener('input', (e) => {
    const formatted = formatCpf(e.target.value);
    e.target.value = formatted;
    receiptState.customerCpf = formatted;
    renderOrderReceiptPreview();
  });

  document.getElementById('btn-order-receipt-print')?.addEventListener('click', () => {
    let styleEl = document.getElementById('print-page-orientation-style');
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'print-page-orientation-style';
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = `@page { size: ${receiptState.width} auto; margin: 2mm; }`;
    const sheet = document.getElementById('print-menu-sheet');
    if (sheet) sheet.innerHTML = buildOrderReceiptHtml(getActiveReceiptPayload());
    modal?.close();
    window.print();
  });

  document.getElementById('btn-order-receipt-png')?.addEventListener('click', async () => {
    const payload = getActiveReceiptPayload();
    const blob = await renderReceiptToPngBlob(payload);
    if (!blob) return;
    const safeStore = (payload.storeName || 'loja').replace(/[^a-zA-Z0-9_-]+/g, '_');
    triggerPngDownload(blob, `recibo_${safeStore}_${payload.order?.date || getTodayISO()}.png`);
    showToast(state.currentLanguage === 'pt' ? 'Recibo salvo em PNG!' : 'Receipt PNG downloaded!');
  });

  document.getElementById('btn-order-receipt-whatsapp')?.addEventListener('click', async () => {
    const payload = getActiveReceiptPayload();
    const blob = await renderReceiptToPngBlob(payload);
    const pt = state.currentLanguage === 'pt';
    const items = payload.order?.items || [];
    const total = payload.order?.total ?? items.reduce((s, l) => s + (Number(l.price) || 0) * (Number(l.qty) || 1), 0);
    const shareText = `*${payload.storeName}* (${payload.order?.date || getTodayISO()})\n${items
      .map((l) => `${l.qty}x ${l.name} — ${formatCurrency((Number(l.price) || 0) * (Number(l.qty) || 1))}`)
      .join('\n')}\n*${pt ? 'Total' : 'Total'}: ${formatCurrency(total)}*`;

    if (blob && typeof File !== 'undefined' && navigator.share && navigator.canShare) {
      const file = new File([blob], `recibo_${payload.order?.date || getTodayISO()}.png`, { type: 'image/png' });
      if (navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: `${payload.storeName} - Recibo`, text: shareText });
          return;
        } catch (err) {
          if (err?.name === 'AbortError') return;
        }
      }
    }

    if (blob) {
      const safeStore = (payload.storeName || 'loja').replace(/[^a-zA-Z0-9_-]+/g, '_');
      triggerPngDownload(blob, `recibo_${safeStore}_${payload.order?.date || getTodayISO()}.png`);
    }
    window.open(`https://wa.me/?text=${encodeURIComponent(shareText)}`, '_blank', 'noopener');
  });
}

export function openOrderReceiptModal({ storeName = '', order = {} } = {}) {
  bindOrderReceiptEvents();
  receiptState.storeName = storeName;
  receiptState.order = order;
  const cpfInput = document.getElementById('order-receipt-cpf');
  if (cpfInput) cpfInput.value = '';
  receiptState.customerCpf = '';
  const widthSel = document.getElementById('order-receipt-width');
  if (widthSel) widthSel.value = receiptState.width;
  renderOrderReceiptPreview();
  document.getElementById('order-receipt-modal')?.showModal();
}
