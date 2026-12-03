'use strict';
/* The print view of one contract: a clean page the owner or the client can print or save as a PDF.
   It follows the design of his service agreement (client-documents skill, reference/contract-template.html): petrol blue,
   dark masthead, numbered clauses, hairline rules. The petrol blue is his brand and is not taken from any client. */
const C = require('../public/contract-text.js');

const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const inline = (line) => C.runs(line).map((r) => (r.bold ? '<strong>' + esc(r.text) + '</strong>' : esc(r.text))).join('');

/* "Reference: X" style lines at the top of the body become the masthead meta row */
function split(body) {
  const blocks = C.parse(body);
  const meta = [];
  while (blocks.length && blocks[0].t === 'p' && /^(Reference|Date|Project total): /.test(blocks[0].text)) {
    const m = /^([^:]+): (.*)$/.exec(blocks.shift().text);
    meta.push([m[1], m[2]]);
  }
  return { meta, blocks };
}

function page(c, clientName) {
  const { meta, blocks } = split(c.body);
  const ref = (meta.find((m) => m[0] === 'Reference') || [])[1] || '';
  const main = blocks.map((b) => {
    if (b.t === 'h') { const m = /^(\d+)\.\s+(.*)$/.exec(b.text); return '<h2>' + (m ? '<span class="n">' + esc(m[1]) + '.</span>' + esc(m[2]) : esc(b.text)) + '</h2>'; }
    if (b.t === 'ul') return '<ul>' + b.items.map((i) => '<li>' + inline(i) + '</li>').join('') + '</ul>';
    return '<p>' + inline(b.text) + '</p>';
  }).join('\n');
  const signed = c.status === 'signed';
  const sig = '<div class="sig-grid">'
    + '<div class="sig-block"><div class="who">Service Provider</div><div class="who-name">SitesByNjabulo, Owner</div>'
    + '<div class="rec">' + (c.sent_at ? 'Issued to the Client on ' + esc(C.longDateTimeUtc(c.sent_at)) + '.' : 'Not issued yet.') + '</div></div>'
    + '<div class="sig-block"><div class="who">Client</div><div class="who-name">' + esc(clientName) + '</div>'
    + (signed
      ? '<div class="typed">' + esc(c.signed_name) + '</div><div class="rec">Signed on ' + esc(C.longDateTimeUtc(c.signed_at)) + ' by typing a full name and ticking "I have read and I agree".</div>'
        + (c.body_hash ? '<div class="rec fp">Text fingerprint (SHA-256): ' + esc(c.body_hash) + '</div>' : '')
      : '<div class="rec">Not signed yet.</div>')
    + '</div></div>';
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><meta name="robots" content="noindex">
<title>${esc(c.title)} | SitesByNjabulo</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Archivo+Black&family=Fraunces:opsz,wght@9..144,600&family=Manrope:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>
:root{--brand:#2D5B75;--brand-dark:#123249;--ink:#091329;--tint:#F3F9FC;--mid:#A8CCE0;--body-text:#374151;--muted:#6B7280;--border:#E5E7EB;--paper:#FFFFFF}
*{margin:0;padding:0;box-sizing:border-box}
html{-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{font-family:'Manrope',system-ui,sans-serif;color:var(--body-text);background:#E8ECF0;font-size:10pt;line-height:1.55}
.print-bar{position:sticky;top:0;z-index:5;background:var(--ink);color:#fff;display:flex;gap:12px;align-items:center;justify-content:space-between;padding:12px 20px;font-size:13px}
.print-bar button{font:700 13px 'Manrope',sans-serif;background:var(--brand);color:#fff;border:0;border-radius:6px;padding:10px 18px;min-height:44px;cursor:pointer}
.sheet{max-width:210mm;margin:24px auto;background:var(--paper);box-shadow:0 8px 32px rgba(9,19,41,.14)}
.masthead{background:var(--ink);color:#fff;padding:9mm 18mm 8mm;border-bottom:2.5px solid var(--brand)}
.mast-top{display:flex;justify-content:space-between;align-items:center;gap:10px}
.wordmark{font-family:'Archivo Black',sans-serif;font-size:14px;color:#fff}.wordmark span{color:var(--mid)}
.doc-tag{font-size:9px;font-weight:800;letter-spacing:.3em;text-transform:uppercase;color:var(--mid)}
h1{margin-top:8mm;font-family:'Fraunces',Georgia,serif;font-weight:600;font-size:22pt;line-height:1.12;color:#fff;overflow-wrap:anywhere}
.mast-sub{margin-top:2mm;color:rgba(255,255,255,.7);font-weight:500}
.meta-row{display:flex;flex-wrap:wrap;gap:4mm 12mm;margin-top:7mm;border-top:1px solid rgba(255,255,255,.14);padding-top:3.5mm}
.meta-item .k{display:block;font-size:7.5px;font-weight:800;letter-spacing:.2em;text-transform:uppercase;color:rgba(168,204,224,.85);margin-bottom:.8mm}
.meta-item .v{color:#fff;font-weight:600}
.inner{padding:2mm 18mm 12mm}
h2{margin:7mm 0 2.5mm;font-family:'Fraunces',Georgia,serif;font-weight:600;font-size:12.5pt;color:var(--ink)}
h2 .n{font-family:'Archivo Black',sans-serif;font-size:9pt;color:var(--brand);margin-right:2.5mm}
p{margin-bottom:2mm;max-width:168mm}
ul{margin:0 0 2mm;padding-left:5mm}li{margin-bottom:1.2mm}li::marker{color:var(--brand)}
.sig-grid{display:grid;grid-template-columns:1fr 1fr;gap:14mm;margin-top:9mm}
.sig-block{border-top:2px solid var(--brand);padding-top:3.5mm}
.who{font-size:7.5px;font-weight:800;letter-spacing:.22em;text-transform:uppercase;color:var(--brand);margin-bottom:1mm}
.who-name{font-weight:800;color:var(--ink);font-size:10pt;margin-bottom:4mm;overflow-wrap:anywhere}
.typed{font-family:'Fraunces',Georgia,serif;font-size:15pt;color:var(--ink);border-bottom:1.5px solid var(--ink);padding-bottom:1mm;margin-bottom:2mm;overflow-wrap:anywhere}
.rec{font-size:8.5pt;color:var(--muted)}.fp{margin-top:1.5mm;word-break:break-all;font-size:7pt}
.foot{margin-top:10mm;padding-top:3mm;border-top:1px solid var(--border);display:flex;justify-content:space-between;gap:10px;font-size:8pt;color:var(--muted)}
.foot b{color:var(--brand);letter-spacing:.06em}
@media (max-width:600px){.masthead,.inner{padding-left:6mm;padding-right:6mm}.sig-grid{grid-template-columns:1fr;gap:8mm}.sheet{margin:0}}
@page{size:A4;margin:12mm}
@media print{body{background:#fff}.print-bar{display:none}.sheet{margin:0;box-shadow:none;max-width:none}.masthead{padding-left:10mm;padding-right:10mm}.inner{padding-left:10mm;padding-right:10mm}h2,.sig-grid{break-inside:avoid}}
</style></head><body>
<div class="print-bar"><div>Use the button to print this agreement or save it as a PDF.</div><button type="button" id="print-btn">Print or save as PDF</button></div>
<div class="sheet">
  <div class="masthead">
    <div class="mast-top"><div class="wordmark">Sites<span>By</span>Njabulo</div><div class="doc-tag">Service Agreement</div></div>
    <h1>${esc(c.title)}</h1>
    <div class="mast-sub">SitesByNjabulo &amp; ${esc(clientName)}</div>
    <div class="meta-row">${meta.map((m) => '<div class="meta-item"><span class="k">' + esc(m[0]) + '</span><span class="v">' + esc(m[1]) + '</span></div>').join('')}</div>
  </div>
  <div class="inner">
${main}
${sig}
    <div class="foot"><b>SITESBYNJABULO</b><span>Agreement ${esc(ref)} &middot; Version ${esc(c.version)}${c.status === 'void' ? ' &middot; VOID' : ''}</span></div>
  </div>
</div>
<script>document.getElementById('print-btn').addEventListener('click',function(){window.print()});</script>
</body></html>`;
}

module.exports = { page, esc };
