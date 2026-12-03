/* Contract text helpers, ONE file used by the server (require) and the browser (window.ContractText).
   Holds: the step order switch, the blank marker, the tiny text format the contracts are written in, and "contract as plain text".

   The text format (one line is one paragraph, empty lines are ignored):
     ## Heading          a numbered clause heading
     - item              a bullet (neighbouring bullets form one list)
     **bold**            bold words inside a line
     anything else       a paragraph
   Words in this file follow the copy rules: short plain sentences, no dashes, never the word "cost". */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ContractText = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ===== THE ORDER OF THE TWO STEPS (change it here and nowhere else) =====
     true  : Step 1 is the business questions, Step 2 is signing the agreement (the current decision).
     false : Step 1 is signing the agreement, Step 2 is the business questions.
     This only changes the step numbers and which banner is on top in the client portal. */
  const CONTRACT_AFTER_FORM = true;
  const STEP_FORM = CONTRACT_AFTER_FORM ? 1 : 2;
  const STEP_CONTRACT = CONTRACT_AFTER_FORM ? 2 : 1;

  /* The to-do that ticks itself when the client signs. */
  const SIGN_TASK_TITLE = 'Sign your agreement';
  const SIGN_TASK_DETAIL = 'Read it on your project page, type your full name and tick the box. It takes about 3 minutes.';

  const MAX_BODY = 40000, MAX_TITLE = 200, MAX_NAME = 120;

  /* A part the owner still has to fill in. The contract cannot be sent while any of these are left in the text. */
  const BLANK_RE = /\[FILL IN[^\]\n]*\]/g;
  const blankMarker = (what) => '[FILL IN: ' + what + ']';
  function blanks(body) { return String(body || '').match(BLANK_RE) || []; }

  /* body text -> blocks: { t: 'h' | 'p' | 'ul', text | items } */
  function parse(body) {
    const out = [];
    for (const raw of String(body || '').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      if (/^## /.test(line)) out.push({ t: 'h', text: line.slice(3).trim() });
      else if (/^- /.test(line)) {
        const last = out[out.length - 1];
        if (last && last.t === 'ul') last.items.push(line.slice(2).trim());
        else out.push({ t: 'ul', items: [line.slice(2).trim()] });
      } else out.push({ t: 'p', text: line });
    }
    return out;
  }
  /* a line split into [{ text, bold }] so callers can build safe elements (no HTML strings) */
  function runs(line) {
    const parts = String(line).split(/\*\*/);
    return parts.map((text, i) => ({ text, bold: i % 2 === 1 })).filter((r) => r.text !== '');
  }
  const plain = (line) => String(line).replace(/\*\*/g, '');

  const LONG_MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function longDate(key) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(key || ''));
    return m ? Number(m[3]) + ' ' + LONG_MONTH[Number(m[2]) - 1] + ' ' + m[1] : '';
  }
  /* "3 December 2026, 14:05 UTC" from an ISO time */
  function longDateTimeUtc(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return '';
    return longDate(d.toISOString().slice(0, 10)) + ', ' + d.toISOString().slice(11, 16) + ' UTC';
  }

  /* The whole contract as plain text, with the signing record at the end when it is signed. */
  function toText(c) {
    const lines = [String(c.title || '').toUpperCase(), ''];
    for (const b of parse(c.body)) {
      if (b.t === 'h') lines.push('', b.text.toUpperCase());
      else if (b.t === 'p') lines.push(plain(b.text));
      else for (const it of b.items) lines.push('  * ' + plain(it));
    }
    lines.push('', 'SIGNING RECORD');
    if (c.status === 'signed') {
      lines.push('Signed by: ' + c.signed_name, 'Signed on: ' + longDateTimeUtc(c.signed_at), 'Signed by typing a full name and ticking "I have read and I agree".');
      if (c.body_hash) lines.push('Text fingerprint (SHA-256): ' + c.body_hash);
    } else lines.push('Not signed yet.');
    return lines.join('\n') + '\n';
  }

  return { CONTRACT_AFTER_FORM, STEP_FORM, STEP_CONTRACT, SIGN_TASK_TITLE, SIGN_TASK_DETAIL, MAX_BODY, MAX_TITLE, MAX_NAME, BLANK_RE, blankMarker, blanks, parse, runs, plain, longDate, longDateTimeUtc, toText };
});
