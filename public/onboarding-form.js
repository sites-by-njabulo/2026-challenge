/* The client onboarding form: ONE definition, used by the server (require) and the browser (window.OnboardingForm).
   To change a question, a hint or a section, edit this file and nothing else. The portal form, the owner's read-only view,
   the "copy as text" button and the server checks all read from SECTIONS below.

   Question types:
     text     short answer (one line)         long     longer answer (several lines)
     choice   pick one (tap again to clear)   multi    pick any number
     yesno    Yes or No                       links    list of links, `max` of them (links only, no uploads)
     list     list of short items, `max` lines
   Options on a question: id, type, label, hint, required, max, options, placeholder, inputType, alt.
   `alt` is an extra tick box next to the question ("Not sure yet"). Its answer is saved under id + '__alt'.
   The copy rules for this text: short sentences, no dashes, never the word "cost", no jargon without a one line explanation. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OnboardingForm = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const NOT_SURE = 'Not sure yet';

  const SECTIONS = [
    {
      id: 'about', title: 'About your business',
      why: 'This goes at the top of your site and on your contact page. It helps customers know who you are and how to reach you.',
      questions: [
        { id: 'business_name', type: 'text', label: 'Business name, the way customers know it', required: true, max: 120 },
        { id: 'legal_name', type: 'text', label: 'Legal business name', hint: 'The full name your business is registered under. We put it on your privacy policy and terms pages.', alt: 'Same as my business name', max: 120 },
        { id: 'owner_name', type: 'text', label: 'Your name (the owner)', required: true, max: 120 },
        { id: 'phone', type: 'text', inputType: 'tel', label: 'Main phone number to show on the site', hint: 'This is the number people tap to call you. It goes at the top of every page.', required: true, max: 40 },
        { id: 'email', type: 'text', inputType: 'email', label: 'Email where new customer messages should go', hint: 'When someone fills in the contact form, the message is sent here.', required: true, max: 200 },
        { id: 'address', type: 'text', label: 'Business address', hint: 'Shown on your contact page and in the footer.', alt: 'I work from home, do not show my address', max: 300 },
        { id: 'year_started', type: 'text', inputType: 'numeric', label: 'Year you started', hint: 'Years in business is a good thing to show.', alt: NOT_SURE, max: 10 },
        { id: 'what_you_do', type: 'text', label: 'In one sentence, what do you do?', hint: 'For example: We repair and replace water heaters for homeowners in Boise.', max: 300 },
        { id: 'licence', type: 'text', label: 'Licence and insurance numbers you want shown', hint: 'Optional. Showing these helps customers trust you. Skip this if you would rather not.', max: 300 },
      ],
    },
    {
      id: 'services', title: 'Your services',
      why: 'Your site is built around the work you want more of. This tells us what to put first.',
      questions: [
        { id: 'services', type: 'list', label: 'List your services', hint: 'One service on each line. Add as many as you offer.', placeholder: 'For example: Water heater repair', required: true, max: 25 },
        { id: 'top_services', type: 'list', label: 'Which 1 to 3 services make you the most money?', hint: 'We put these first so they get the most attention.', placeholder: 'For example: Water heater replacement', max: 3 },
        { id: 'unwanted_services', type: 'list', label: 'Services you do NOT want more of', hint: 'Jobs you only take because you have to. We will keep them out of the spotlight.', placeholder: 'For example: Small repair jobs', max: 6 },
        { id: 'emergency', type: 'yesno', label: 'Do you offer emergency or 24/7 service?', hint: 'Emergency service can bring in urgent calls, so we show it clearly.' },
        { id: 'emergency_hours', type: 'text', label: 'If yes, what hours?', placeholder: 'For example: 24 hours, 7 days a week', max: 200 },
        { id: 'show_prices', type: 'choice', label: 'Do you want prices shown on the site?', hint: 'A price range can bring in callers who are ready to book. It is your choice.', options: ['Yes, show prices', 'Ranges only', 'No, do not show prices'], alt: NOT_SURE },
      ],
    },
    {
      id: 'where', title: 'Where you work',
      why: 'People search for a service in their own town. This helps your site show up for the places you want jobs in.',
      questions: [
        { id: 'main_city', type: 'text', label: 'Your main city', hint: 'The city your business is based in or serves most.', required: true, max: 120 },
        { id: 'other_cities', type: 'list', label: 'Other cities and towns you serve', hint: 'One on each line.', placeholder: 'For example: Meridian', max: 30 },
        { id: 'drive_distance', type: 'text', label: 'How far will you drive for a job?', hint: 'For example: 30 miles from my main city.', alt: NOT_SURE, max: 200 },
        { id: 'zip_codes', type: 'long', label: 'Zip codes you want to focus on', hint: 'Optional. Separate them with commas.', max: 600 },
        { id: 'no_service_areas', type: 'long', label: 'Any areas you do not serve?', max: 600 },
      ],
    },
    {
      id: 'customers', title: 'Your customers and what makes you different',
      why: 'We use your own reasons to write your pages, so the site sounds like you and answers what customers worry about.',
      questions: [
        { id: 'best_customer', type: 'multi', label: 'Who is your best customer?', hint: 'Pick all that fit.', options: ['Homeowners', 'Landlords and property managers', 'Businesses', 'Builders and contractors', 'Someone else'] },
        { id: 'best_customer_notes', type: 'long', label: 'Tell us more about your best customer', hint: 'Optional. What kind of job, and what do they care about most?', max: 1500 },
        { id: 'why_choose', type: 'list', label: 'Why do people pick you over the next company?', hint: 'Give up to 5 reasons. Think about what customers say after a job.', placeholder: 'For example: We show up on time', max: 5 },
        { id: 'warranty', type: 'text', label: 'Warranty or guarantee you offer', hint: 'For example: 1 year on all labor.', alt: 'I do not offer one', max: 300 },
        { id: 'owned', type: 'multi', label: 'Which of these describe your business?', hint: 'Pick all that fit. Customers like to know who they are hiring.', options: ['Family owned', 'Veteran owned', 'Locally owned'] },
        { id: 'competitors', type: 'long', label: 'Your top competitors, or companies you want to beat', hint: 'Optional. Names or links are fine.', max: 1500 },
      ],
    },
    {
      id: 'look', title: 'Your look',
      why: 'This keeps your site looking like your business, with your colors and your style.',
      questions: [
        { id: 'has_logo', type: 'choice', label: 'Do you have a logo?', options: ['Yes, I have one', 'No', 'I need one'] },
        { id: 'logo_link', type: 'links', label: 'Link to your logo', hint: 'Put the file in Google Drive or Dropbox, then paste the share link here. Make sure anyone with the link can open it.', max: 1 },
        { id: 'colours', type: 'text', label: 'Your brand colors', hint: 'Color names like navy and orange work. So do color codes like #1A3C5E.', alt: 'Pick for me', max: 200 },
        { id: 'liked_sites', type: 'links', label: 'Websites you like', hint: 'Add up to 3 links. They can be from any kind of business.', max: 3 },
        { id: 'liked_why', type: 'long', label: 'What do you like about those sites?', hint: 'For example: the big photos, or how easy it is to call.', max: 1500 },
        { id: 'dislikes', type: 'long', label: 'Anything you hate or never want on your site?', max: 1500 },
      ],
    },
    {
      id: 'proof', title: 'Photos and proof',
      why: 'Your own photos and your happy customers do more than anything else to win new work.',
      questions: [
        { id: 'photos_link', type: 'links', label: 'Link to a folder with your best work photos', hint: 'Before and after shots, your trucks, your crew and finished jobs. Your own photos work better than stock photos. Use Google Drive, Dropbox or similar.', max: 3 },
        { id: 'team_photo', type: 'choice', label: 'Do you have a photo of you and your team?', options: ['Yes', 'No', 'I will send one'] },
        { id: 'gbp_link', type: 'links', label: 'Link to your Google Business Profile', hint: 'This is your listing on Google Maps. Search your business name on Google, open your listing and copy the link.', alt: NOT_SURE, max: 1 },
        { id: 'reviews_links', type: 'links', label: 'Links to your reviews', hint: 'Google, Facebook, Yelp or anywhere else customers review you. Up to 5 links.', max: 5 },
        { id: 'customer_comments', type: 'long', label: '3 customer comments you are proud of', hint: 'Paste them here. We may show them on your site.', max: 3000 },
        { id: 'awards', type: 'long', label: 'Certifications or awards', hint: 'Optional.', max: 1500 },
        { id: 'video_link', type: 'links', label: 'Any video you want on the site', hint: 'Paste a link, for example a YouTube or Facebook video.', max: 2 },
      ],
    },
    {
      id: 'online', title: 'Your online presence',
      why: 'This tells us what you already have, so we connect it instead of starting from nothing.',
      questions: [
        { id: 'current_site', type: 'text', label: 'Your current website address', hint: 'For example: yourbusiness.com', alt: 'I do not have one', max: 300 },
        { id: 'domain_owner', type: 'choice', label: 'Who controls your domain name?', hint: 'Your domain is your web address, like yourbusiness.com. It is whoever you pay for it each year. Do not type any login details here.', options: ['GoDaddy', 'Namecheap', 'Another company', 'I do not have a domain', 'Not sure'] },
        { id: 'has_gbp', type: 'choice', label: 'Do you already have a Google Business Profile?', hint: 'It is the box that shows your business on Google Maps and Google search.', options: ['Yes', 'No', 'Not sure'] },
        { id: 'social_links', type: 'links', label: 'Your Facebook, Instagram, Yelp and other pages', hint: 'Add up to 5 links.', max: 5 },
      ],
    },
    {
      id: 'reach', title: 'How customers reach you',
      why: 'The site is built to push visitors toward one next step. This tells us which one to make the easiest.',
      questions: [
        { id: 'first_action', type: 'choice', label: 'What should visitors do first?', options: ['Call me', 'Ask for a quote', 'Book online', 'Text me'] },
        { id: 'lead_handler', type: 'text', label: 'Who answers new customer messages, and how fast?', hint: 'For example: I do, within 10 minutes during work hours.', max: 300 },
        { id: 'hours', type: 'long', label: 'Your business hours', hint: 'For example: Monday to Friday, 7 AM to 5 PM.', max: 600 },
        { id: 'booking_tool', type: 'choice', label: 'Do you use a booking or job tool?', hint: 'This is software for scheduling jobs and sending quotes.', options: ['Jobber', 'ServiceTitan', 'Housecall Pro', 'Another one', 'None'] },
        { id: 'call_tracking', type: 'choice', label: 'Do you use a tracking phone number?', hint: 'A tracking number is an extra phone number that counts how many calls come from a certain place, like your website. If you use one, we need to keep it working.', options: ['Yes', 'No', 'Not sure'] },
      ],
    },
    {
      id: 'goals', title: 'Goals and final details',
      why: 'This is how we know what a good result looks like for you.',
      questions: [
        { id: 'win_6_months', type: 'long', label: 'What would make this website a win for you in 6 months?', hint: 'For example: 10 more calls a week, or only the jobs I want.', max: 3000 },
        { id: 'get_right', type: 'long', label: 'The one thing you want us to get exactly right', max: 1500 },
        { id: 'approver', type: 'text', label: 'Who approves the design and the final site?', hint: 'Give a name.', max: 200 },
        { id: 'approver_only', type: 'yesno', label: 'Is it only you?' },
        { id: 'best_times', type: 'text', label: 'Best days and times to reach you', max: 300 },
        { id: 'contact_pref', type: 'choice', label: 'How do you like to be contacted?', options: ['Text', 'Email', 'Call'] },
        { id: 'anything_else', type: 'long', label: 'Anything else we should know?', max: 3000 },
      ],
    },
  ];

  const QUESTIONS = {};
  for (const s of SECTIONS) for (const q of s.questions) { q.section = s.id; QUESTIONS[q.id] = q; }
  const ALL = SECTIONS.flatMap((s) => s.questions);

  const MAX_TEXT = { text: 300, long: 3000 };
  const str = (v, max) => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max) : '');
  const altKey = (q) => q.id + '__alt';

  /* Turn whatever came in into clean answers. Unknown questions are dropped, wrong shapes become empty. Never throws. */
  function cleanAnswers(input) {
    const out = {};
    if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
    for (const q of ALL) {
      const v = input[q.id];
      let val = null;
      if (q.type === 'text') val = str(v, q.max || MAX_TEXT.text);
      else if (q.type === 'long') val = str(v, q.max || MAX_TEXT.long);
      else if (q.type === 'choice') val = typeof v === 'string' && (q.options || []).includes(v) ? v : '';
      else if (q.type === 'yesno') val = v === 'yes' || v === 'no' ? v : '';
      else if (q.type === 'multi') val = (Array.isArray(v) ? v : []).filter((x) => typeof x === 'string' && (q.options || []).includes(x)).filter((x, i, a) => a.indexOf(x) === i);
      else if (q.type === 'links') val = (Array.isArray(v) ? v : []).map((x) => str(x, 500)).filter(Boolean).slice(0, q.max || 5);
      else if (q.type === 'list') val = (Array.isArray(v) ? v : []).map((x) => str(x, 200)).filter(Boolean).slice(0, q.max || 20);
      if (val !== null && !(Array.isArray(val) ? val.length === 0 : val === '')) out[q.id] = val;
      if (q.alt && input[altKey(q)] === 'yes') out[altKey(q)] = 'yes';
    }
    return out;
  }

  function isAnswered(q, a) {
    if (q.alt && a && a[altKey(q)] === 'yes') return true;
    const v = a && a[q.id];
    return Array.isArray(v) ? v.length > 0 : !!v;
  }
  /* Required questions that are still empty. */
  function missingRequired(a) {
    return ALL.filter((q) => q.required && !isAnswered(q, a)).map((q) => ({ id: q.id, label: q.label, section: q.section }));
  }
  /* How many questions in each section have an answer. */
  function progress(a) {
    return SECTIONS.map((s) => ({ id: s.id, total: s.questions.length, answered: s.questions.filter((q) => isAnswered(q, a)).length }));
  }
  /* The answer as plain words, or '' when there is none. */
  function answerText(q, a) {
    const parts = [];
    const v = a && a[q.id];
    if (q.type === 'yesno') { if (v) parts.push(v === 'yes' ? 'Yes' : 'No'); }
    else if (Array.isArray(v)) { if (v.length) parts.push(q.type === 'list' ? v.join('\n') : v.join(', ')); }
    else if (v) parts.push(v);
    if (q.alt && a && a[altKey(q)] === 'yes') parts.push(q.alt);
    return parts.join(q.type === 'list' ? '\n' : ' | ');
  }
  /* Everything as copyable text. */
  function toText(a, title) {
    const lines = [];
    if (title) lines.push(title, '');
    for (const s of SECTIONS) {
      lines.push(s.title.toUpperCase());
      for (const q of s.questions) {
        const t = answerText(q, a);
        if (q.type === 'list' && t) lines.push(q.label, ...t.split('\n').map((x) => '  ' + x));
        else lines.push(q.label + ': ' + (t || '(no answer)'));
      }
      lines.push('');
    }
    return lines.join('\n').trim() + '\n';
  }
  /* A link that is safe to put in an href, or null. */
  function safeHref(v) {
    const t = String(v || '').trim();
    if (!t || /\s/.test(t)) return null;
    try {
      const u = new URL(/^https?:\/\//i.test(t) ? t : 'https://' + t);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
      if (!u.hostname.includes('.')) return null;
      return u.href;
    } catch (e) { return null; }
  }

  return { SECTIONS, QUESTIONS, ALL, NOT_SURE, altKey, cleanAnswers, isAnswered, missingRequired, progress, answerText, toText, safeHref };
});
