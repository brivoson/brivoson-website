'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const { marked } = require('marked');
const { DOCUMENTS_DIR } = require('./db');

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN_X = 64;
const MARGIN_TOP = 64;
const MARGIN_BOTTOM = 60;
const CONTENT_W = PAGE_W - MARGIN_X * 2;

const COLORS = {
  ink: '#0b1120',
  body: '#1e293b',
  muted: '#64748b',
  border: '#cbd5e1',
  borderSoft: '#e2e8f0',
  lightBg: '#f8fafc',
  accent: '#d97706',
  accentDark: '#b45309',
  accentBright: '#f59e0b',
  bone: '#f6f3ec',
  accentSoft: '#fffbeb',
  green: '#047857',
  greenSoft: '#ecfdf5',
  watermark: '#cbd5e1',
};

const SIG_TOKEN_RE = /\{\{\s*(signature|sig|date)\s*:\s*([a-z0-9_-]+)\s*\}\}/gi;
const FIELD_TOKEN_RE = /\{\{\s*field\s*:\s*([a-z0-9_-]+)\s*:\s*([^}]+?)\s*\}\}/gi;

function parseSignerFieldValues(signer) {
  if (!signer) return {};
  if (signer.field_values && typeof signer.field_values === 'object') return signer.field_values;
  try {
    const parsed = JSON.parse(signer.field_values_json || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function resolveDateAndFieldPlaceholders(text, signerByKey) {
  let out = String(text || '').replace(FIELD_TOKEN_RE, (_full, key, rawLabel) => {
    const label = String(rawLabel || '').trim();
    const s = signerByKey.get(String(key || '').toLowerCase());
    const vals = parseSignerFieldValues(s);
    const val = vals[label];
    if (val !== undefined && String(val).trim() !== '') {
      return String(val).trim();
    }
    return '______________';
  });
  out = out.replace(SIG_TOKEN_RE, (full, kind, key) => {
    if (kind.toLowerCase() !== 'date') return full;
    const s = signerByKey.get(key.toLowerCase());
    if (s && s.status === 'signed' && s.signed_at) {
      return formatUtcDateOnly(s.signed_at);
    }
    return '______________';
  });
  return out;
}

function formatUtcDateOnly(sqlOrIso) {
  if (!sqlOrIso) return '';
  const s = String(sqlOrIso).trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : s;
}

function formatUtcFull(sqlOrIso) {
  if (!sqlOrIso) return '—';
  const s = String(sqlOrIso).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) return `${s} UTC`;
  return s;
}

function loadSignerImageBuffer(signer) {
  if (!signer || !signer.signature_png_name) return null;
  const fullPath = path.join(DOCUMENTS_DIR, path.basename(signer.signature_png_name));
  try {
    if (fs.existsSync(fullPath)) return fs.readFileSync(fullPath);
  } catch {
    return null;
  }
  return null;
}

function stripHtmlTags(str) {
  return String(str || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function flattenInlineTokens(tokens) {
  if (!Array.isArray(tokens)) return [];
  const runs = [];
  function walk(list, style) {
    for (const t of list) {
      if (t.type === 'text' || t.type === 'escape') {
        if (t.tokens && t.tokens.length) {
          walk(t.tokens, style);
        } else {
          runs.push({ text: stripHtmlTags(t.text || t.raw || ''), ...style });
        }
      } else if (t.type === 'strong') {
        walk(t.tokens || [{ type: 'text', text: t.text }], { ...style, bold: true });
      } else if (t.type === 'em') {
        walk(t.tokens || [{ type: 'text', text: t.text }], { ...style, italic: true });
      } else if (t.type === 'codespan') {
        runs.push({ text: stripHtmlTags(t.text || ''), ...style, code: true });
      } else if (t.type === 'link') {
        walk(t.tokens || [{ type: 'text', text: t.text }], { ...style, link: t.href });
      } else if (t.type === 'br') {
        runs.push({ text: '\n', ...style });
      } else if (t.type === 'del') {
        walk(t.tokens || [{ type: 'text', text: t.text }], { ...style, strike: true });
      } else if (t.type === 'html') {
        const cleaned = stripHtmlTags(t.raw || t.text || '');
        if (cleaned) runs.push({ text: cleaned, ...style });
      } else if (t.text) {
        runs.push({ text: stripHtmlTags(t.text), ...style });
      }
    }
  }
  walk(tokens, { bold: false, italic: false, code: false, strike: false });
  return runs;
}

function fontForRun(run, family = 'serif') {
  if (run.code && family === 'mono') return 'Courier';
  if (family === 'sans') {
    if (run.bold && run.italic) return 'Helvetica-BoldOblique';
    if (run.bold) return 'Helvetica-Bold';
    if (run.italic) return 'Helvetica-Oblique';
    return 'Helvetica';
  }
  if (run.bold && run.italic) return 'Times-BoldItalic';
  if (run.bold) return 'Times-Bold';
  if (run.italic) return 'Times-Italic';
  return 'Times-Roman';
}

function drawBrivosonSeal(pdf, x, y, size = 28) {
  const s = size / 64;
  const poly = (pts) => pts.map(([px, py]) => [x + px * s, y + py * s]);

  pdf.save();
  // Chamfered architectural steel/ink seal
  pdf.polygon(...poly([[12, 3], [52, 3], [61, 12], [61, 52], [52, 61], [12, 61], [3, 52], [3, 12]])).fill(COLORS.ink);
  // Precision copper-amber chamfered frame
  pdf
    .polygon(...poly([[13.5, 6.5], [50.5, 6.5], [57.5, 13.5], [57.5, 50.5], [50.5, 57.5], [13.5, 57.5], [6.5, 50.5], [6.5, 13.5]]))
    .lineWidth(Math.max(1.2 * s, 0.7))
    .strokeColor(COLORS.accent)
    .stroke();
  // Solid bone-cream vertical column
  pdf.polygon(...poly([[18, 16], [26, 16], [26, 48], [18, 48]])).fill(COLORS.bone);
  // Upper angular structural loop
  pdf
    .polygon(...poly([[26, 16], [40, 16], [46, 21.5], [46, 26.5], [41.5, 31], [26, 31], [26, 25.5], [38.5, 25.5], [40, 24], [40, 22.5], [38.5, 21.5], [26, 21.5]]))
    .fill(COLORS.bone);
  // Lower angular structural loop (copper-amber)
  pdf
    .polygon(...poly([[26, 33], [43, 33], [48, 38], [48, 43], [43, 48], [26, 48], [26, 42.5], [40.5, 42.5], [42, 41], [42, 39.5], [40.5, 38.5], [26, 38.5]]))
    .fill(COLORS.accentBright);
  // Corner registration bar
  pdf.rect(x + 18 * s, y + 29.75 * s, 8 * s, 2.5 * s).fill(COLORS.accent);
  pdf.restore();
}

function drawBrivosonLetterhead(pdf, docRecord) {
  // Top two-tone architectural accent bar
  pdf.save();
  pdf.rect(0, 0, PAGE_W, 5).fill(COLORS.ink);
  pdf.rect(0, 5, PAGE_W, 2).fill(COLORS.accent);
  pdf.restore();

  const headY = 26;
  drawBrivosonSeal(pdf, MARGIN_X, headY, 28);

  pdf
    .font('Helvetica-Bold')
    .fontSize(11.5)
    .fillColor(COLORS.ink)
    .text('BRIVOSON LLC', MARGIN_X + 36, headY + 2, { characterSpacing: 1.4, lineBreak: false });
  pdf
    .font('Helvetica')
    .fontSize(7.2)
    .fillColor(COLORS.muted)
    .text('TEXAS LIMITED LIABILITY COMPANY  •  BRIVOSON.COM', MARGIN_X + 36, headY + 17, {
      characterSpacing: 0.4,
      lineBreak: false,
    });

  const statusLabel = String(docRecord.status || 'draft').toUpperCase();
  const statusColor =
    docRecord.status === 'completed' ? COLORS.green : docRecord.status === 'voided' ? '#b91c1c' : COLORS.accentDark;
  pdf
    .font('Helvetica-Bold')
    .fontSize(7.5)
    .fillColor(COLORS.muted)
    .text(`DOCUMENT ${docRecord.doc_key || ''}`, MARGIN_X + CONTENT_W - 180, headY + 3, {
      width: 180,
      align: 'right',
      lineBreak: false,
    });
  pdf
    .font('Helvetica-Bold')
    .fontSize(7.5)
    .fillColor(statusColor)
    .text(`STATUS: ${statusLabel}`, MARGIN_X + CONTENT_W - 180, headY + 16, {
      width: 180,
      align: 'right',
      lineBreak: false,
    });

  // Subtle letterhead bottom divider
  const ruleY = headY + 36;
  pdf
    .save()
    .moveTo(MARGIN_X, ruleY)
    .lineTo(MARGIN_X + CONTENT_W, ruleY)
    .lineWidth(0.75)
    .strokeColor(COLORS.borderSoft)
    .stroke()
    .restore();

  pdf.y = ruleY + 18;
  pdf.x = MARGIN_X;
}

function resolveDatePlaceholders(text, signerByKey) {
  return resolveDateAndFieldPlaceholders(text, signerByKey);
}

function extractSigKeysFromText(text) {
  const keys = [];
  const str = String(text || '');
  let m;
  SIG_TOKEN_RE.lastIndex = 0;
  while ((m = SIG_TOKEN_RE.exec(str)) !== null) {
    if (m[1].toLowerCase() !== 'date') {
      keys.push(m[2].toLowerCase());
    }
  }
  return keys;
}

function renderPdfBuffer({ document: docRecord, signers = [], events = [] }) {
  return new Promise((resolve, reject) => {
    const isLocked = docRecord.status && docRecord.status !== 'draft';
    const pdfOpts = {
      size: 'LETTER',
      margins: { top: MARGIN_TOP, bottom: MARGIN_BOTTOM, left: MARGIN_X, right: MARGIN_X },
      bufferPages: true,
      info: {
        Title: docRecord.title || docRecord.doc_key,
        Author: 'Brivoson Electronic Signatures',
        Subject: `Document ${docRecord.doc_key}`,
        Creator: 'Brivoson Portal (brivoson.com)',
      },
    };
    if (isLocked) {
      // Lock the PDF against modification/annotation/form-filling while allowing passwordless viewing & printing.
      pdfOpts.ownerPassword = crypto
        .createHmac('sha256', process.env.BRIVOSON_MASTER_KEY || 'brivoson-pdf-lock-v1')
        .update(`${docRecord.doc_key || ''}:${docRecord.content_sha256 || ''}`)
        .digest('hex');
      pdfOpts.permissions = {
        printing: 'highResolution',
        modifying: false,
        copying: true,
        annotating: false,
        fillingForms: false,
        contentAccessibility: true,
        documentAssembly: false,
      };
    }
    const pdf = new PDFDocument(pdfOpts);

    const chunks = [];
    pdf.on('data', (chunk) => chunks.push(chunk));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);

    const signerByKey = new Map();
    const signerImages = new Map();
    const placedSigKeys = new Set();

    for (const s of signers) {
      const k = String(s.signer_key || '').toLowerCase();
      if (!k) continue;
      signerByKey.set(k, s);
      const img = loadSignerImageBuffer(s);
      if (img) signerImages.set(k, img);
    }

    function ensureSpace(minHeight) {
      if (pdf.y + minHeight > PAGE_H - MARGIN_BOTTOM) {
        pdf.addPage();
      }
    }

    function drawSignatureBox(signerKey, x, y, maxW, maxH = 30) {
      const k = String(signerKey || '').toLowerCase();
      placedSigKeys.add(k);
      const signer = signerByKey.get(k);
      const img = signerImages.get(k);

      if (signer && signer.status === 'signed' && img) {
        try {
          pdf.image(img, x, y, { fit: [Math.min(maxW, 150), maxH], align: 'left', valign: 'center' });
        } catch {
          pdf.font('Helvetica-Oblique').fontSize(11).fillColor(COLORS.ink).text(signer.signed_name || signer.name, x, y + 6, {
            width: maxW,
          });
        }
        const captionY = y + maxH + 2;
        pdf
          .font('Helvetica')
          .fontSize(7)
          .fillColor(COLORS.muted)
          .text(`Digitally signed by ${signer.signed_name || signer.name} (${formatUtcDateOnly(signer.signed_at)})`, x, captionY, {
            width: maxW,
            lineBreak: false,
            ellipsis: true,
          });
        return maxH + 14;
      }

      const label = signer ? `Pending signature: ${signer.name}` : `Signature (${signerKey})`;
      pdf
        .save()
        .moveTo(x, y + 18)
        .lineTo(x + Math.min(maxW, 160), y + 18)
        .lineWidth(0.75)
        .strokeColor(COLORS.border)
        .stroke()
        .restore();
      pdf.font('Helvetica-Oblique').fontSize(8).fillColor(COLORS.muted).text(label, x, y + 20, { width: maxW });
      return 34;
    }

    function renderInlineRuns(runs, opts = {}) {
      const fontSize = opts.fontSize || 10.5;
      const color = opts.color || COLORS.body;
      const x = opts.x ?? MARGIN_X;
      const width = opts.width ?? CONTENT_W;
      const lineGap = opts.lineGap ?? 3;
      const family = opts.family || 'serif';
      const align = opts.align;

      // Resolve {{date:...}} inside text runs and detect any {{signature:...}} tokens.
      const expanded = [];
      for (const r of runs) {
        const withDates = resolveDatePlaceholders(r.text, signerByKey);
        const parts = withDates.split(/(\{\{\s*(?:signature|sig)\s*:\s*[a-z0-9_-]+\s*\}\})/gi);
        for (const p of parts) {
          if (!p) continue;
          const m = p.match(/^\{\{\s*(?:signature|sig)\s*:\s*([a-z0-9_-]+)\s*\}\}$/i);
          if (m) {
            expanded.push({ sigKey: m[1].toLowerCase() });
          } else {
            expanded.push({ ...r, text: p });
          }
        }
      }

      const hasSig = expanded.some((item) => item.sigKey);
      if (!hasSig) {
        // Split explicit newline characters (from <br> or markdown soft/hard breaks) into separate lines
        // because PDFKit drops standalone "\n" runs when continued: true is set.
        const lines = [[]];
        for (const r of expanded) {
          const segs = String(r.text || '').split('\n');
          segs.forEach((seg, sIdx) => {
            if (sIdx > 0) lines.push([]);
            if (seg.length > 0) lines[lines.length - 1].push({ ...r, text: seg });
          });
        }
        for (const lineRuns of lines) {
          if (!lineRuns.length) {
            pdf.moveDown(0.4);
            continue;
          }
          pdf.x = x;
          lineRuns.forEach((r, idx) => {
            const isLast = idx === lineRuns.length - 1;
            const textOpts = {
              width,
              lineGap,
              continued: !isLast,
              underline: Boolean(r.link),
              strike: Boolean(r.strike),
            };
            if (align) textOpts.align = align;
            pdf
              .font(fontForRun(r, family))
              .fontSize(fontSize)
              .fillColor(r.link ? COLORS.accentDark : color);
            if (idx === 0) {
              pdf.text(r.text, x, pdf.y, textOpts);
            } else {
              // In PDFKit, continued runs MUST omit x/y args; passing undefined breaks onto a new line.
              pdf.text(r.text, textOpts);
            }
          });
        }
        return;
      }

      // Mixed text + inline signature graphic(s): render text segments and signature boxes cleanly.
      let textBuf = [];
      function flushText() {
        if (!textBuf.length) return;
        const combined = textBuf.map((r) => r.text).join('').trim();
        if (combined) {
          renderInlineRuns(textBuf, opts);
        }
        textBuf = [];
      }
      for (const item of expanded) {
        if (item.sigKey) {
          flushText();
          ensureSpace(46);
          const usedH = drawSignatureBox(item.sigKey, x, pdf.y + 2, width, 30);
          pdf.y += usedH + 4;
          pdf.x = x;
        } else {
          textBuf.push(item);
        }
      }
      flushText();
    }

    function renderTable(token) {
      const headers = token.header || [];
      const rows = token.rows || [];
      const colCount = Math.max(headers.length, rows[0]?.length || 1);
      if (colCount === 0) return;

      const colW = CONTENT_W / colCount;
      const padX = 6;
      const padY = 5;

      function measureCell(cell) {
        const rawText = resolveDatePlaceholders(stripHtmlTags(cell.text || ''), signerByKey);
        const sigKeys = extractSigKeysFromText(rawText);
        const textWithoutSigs = rawText.replace(SIG_TOKEN_RE, '').trim();
        let h = 0;
        if (textWithoutSigs) {
          pdf.font('Helvetica').fontSize(9);
          h += pdf.heightOfString(textWithoutSigs, { width: colW - padX * 2, lineGap: 2 });
        }
        if (sigKeys.length) {
          h += sigKeys.length * 42;
        }
        return Math.max(h + padY * 2 + 2, 24);
      }

      const headerH = headers.length ? Math.max(...headers.map((c) => measureCell(c)), 24) : 0;
      const rowHeights = rows.map((r) => Math.max(...r.map((c) => measureCell(c)), 24));
      const totalTableH = headerH + rowHeights.reduce((a, b) => a + b, 0);
      const maxPageBodyH = PAGE_H - MARGIN_TOP - MARGIN_BOTTOM;

      // If the entire table fits on one page but not in the remaining space, move it cleanly to the next page
      // so we never orphan a Total row or split a header from its rows.
      if (totalTableH <= maxPageBodyH && pdf.y + totalTableH > PAGE_H - MARGIN_BOTTOM) {
        pdf.addPage();
      } else if (headers.length && rowHeights.length) {
        ensureSpace(headerH + rowHeights[0] + 6);
      }

      function drawRow(cells, isHeader, rowHOverride) {
        const rowH = rowHOverride || Math.max(...cells.map((c) => measureCell(c)), 24);
        if (pdf.y + rowH > PAGE_H - MARGIN_BOTTOM) {
          pdf.addPage();
          if (!isHeader && headers.length) {
            drawRow(headers, true, headerH);
          }
        }
        const startY = pdf.y;

        if (isHeader) {
          pdf.save().rect(MARGIN_X, startY, CONTENT_W, rowH).fill(COLORS.lightBg).restore();
          pdf.save().rect(MARGIN_X, startY, CONTENT_W, 1.5).fill(COLORS.ink).restore();
        }

        for (let i = 0; i < colCount; i++) {
          const cellX = MARGIN_X + i * colW;
          const cell = cells[i] || { text: '', tokens: [] };
          pdf
            .save()
            .rect(cellX, startY, colW, rowH)
            .lineWidth(0.5)
            .strokeColor(COLORS.border)
            .stroke()
            .restore();

          const rawText = resolveDatePlaceholders(stripHtmlTags(cell.text || ''), signerByKey);
          const sigKeys = extractSigKeysFromText(rawText);
          let curY = startY + padY;

          if (sigKeys.length) {
            const textWithoutSigs = rawText.replace(SIG_TOKEN_RE, '').trim();
            if (textWithoutSigs) {
              pdf
                .font(isHeader ? 'Helvetica-Bold' : 'Helvetica')
                .fontSize(9)
                .fillColor(isHeader ? COLORS.ink : COLORS.body)
                .text(textWithoutSigs, cellX + padX, curY, { width: colW - padX * 2, lineGap: 2 });
              curY = pdf.y + 3;
            }
            for (const sk of sigKeys) {
              const used = drawSignatureBox(sk, cellX + padX, curY, colW - padX * 2, 26);
              curY += used;
            }
          } else {
            const runs = cell.tokens && cell.tokens.length ? flattenInlineTokens(cell.tokens) : [{ text: rawText }];
            pdf.y = curY;
            renderInlineRuns(
              runs.map((r) => (isHeader ? { ...r, bold: true } : r)),
              { x: cellX + padX, width: colW - padX * 2, fontSize: 9, color: isHeader ? COLORS.ink : COLORS.body, lineGap: 2, family: 'sans' }
            );
          }
        }

        pdf.y = startY + rowH;
        pdf.x = MARGIN_X;
      }

      if (headers.length) drawRow(headers, true, headerH);
      rows.forEach((r, idx) => drawRow(r, false, rowHeights[idx]));
      pdf.moveDown(0.55);
    }

    function renderTokens(tokens, indent = 0) {
      for (const tok of tokens) {
        if (tok.type === 'space') {
          continue;
        }
        if (tok.type === 'heading') {
          const headingText = stripHtmlTags(tok.text || '').trim();
          const isStandaloneSection =
            tok.depth === 2 &&
            /^(EXHIBIT\b|SCHEDULE\b|APPENDIX\b|ATTACHMENT\b|COMPANY RESOLUTION\b|INITIAL RESOLUTION|LLC MEMBERSHIP CERTIFICATE|MEMBERSHIP CERTIFICATE)/i.test(
              headingText
            );
          const isCertificateSub = tok.depth === 3 && /^Certificate\s+No\./i.test(headingText);

          if (isStandaloneSection && pdf.y > MARGIN_TOP + 30) {
            pdf.addPage();
          } else if (isCertificateSub && pdf.y + 240 > PAGE_H - MARGIN_BOTTOM && pdf.y > MARGIN_TOP + 30) {
            pdf.addPage();
          }

          const sizes = { 1: 15.5, 2: 11.8, 3: 10.8, 4: 10.5, 5: 10.5, 6: 10.5 };
          const sz = sizes[tok.depth] || 10.5;
          ensureSpace(sz + 48);
          if (pdf.y > MARGIN_TOP + 12) pdf.moveDown(tok.depth <= 2 ? 0.75 : 0.5);
          const runs = flattenInlineTokens(tok.tokens || [{ type: 'text', text: tok.text }]).map((r) => ({
            ...r,
            bold: true,
          }));
          renderInlineRuns(runs, {
            x: MARGIN_X + indent,
            width: CONTENT_W - indent,
            fontSize: sz,
            color: COLORS.ink,
            lineGap: 2.5,
            family: 'serif',
            align: tok.depth === 1 ? 'center' : undefined,
          });
          if (tok.depth === 1) {
            const ruleY = pdf.y + 5;
            pdf
              .save()
              .moveTo(MARGIN_X, ruleY)
              .lineTo(MARGIN_X + CONTENT_W, ruleY)
              .lineWidth(1.2)
              .strokeColor(COLORS.ink)
              .stroke()
              .restore();
            pdf
              .save()
              .moveTo(MARGIN_X + CONTENT_W * 0.35, ruleY + 2.5)
              .lineTo(MARGIN_X + CONTENT_W * 0.65, ruleY + 2.5)
              .lineWidth(1.2)
              .strokeColor(COLORS.accent)
              .stroke()
              .restore();
            pdf.y = ruleY + 12;
          } else if (tok.depth === 2) {
            pdf
              .save()
              .moveTo(MARGIN_X, pdf.y + 3)
              .lineTo(MARGIN_X + CONTENT_W, pdf.y + 3)
              .lineWidth(0.6)
              .strokeColor(COLORS.border)
              .stroke()
              .restore();
            pdf
              .save()
              .moveTo(MARGIN_X, pdf.y + 3)
              .lineTo(MARGIN_X + 36, pdf.y + 3)
              .lineWidth(1.4)
              .strokeColor(COLORS.accent)
              .stroke()
              .restore();
            pdf.y += 9;
          } else {
            pdf.y += 4;
          }
          continue;
        }
        if (tok.type === 'paragraph') {
          ensureSpace(24);
          const runs = flattenInlineTokens(tok.tokens || [{ type: 'text', text: tok.text }]);
          renderInlineRuns(runs, {
            x: MARGIN_X + indent,
            width: CONTENT_W - indent,
            fontSize: 10.5,
            color: COLORS.body,
            lineGap: 3,
            family: 'serif',
          });
          pdf.moveDown(0.55);
          continue;
        }
        if (tok.type === 'hr') {
          ensureSpace(14);
          const y = pdf.y + 4;
          pdf
            .save()
            .moveTo(MARGIN_X, y)
            .lineTo(MARGIN_X + CONTENT_W, y)
            .lineWidth(0.6)
            .strokeColor(COLORS.border)
            .stroke()
            .restore();
          pdf.y = y + 9;
          continue;
        }
        if (tok.type === 'blockquote') {
          const bqInlineTokens = [];
          for (const sub of tok.tokens || []) {
            if (sub.type === 'paragraph' || sub.type === 'text') {
              if (bqInlineTokens.length) bqInlineTokens.push({ type: 'br' }, { type: 'br' });
              bqInlineTokens.push(...(sub.tokens || [{ type: 'text', text: sub.text }]));
            } else if (sub.text) {
              if (bqInlineTokens.length) bqInlineTokens.push({ type: 'br' });
              bqInlineTokens.push({ type: 'text', text: sub.text });
            }
          }
          let bqRuns = flattenInlineTokens(
            bqInlineTokens.length ? bqInlineTokens : [{ type: 'text', text: tok.text || '' }]
          );
          if (bqRuns.length && bqRuns[0].text) {
            bqRuns[0] = {
              ...bqRuns[0],
              text: bqRuns[0].text.replace(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i, ''),
            };
          }
          bqRuns = bqRuns.map((r) => ({ ...r, italic: r.code ? false : true }));
          const plainText = resolveDatePlaceholders(bqRuns.map((r) => r.text).join(''), signerByKey);
          const boxW = CONTENT_W - indent;
          pdf.font('Times-Italic').fontSize(9.5);
          const estH = pdf.heightOfString(plainText, { width: boxW - 22, lineGap: 2.5 }) + 16;
          ensureSpace(Math.min(estH, 140));
          const startY = pdf.y;
          pdf.save().rect(MARGIN_X + indent, startY, boxW, estH).fill(COLORS.lightBg).restore();
          pdf.save().rect(MARGIN_X + indent, startY, 2.5, estH).fill(COLORS.muted).restore();
          pdf.y = startY + 8;
          renderInlineRuns(bqRuns, {
            x: MARGIN_X + indent + 12,
            width: boxW - 22,
            fontSize: 9.5,
            color: COLORS.body,
            lineGap: 2.5,
            family: 'serif',
          });
          pdf.y = Math.max(pdf.y + 8, startY + estH + 6);
          pdf.x = MARGIN_X;
          continue;
        }
        if (tok.type === 'list') {
          tok.items.forEach((item, idx) => {
            const itemHasSig = extractSigKeysFromText(item.raw || item.text || '').length > 0;
            ensureSpace(itemHasSig ? 92 : 24);
            const bullet = tok.ordered
              ? `${(tok.start || 1) + idx}.`
              : item.task
                ? item.checked
                  ? '[x]'
                  : '[ ]'
                : '•';
            const bulletX = MARGIN_X + indent + 4;
            const textX = MARGIN_X + indent + 22;
            const startY = pdf.y;
            pdf.font('Times-Bold').fontSize(10.5).fillColor(COLORS.ink).text(bullet, bulletX, startY, { width: 18 });
            pdf.y = startY;
            const inlineTokens = [];
            const nestedTokens = [];
            for (const sub of item.tokens || []) {
              if (sub.type === 'text' || sub.type === 'paragraph') {
                inlineTokens.push(...(sub.tokens || [{ type: 'text', text: sub.text }]));
              } else {
                nestedTokens.push(sub);
              }
            }
            if (inlineTokens.length) {
              renderInlineRuns(flattenInlineTokens(inlineTokens), {
                x: textX,
                width: CONTENT_W - indent - 22,
                fontSize: 10.5,
                color: COLORS.body,
                lineGap: 2.8,
                family: 'serif',
              });
              pdf.moveDown(0.3);
            }
            if (nestedTokens.length) {
              renderTokens(nestedTokens, indent + 18);
            }
          });
          pdf.moveDown(0.35);
          continue;
        }
        if (tok.type === 'table') {
          renderTable(tok);
          continue;
        }
        if (tok.type === 'code') {
          const codeText = String(tok.text || '');
          pdf.font('Courier').fontSize(8.5);
          const estH = pdf.heightOfString(codeText, { width: CONTENT_W - indent - 16, lineGap: 1.5 }) + 14;
          ensureSpace(Math.min(estH, 140));
          const startY = pdf.y;
          pdf.save().rect(MARGIN_X + indent, startY, CONTENT_W - indent, estH).fill(COLORS.lightBg).restore();
          pdf
            .font('Courier')
            .fontSize(8.5)
            .fillColor(COLORS.ink)
            .text(codeText, MARGIN_X + indent + 8, startY + 7, { width: CONTENT_W - indent - 16, lineGap: 1.5 });
          pdf.y = Math.max(pdf.y + 8, startY + estH + 4);
          continue;
        }
      }
    }

    // 1) Draw Brivoson Branded Letterhead on Page 1, then Render Document Markdown Body
    drawBrivosonLetterhead(pdf, docRecord);
    const mdSource = String(docRecord.content_md || '').replace(/<!--\s*contract-signers\s*:[\s\S]*?-->\s*/gi, '');
    const tokens = marked.lexer(mdSource, { gfm: true, breaks: true });
    renderTokens(tokens, 0);

    // 2) If any signers were not explicitly placed via {{signature:<key>}}, append a clean Execution Block
    const unplacedSigners = signers.filter((s) => !placedSigKeys.has(String(s.signer_key || '').toLowerCase()));
    if (unplacedSigners.length > 0) {
      ensureSpace(100);
      pdf.moveDown(0.8);
      pdf
        .save()
        .moveTo(MARGIN_X, pdf.y)
        .lineTo(MARGIN_X + CONTENT_W, pdf.y)
        .lineWidth(0.75)
        .strokeColor(COLORS.border)
        .stroke()
        .restore();
      pdf.y += 10;
      pdf.font('Helvetica-Bold').fontSize(12).fillColor(COLORS.ink).text('ELECTRONIC SIGNATURES', MARGIN_X, pdf.y);
      pdf.moveDown(0.5);

      for (const s of unplacedSigners) {
        ensureSpace(72);
        const blockY = pdf.y;
        pdf
          .font('Helvetica-Bold')
          .fontSize(10)
          .fillColor(COLORS.ink)
          .text(`${s.name}${s.role_label ? ` — ${s.role_label}` : ''}`, MARGIN_X, blockY);
        pdf.font('Helvetica').fontSize(8.5).fillColor(COLORS.muted).text(s.email, MARGIN_X, pdf.y + 1);
        const sigY = pdf.y + 4;
        const usedH = drawSignatureBox(s.signer_key, MARGIN_X, sigY, 260, 30);
        pdf.y = sigY + usedH + 10;
      }
    }

    // 3) Append Certificate of Completion / Audit Trail Page
    pdf.addPage();
    const bannerY = MARGIN_TOP - 8;
    pdf.save().rect(MARGIN_X, bannerY, CONTENT_W, 52).fill(COLORS.ink).restore();
    pdf
      .save()
      .rect(MARGIN_X, bannerY, 4, 52)
      .fill(docRecord.status === 'completed' ? COLORS.green : COLORS.accent)
      .restore();
    drawBrivosonSeal(pdf, MARGIN_X + 14, bannerY + 12, 28);
    pdf
      .font('Helvetica-Bold')
      .fontSize(13)
      .fillColor('#ffffff')
      .text('CERTIFICATE OF COMPLETION', MARGIN_X + 52, bannerY + 11, { characterSpacing: 0.6 });
    pdf
      .font('Helvetica')
      .fontSize(8.2)
      .fillColor('#cbd5e1')
      .text(
        'Brivoson LLC Electronic Signature Record  •  ESIGN Act & Texas UETA Tamper-Evident Audit Trail',
        MARGIN_X + 52,
        bannerY + 29
      );

    pdf.y = bannerY + 66;

    const summaryRows = [
      ['Document Title', docRecord.title || '—'],
      ['Document ID', docRecord.doc_key || '—'],
      ['Status', String(docRecord.status || 'draft').toUpperCase()],
      ['Created', `${formatUtcFull(docRecord.created_at)} by @${docRecord.created_by || 'system'}`],
      ['Sent for Signature', formatUtcFull(docRecord.sent_at)],
      ['Completed', formatUtcFull(docRecord.completed_at)],
      ['Document SHA-256', docRecord.content_sha256 || '(Draft — not yet locked)'],
    ];

    for (const [k, v] of summaryRows) {
      const y = pdf.y;
      pdf.font('Helvetica-Bold').fontSize(8.5).fillColor(COLORS.muted).text(k, MARGIN_X, y, { width: 120 });
      pdf.font(k === 'Document SHA-256' ? 'Courier' : 'Helvetica').fontSize(k === 'Document SHA-256' ? 7.5 : 8.8).fillColor(COLORS.ink).text(v, MARGIN_X + 125, y, {
        width: CONTENT_W - 125,
      });
      pdf.y = Math.max(pdf.y + 4, y + 16);
    }

    pdf.moveDown(0.6);
    pdf.font('Helvetica-Bold').fontSize(11).fillColor(COLORS.ink).text('Signer Verification Records', MARGIN_X, pdf.y);
    pdf.moveDown(0.4);

    for (const s of signers) {
      ensureSpace(96);
      const cardY = pdf.y;
      const cardH = 88;
      pdf.save().rect(MARGIN_X, cardY, CONTENT_W, cardH).lineWidth(0.6).strokeColor(COLORS.border).stroke().restore();

      const leftW = 310;
      pdf
        .font('Helvetica-Bold')
        .fontSize(9.5)
        .fillColor(COLORS.ink)
        .text(`${s.name}${s.role_label ? ` (${s.role_label})` : ''}`, MARGIN_X + 10, cardY + 8, { width: leftW });
      pdf
        .font('Helvetica')
        .fontSize(8)
        .fillColor(COLORS.muted)
        .text(`Email: ${s.email}  |  Status: ${String(s.status || 'pending').toUpperCase()}`, MARGIN_X + 10, cardY + 22, {
          width: leftW,
        });
      pdf
        .font('Helvetica')
        .fontSize(7.8)
        .fillColor(COLORS.body)
        .text(
          [
            `Viewed: ${formatUtcFull(s.viewed_at)}`,
            `Signed: ${formatUtcFull(s.signed_at)}`,
            `IP Address: ${s.signed_ip || '—'}`,
            `ESIGN Consent: ${s.consent_accepted ? 'Accepted electronically' : 'Not yet accepted'}`,
          ].join('\n'),
          MARGIN_X + 10,
          cardY + 35,
          { width: leftW, lineGap: 1.5 }
        );

      const rightX = MARGIN_X + leftW + 18;
      const rightW = CONTENT_W - leftW - 28;
      const img = signerImages.get(String(s.signer_key || '').toLowerCase());
      if (s.status === 'signed' && img) {
        try {
          pdf.image(img, rightX, cardY + 12, { fit: [rightW, 44], align: 'center', valign: 'center' });
        } catch {
          // ignore
        }
        pdf
          .font('Courier')
          .fontSize(6.5)
          .fillColor(COLORS.muted)
          .text(`Sig SHA-256: ${(s.signature_sha256 || '').slice(0, 20)}…`, rightX, cardY + 64, { width: rightW });
      } else {
        pdf
          .font('Helvetica-Oblique')
          .fontSize(8.5)
          .fillColor(COLORS.muted)
          .text(s.status === 'declined' ? 'Declined' : 'Awaiting Signature', rightX, cardY + 34, {
            width: rightW,
            align: 'center',
          });
      }

      pdf.y = cardY + cardH + 8;
    }

    if (events.length > 0) {
      ensureSpace(60);
      pdf.moveDown(0.4);
      pdf.font('Helvetica-Bold').fontSize(10).fillColor(COLORS.ink).text('Audit Timeline', MARGIN_X, pdf.y);
      pdf.moveDown(0.3);
      for (const ev of events.slice(0, 25)) {
        ensureSpace(16);
        const line = `${formatUtcFull(ev.created_at)}  •  ${ev.event_type.toUpperCase()}  •  ${ev.actor || 'system'}${ev.ip ? ` (${ev.ip})` : ''}`;
        pdf.font('Courier').fontSize(7.4).fillColor(COLORS.body).text(line, MARGIN_X, pdf.y, { width: CONTENT_W });
      }
    }

    // 4) Stamp headers, footers, page numbers, and optional DRAFT watermark across all buffered pages
    const range = pdf.bufferedPageRange();
    const isCompleted = docRecord.status === 'completed';
    const shortHash = docRecord.content_sha256 ? docRecord.content_sha256.slice(0, 12) : 'DRAFT';

    for (let i = range.start; i < range.start + range.count; i++) {
      pdf.switchToPage(i);
      // Temporarily zero bottom margin so stamping headers/footers/watermarks never triggers auto-pagination.
      const prevBottomMargin = pdf.page.margins.bottom;
      pdf.page.margins.bottom = 0;

      if (!isCompleted) {
        pdf.save();
        pdf.translate(PAGE_W / 2, PAGE_H / 2);
        pdf.rotate(-38);
        const wmText =
          docRecord.status === 'voided'
            ? 'VOIDED'
            : docRecord.status === 'pending'
              ? 'IN PROGRESS — AWAITING ALL SIGNATURES'
              : 'DRAFT — NOT EXECUTED';
        pdf
          .font('Helvetica-Bold')
          .fontSize(docRecord.status === 'pending' ? 30 : 44)
          .fillColor(COLORS.watermark)
          .fillOpacity(0.32)
          .text(wmText, -260, -22, {
            width: 520,
            align: 'center',
            lineBreak: false,
          });
        pdf.restore();
      }

      // Header (pages 2+ so page 1 showcases the Brivoson letterhead cleanly)
      if (i > range.start) {
        pdf
          .font('Helvetica-Bold')
          .fontSize(7.5)
          .fillColor(COLORS.ink)
          .text('BRIVOSON LLC', MARGIN_X, 24, { width: 110, characterSpacing: 0.8, lineBreak: false });
        pdf
          .font('Helvetica')
          .fontSize(7.5)
          .fillColor(COLORS.muted)
          .text(`${docRecord.doc_key}  •  ${docRecord.title || ''}`, MARGIN_X + 110, 24, {
            width: CONTENT_W - 110,
            align: 'right',
            lineBreak: false,
            ellipsis: true,
          });
        pdf
          .save()
          .moveTo(MARGIN_X, 37)
          .lineTo(MARGIN_X + CONTENT_W, 37)
          .lineWidth(0.4)
          .strokeColor(COLORS.borderSoft)
          .stroke()
          .restore();
      }

      // Footer
      const footerY = PAGE_H - 32;
      pdf
        .save()
        .moveTo(MARGIN_X, footerY - 6)
        .lineTo(MARGIN_X + CONTENT_W, footerY - 6)
        .lineWidth(0.4)
        .strokeColor(COLORS.border)
        .stroke()
        .restore();

      pdf
        .font('Helvetica')
        .fontSize(7.4)
        .fillColor(COLORS.muted)
        .text(
          `Brivoson LLC  •  brivoson.com  |  Envelope: ${docRecord.doc_key}  |  Hash: ${shortHash}`,
          MARGIN_X,
          footerY,
          { width: CONTENT_W - 80, lineBreak: false }
        );
      pdf
        .font('Helvetica')
        .fontSize(7.5)
        .fillColor(COLORS.muted)
        .text(`Page ${i + 1} of ${range.count}`, MARGIN_X + CONTENT_W - 75, footerY, {
          width: 75,
          align: 'right',
          lineBreak: false,
        });

      pdf.page.margins.bottom = prevBottomMargin;
    }

    pdf.end();
  });
}

module.exports = { renderPdfBuffer };
