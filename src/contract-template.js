'use strict';
/* THE DEFAULT CONTRACT TEXT, in one place.

   Source: Njabulo's own service agreement template (the client-documents skill: reference/contract-template.html and
   reference/standard-wording.md, rules from reference/lessons.md). The clauses and the wording are his, copied as they are.
   Wording rules that apply here: short plain sentences, no em or en dashes, never the word "cost", never "simple",
   "brand assets" and never "logo", exactly THREE legal pages. The satisfaction guarantee is OFF by default (he removed it on
   2026-12-01), so it is not in this text. If he ever wants it, add the clause by hand in the draft.

   What changed from the printed template, on purpose:
     * US clients: no POPIA, dollars instead of Rand (CURRENCY_WORDS below).
     * The party block names the client's contact person and has no job title (the client record has none).
     * Three lines at the top (reference, date, project total) carry what the printed masthead shows.
     * Clause 10 ends with one sentence saying that typing the name and ticking the box is the signature. The printed
       template has signature lines instead.
   Clauses 7 (Timeline And Delays) and 8 (Pausing the Project) carry the delay and pause terms. They are word for word the same as
   the skill's contract template and are ALWAYS in. The numbers are TERMS above. scripts/check-sync.js in the client-documents skill
   fails if this file and the skill drift apart. When a term changes, change the skill FIRST, then this file, then run check-sync.
   Tokens are written {like_this}. A token with no value becomes a visible blank, "[FILL IN: ...]", that the owner has to
   replace before the contract can be sent. */
const C = require('../public/contract-text.js');

const OWNER_NAME = 'Njabulo';
const CURRENCY_WORDS = 'US dollars'; // change this one line for another currency, and the $ in money() below

/* THE DELAY AND PAUSE NUMBERS, US dollars (the Rand numbers live in the client-documents skill, reference/terms.json, and the
   day counts are shared). Change a number here, then run the skill's scripts/check-sync.js: it fails if this and terms.json differ.
   Status 2026-12-03: delay_grace_days is his own (Sunray Body Store: more than 2 days, from the third day). The dollar fee, the free
   pause, the restart fee and the closing days are PROPOSED and wait for his yes. */
