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
     * Clause 9 ends with one sentence saying that typing the name and ticking the box is the signature. The printed
       template has signature lines instead.
   Tokens are written {like_this}. A token with no value becomes a visible blank, "[FILL IN: ...]", that the owner has to
   replace before the contract can be sent. */
const C = require('../public/contract-text.js');

const OWNER_NAME = 'Njabulo';
const CURRENCY_WORDS = 'US dollars'; // change this one line for another currency, and the $ in money() below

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
## 7. Timeline
The planned start date is {start_date}.
The estimated timeline is {timeline} from the deposit and the Client's brand assets to launch. Delays in receiving the brand assets, company details or feedback from the Client will extend this timeline by the same amount of time.
## 8. Payment Terms
- **Total project fee:** {price} (once off, in ${CURRENCY_WORDS}).
- **Deposit:** A 50% deposit of {half} is required upfront, before any work begins.
- **Balance:** The remaining {half} is due on launch, before final handover.
## 9. Agreement
By signing below, both parties confirm that they understand and accept the terms set out in this agreement, and that this document reflects the full scope of the project described above.
The Client signs by typing their full name and ticking "I have read and I agree". This counts as the Client's signature on this agreement.
`;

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
    reference: initials(client.business_name) + '-' + today.slice(0, 4) + '-A' + String(version).padStart(2, '0'),
  };
  const hint = { client_name: 'client name', business_name: 'business name', package: 'package', price: 'price', half: 'price (to work out the deposit)', start_date: 'start date', ...BLANK_HINTS };
  const body = TEMPLATE.replace(/\{(\w+)\}/g, (all, key) => {
    const val = v[key];
    return val ? String(val).replace(/\r?\n/g, ' ') : C.blankMarker(hint[key] || key);
  });
  return { title: client.business_name + ' Service Agreement', body };
}

module.exports = { TEMPLATE, build, money, initials, OWNER_NAME, CURRENCY_WORDS, BLANK_HINTS };