const TERMS = { delay_grace_days: 2, delay_fee: 10, pause_free_days: 14, restart_fee: 75, pause_close_days: 60 };
const ORDINALS = ['zeroth', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth', 'twentieth'];
const dayWord = (n) => n + (n === 1 ? ' day' : ' days');
/* the words that go into the delay and pause sentences, for one set of numbers (a custom deal passes its own set, see scripts/onboard-client.js) */
function termWords(t) {
  t = { ...TERMS, ...(t || {}) };
  return { delay_grace: dayWord(t.delay_grace_days), delay_from_day: ORDINALS[t.delay_grace_days + 1] || (t.delay_grace_days + 1) + 'th', delay_fee: money(t.delay_fee),
    pause_free: dayWord(t.pause_free_days), restart_fee: money(t.restart_fee), pause_close: dayWord(t.pause_close_days) };
}

/* The text. Keep a clause on its own `## ` line, one paragraph per line (see public/contract-text.js). */
const TEMPLATE = `Reference: {reference}
Date: {date}
Project total: {price} once off
## Parties
The Service Provider is SitesByNjabulo, represented by {owner_name}, Owner ("the Provider").
The Client is {business_name}, represented by {client_name} ("the Client").
## 1. Purpose of This Agreement
This agreement sets out the work the Provider will complete for the Client, the price, what each party is responsible for, and what is not included. By signing, both parties confirm they have read, understood, and agreed to all of the terms below.
## 2. Scope of Work
Package: {package}
The Provider will deliver the following:
- **A website of about {total_pages} pages** in the Client's brand: the home page, {service_pages} service pages, about {supporting_pages} supporting pages, and 3 legal pages.
- **A step-by-step form, WhatsApp and call-me-back,** with the full answers and every enquiry emailed to the Client.
- **Search basics and three legal pages:** a Privacy Policy, Terms of Use with the Client's company details, and a Cookie Policy.
## 3. Client Responsibilities
- The Client will send their brand assets and all company details in good time, give feedback promptly, and have a legal professional read the legal pages once before launch.
- The Client retains full ownership of, and full responsibility for, all content and images they supply for use on the website.
## 4. What Is Not Included
- **Domain name registration, paid advertising, ongoing content or social media, and a CRM.** Each can be arranged separately with its own estimate. This agreement does not include or obligate either party to any of them.
- **Legal advice.** The Provider is a web designer and not a lawyer. The legal pages are written by the Provider and are not legal advice.
## 5. Domain And Hosting
The domain name is the Client's to register and look after. It is not included, and the Provider is not responsible for it. Hosting is included at no charge while the website runs on the Provider's standard setup. If a feature later needs paid hosting, the Provider and the Client agree it first. Nothing is charged without the Client's yes.
## 6. Post-Launch Support
For the first month after launch, the Provider will make changes and updates to the website at no extra charge.
After the first month, if the Client wants ongoing monthly maintenance and updates, this can be arranged as a separate paid monthly retainer. This agreement does not include that ongoing service, and it does not obligate either party to enter into it.
## 7. Timeline And Delays
The planned start date is {start_date}.
The estimated timeline is {timeline} from the deposit and the Client's brand assets to launch. Delays in receiving the brand assets, company details or feedback from the Client extend this timeline by the same amount of time.
If the Client causes a delay of more than {delay_grace}, a delay fee of {delay_fee} per day applies from the {delay_from_day} day until the outstanding items or feedback are received. Any delay fee is added to the final balance and is due before handover.
## 8. Pausing the Project
The Client may pause the project by telling the Provider in writing. A message counts. A pause of up to {pause_free} is allowed once. It carries no charge and no delay fee, and the timeline moves by the same amount of time. The deposit is not refunded for a pause.
If a pause goes past {pause_free}, the Provider releases the build slot, which is the time set aside for the project, and a restart fee of {restart_fee} applies. The work restarts from the next available start date. The restart fee is due before the work starts again.
If the project stays paused for {pause_close}, it is closed. The Provider keeps the deposit for the work done and the time set aside. To continue, the Client and the Provider need a new agreement.
## 9. Payment Terms
- **Total project fee:** {price} (once off, in ${CURRENCY_WORDS}).
- **Deposit:** A 50% deposit of {half} is required upfront, before any work begins.
- **Balance:** The remaining {half} is due on launch, before final handover.
## 10. Agreement
By signing below, both parties confirm that they understand and accept the terms set out in this agreement, and that this document reflects the full scope of the project described above.
The Client signs by typing their full name and ticking "I have read and I agree". This counts as the Client's signature on this agreement.
`;

/* The lines of the two delay and pause clauses that carry a number, filled for one set of numbers. A custom deal (scripts/onboard-client.js)
   swaps the default lines for these. Returns { 'Timeline And Delays': [lines], 'Pausing the Project': [lines] }. */
function termClauseLines(t) {
  const w = termWords(t);
  const out = {};
  let title = null;
  for (const line of TEMPLATE.split('\n')) {
    const h = /^## \d+\.\s*(.*)$/.exec(line);
    if (h) { title = h[1].trim(); continue; }
    if ((title === 'Timeline And Delays' || title === 'Pausing the Project') && /\{(delay_|pause_|restart_)/.test(line)) (out[title] = out[title] || []).push(line.replace(/\{(\w+)\}/g, (all, k) => (w[k] != null ? w[k] : all)));
  }
  return out;
}

/* The values that cannot come from the client record. Each one is a blank until the owner decides. */
const BLANK_HINTS = {
  total_pages: 'total number of pages',
  service_pages: 'number of service pages',
  supporting_pages: 'number of supporting pages',
  timeline: 'timeline, for example 2 weeks',
};

const money = (n) => (n == null ? '' : '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 }));
const initials = (name) => {
  const words = String(name || '').replace(/&/g, ' ').split(/[^A-Za-z0-9]+/).filter(Boolean);
  const letters = words.filter((w) => !/^(and|the|of|co|llc|inc|ltd)$/i.test(w)).map((w) => w[0].toUpperCase()).join('');
  return (letters || 'CL').slice(0, 4);
};

/* Build the draft for one client. `client` is a row of the clients table, `today` is YYYY-MM-DD, `version` starts at 1. */
function build(client, today, version) {
  const price = client.price == null ? null : Number(client.price);
  const v = {
    owner_name: OWNER_NAME,
    client_name: client.name,
    business_name: client.business_name,
    package: client.package,
    price: price == null ? '' : money(price),
    half: price == null ? '' : money(price / 2),
    start_date: C.longDate(client.start_date),
    date: C.longDate(today),
    ...termWords(),
    reference: initials(client.business_name) + '-' + today.slice(0, 4) + '-A' + String(version).padStart(2, '0'),
  };
  const hint = { client_name: 'client name', business_name: 'business name', package: 'package', price: 'price', half: 'price (to work out the deposit)', start_date: 'start date', ...BLANK_HINTS };
  const body = TEMPLATE.replace(/\{(\w+)\}/g, (all, key) => {
    const val = v[key];
    return val ? String(val).replace(/\r?\n/g, ' ') : C.blankMarker(hint[key] || key);
  });
  return { title: client.business_name + ' Service Agreement', body };
}

module.exports = { TEMPLATE, build, money, initials, OWNER_NAME, CURRENCY_WORDS, BLANK_HINTS, TERMS, termWords, termClauseLines };
