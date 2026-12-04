/* The setup guides, ONE file used by the server (require) and the browser (window.Guides).
   The server only needs the keys (which guides and directories exist, which directory is optional). The browser draws the words.

   Copy rules for everything in this file: sixth-grade words, short sentences, one action per step, explain a technical term in the next
   sentence, no dashes (use a comma or a full stop), never the word "cost", never "simple" or "real" as filler.

   Text marks used in a line:  **bold**  for the name of a button or menu,  {email}  for the agency email.

   Steps verified against the official help pages in December 2026 are listed in the hand-over note. Anything marked "check" below was
   only seen in third party guides or community posts, so the words in the client text give a safe way out if the screen looks different. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Guides = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ===== WHO THE CLIENT ADDS (change it here and nowhere else) =====
     AGENCY_EMAIL must be a Google account (Gmail or Google Workspace) because Google only accepts invites sent to a Google account.
     The same address is used for Google, Yelp, Facebook, Apple and Bing invites. */
  const AGENCY_EMAIL = 'sitesbynjabulo@gmail.com';
  const AGENCY_FIRST = 'Sites';   // Apple asks for a first and last name when you invite someone
  const AGENCY_LAST = 'By Njabulo';
  const MIN_PER_DIRECTORY = 4;

  const T = (text) => String(text).replace(/\{email\}/g, AGENCY_EMAIL);

  /* ---------- the directories (citations). kind says how we get access:
       'adduser'  the site lets the client add another person
       'maybe'    the site may let the client add a person, but we could not confirm it, so the text gives the safe way out
       'shared'   the site has no add-person option, so the client sends the login the safe way
       'self'     the client keeps it alone and we need no access  ---------- */
  const DIRECTORIES = [
    { key: 'cit_bing', name: 'Bing Places', kind: 'adduser', optional: false,
      why: 'Bing runs a lot of voice assistants and AI search answers, and its listing is checked by hand before it goes live.',
      link: { label: 'Open Bing Places', href: 'https://www.bing.com/forbusiness' },
      steps: [
        'Open Bing Places and sign in. A free Microsoft account works. Make one on that page if you do not have one.',
        'Choose the option to **Import** your listing from **Google Business Profile**. Sign in to Google when it asks and allow it.',
        'Pick your business from the list. Bing copies your name, address, phone and hours, so they match Google.',
        'If Bing asks you to verify the listing, follow its steps. A profile that is already verified on Google is often verified on Bing right away.'],
      access: { text: 'Sign in to Bing Places and open your listing. At the top of the listing, click **Manage users**. Type {email} and click **Done**. Bing sends us an email. Your listing belongs to the Microsoft account that claimed it, so only that account can add us. If someone else claimed it, ask them to do this step. If you do not see **Manage users**, send us the login the safe way instead. The last guide shows how.' } },
    { key: 'cit_apple', name: 'Apple Business Connect', kind: 'adduser', optional: false,
      why: 'This is the listing that shows on Apple Maps, Siri and every iPhone.',
      link: { label: 'Open Apple Business Connect', href: 'https://businessconnect.apple.com' },
      steps: [
        'Open Apple Business Connect and sign in with your Apple Account. Apple has started to call it Apple Business. It is the same place. No Apple Account? Make a free one on that page.',
        'Add your business and search for it. If it is there already, choose to **claim** it. If it is not, add it and type your name, address, phone, website and hours exactly as they are on Google.',
        'Apple may call your business phone to check the listing is yours. Answer it and follow what it says.'],
      access: { text: 'Click **Team** in the side menu and choose to add a team member. Type the first name {first}, the last name {last} and the email {email}. For the role, choose **Company Manager**. If you do not see that role, choose **Administrator**. Then send the invite.' } },
    { key: 'cit_yelp', name: 'Yelp for Business', kind: 'adduser', optional: false,
      why: 'Yelp is one of the most used review sites for home service work, and Google reads it.',
      link: { label: 'Open Yelp for Business', href: 'https://biz.yelp.com' },
      steps: [
        'Open Yelp for Business and sign in. Make a free account if you do not have one.',
        'Search for your business. If it says **Unclaimed**, click **Claim this free business page**. If you cannot find it, choose the option to add it.',
        'Follow Yelp\'s steps to show the business is yours.',
        'Check that your name, address, phone and hours match Google. Add a few photos, a short description and your website link.'],
      access: { text: 'Click **Account Settings**, then **User Management**, then **Invite a User**. Pick a job title, type {email}, choose your business, and click **Send Invite**. Yelp gives everyone you invite the same access you have. Yelp has only one level. If you do not see **User Management**, message us on WhatsApp or Instagram and we will send you Yelp\'s access form. If someone outside your business claimed the page first, they must add us.' } },
    { key: 'cit_facebook', name: 'Facebook Page', kind: 'maybe', optional: false,
      why: 'Many people check a business Facebook Page before they call. Google reads it too.',
      link: { label: 'Open Facebook', href: 'https://www.facebook.com' },
      steps: [
        'Open your business Page. No Page yet? Make one from your Facebook menu with the **Pages** option.',
        'Open the **About** part of your Page. Fill in the business name, category, address, phone, website and hours exactly as they are on Google.'],
      access: { text: 'Switch into your Page, open **Settings**, then **Page access**. Choose to give someone **task access** and add {email}. Turn on **Content**, and turn on **Insights** if you can. Facebook may ask for your password to confirm. If Facebook cannot find that email, message us on WhatsApp or Instagram and we will send you our Facebook profile name to search for.' } },
    { key: 'cit_yellowpages', name: 'Yellow Pages', kind: 'shared', optional: false,
      why: 'It is an old and trusted directory that many other sites copy from.',
      link: { label: 'Open Yellow Pages', href: 'https://www.yellowpages.com' },
      steps: [
        'Open Yellow Pages and search for your business name and city.',
        'If you find it, look for the link to **claim** it. If not, look for the link to **add your business**. The free listing is all we need.',
        'Make an account with a password you use nowhere else. Fill in the name, address, phone, website and hours exactly as they are on Google.',
        'Follow the steps to show the business is yours. This is often a phone call.'],
      access: { text: 'Yellow Pages has no add-user option, so share this login with us the safe way. The last guide shows how. Send us the email you signed up with, and the password through a password manager share. Never type the password in a message.' } },
    { key: 'cit_foursquare', name: 'Foursquare', kind: 'shared', optional: false,
      why: 'Foursquare feeds map data to many apps and car systems.',
      link: { label: 'Open Foursquare for business', href: 'https://foursquare.com/products/business-listings/' },
      steps: [
        'Open Foursquare and search for your business.',
        'Click **Claim** on your listing. If you cannot find it, add it. Fill in the form that shows you work for the business.',
        'Make an account with a password you use nowhere else. Check that your name, address, phone, website and hours match Google.'],
      access: { text: 'Foursquare has no add-user option that we could confirm, so share this login with us the safe way. The last guide shows how. Never type the password in a message.' } },
    { key: 'cit_bbb', name: 'Better Business Bureau (BBB)', kind: 'self', optional: true,
      why: 'Some customers look for the BBB name. This one is a bonus. Skip it if you want to.',
      link: { label: 'Open the BBB', href: 'https://www.bbb.org/business' },
      steps: [
        'Open the BBB site and search for your business.',
        'Choose the free profile. BBB Accreditation is a paid program, and we do not need it, so skip that part.',
        'Make your own BBB account, then claim or link your business profile. Check with your local BBB office if it asks for more proof. The BBB office near you may need to check it. Fill in the name, address, phone, website and hours exactly as they are on Google.'],
      access: { text: 'You make and manage this one yourself. The BBB has no add-user step, and we do not need access to it. Tick it when your profile is live, or skip it.' } },
  ];
  const directoryText = (d) => ({ ...d, access: { ...d.access, text: T(d.access.text).replace(/\{first\}/g, AGENCY_FIRST).replace(/\{last\}/g, AGENCY_LAST) } });

  /* ---------- the guides, in the order the client does them ---------- */
  const GUIDES = [
    {
      key: 'gbp', title: 'Add us to your Google Business Profile', minutes: 5,
      short: 'Give us manager access to your listing on Google.',
      intro: ['Your Google Business Profile is the listing people see on Google Maps and in Google search. We need to be a manager on it so we can improve it for you.',
        'A manager can change your listing. A manager cannot add or remove people, and cannot delete your profile. You stay the owner.'],
      before: ['The Google account (like a Gmail address) that owns your profile.'],
      sections: [{ h: 'Do these steps', steps: [
        { t: 'Open your Business Profile page and sign in with the Google account that owns it. Not sure which one? Try your business email first.', link: { label: 'Open business.google.com', href: 'https://business.google.com' } },
        { t: 'If you see a list of businesses, tap yours.' },
        { t: 'Tap **More**, then **Business Profile settings**.' },
        { t: 'Tap **People and access**.' },
        { t: 'Tap the **Add** button at the top left. It looks like a person with a plus sign.' },
        { t: 'Type this email address: {email}', copy: true },
        { t: 'Under **Access**, choose **Manager**.' },
        { t: 'Tap **Invite**.' }] }],
      after: 'You will see us on your People and access list. It says Invited until we accept. We accept on our side. You do not need to do anything else.',
      skip: 'You do not have a Google Business Profile yet? Message us on WhatsApp or Instagram and tell us. Then press Done.',
    },
    {
      key: 'search_console', title: 'Set up Google Search Console and add us', minutes: 10,
      short: 'A free Google tool that shows how people find your website.',
      intro: ['Google Search Console is a free tool from Google. It shows how people find your website in Google search. To use it, you first prove to Google that the website is yours. Google calls that step verifying.',
        'You will make the account, verify your website, then add us as a user so we can see what you see.'],
      before: ['The same Google account you used for your Google Business Profile.', 'Your website address, for example https://www.yourbusiness.com'],
      sections: [
        { h: 'Part 1. Open Search Console', steps: [
          { t: 'Open Google Search Console and sign in.', link: { label: 'Open Search Console', href: 'https://search.google.com/search-console' } },
          { t: 'Google asks you to add a **property**. A property is your website inside the tool. You will see two choices, **Domain** and **URL prefix**. Part 2 tells you which one to pick.' }] },
        { h: 'Part 2. Verify your website', lead: 'Pick ONE of the two options. If you are not sure, pick Option A. It works if we built your website or someone else looks after it.', options: [
          { h: 'Option A. I do not manage my website settings', lead: 'This uses an HTML tag. An HTML tag is one short line of code that goes on your website to show it is yours. We can put it on for you.', steps: [
            { t: 'Choose **URL prefix**. Type your full website address, starting with https://, and click **Continue**.' },
            { t: 'Choose the **HTML tag** way. You will see a line of code that starts with <meta.' },
            { t: 'Click **Copy**.' },
            { t: 'Send it to us on WhatsApp or Instagram. It is safe to send. It is not a password. We put it on your website and message you when it is ready.' },
            { t: 'Keep going with the other guides while you wait. When we message you, come back to Search Console and click **Verify**.' }] },
          { h: 'Option B. I can sign in where I bought my web address', lead: 'This uses a DNS record. DNS is like the address book of the internet. A TXT record is one line you add to it, to show the web address is yours.', steps: [
            { t: 'Choose **Domain**. Type your web address without https:// and without www, for example yourbusiness.com. Click **Continue**.' },
            { t: 'Google shows you a **TXT record**. It is a long line of letters and numbers. Click **Copy**.' },
            { t: 'In another tab, sign in to the company where you bought your web address (like GoDaddy or Namecheap). Find the **DNS** settings.' },
            { t: 'Add a new record. For **Type**, choose **TXT**. For **Name** or **Host**, type @ or leave it blank. For **Value**, paste what you copied. Save it.' },
            { t: 'Go back to Search Console and click **Verify**. It can take a few minutes. Sometimes it takes up to 2 days. If it says it cannot find the record, wait and click **Verify** again later. Never delete the record afterwards.' }] }] },
        { h: 'Part 3. Add us', lead: 'You can only do this after Google says your ownership is verified.', steps: [
          { t: 'In the menu on the left, click **Settings**.' },
          { t: 'Click **Users and permissions**.' },
          { t: 'Click **Add user**.' },
          { t: 'Type this email address: {email}', copy: true },
          { t: 'Under permission, choose **Full**. That is enough for us.' },
          { t: 'Click **Add**.' }] }],
      after: 'We can now see your Search Console numbers and fix what is holding your site back.',
    },
    {
      key: 'analytics', title: 'Set up Google Analytics and add us', minutes: 10,
      short: 'A free Google tool that counts the visits to your website.',
      intro: ['Google Analytics counts how many people visit your website and where they come from. The current version is called GA4.',
        'You will make the account, find your Measurement ID, then add us as an Editor.'],
      before: ['The same Google account you used before.', 'Your website address.'],
      sections: [
        { h: 'Part 1. Make the account', lead: 'Already use Google Analytics for this website? Skip to Part 2.', steps: [
          { t: 'Open Google Analytics and sign in.', link: { label: 'Open Google Analytics', href: 'https://analytics.google.com' } },
          { t: 'Click **Start measuring**.' },
          { t: 'For **Account name**, type your business name. Leave the data sharing boxes as they are. Click **Next**.' },
          { t: 'For **Property name**, type your business name and the word website. A property is your website inside the tool. Pick your time zone and **US Dollar**. Click **Next**.' },
          { t: 'Pick the industry closest to yours and the smallest business size. Click **Next**.' },
          { t: 'When it asks how you plan to use Analytics, pick **Generate leads**. Click **Create**, then accept the terms.' },
          { t: 'Choose **Web**. Type your website address and the name Website. Click **Create stream**. A stream is how Google counts the visits from one website.' }] },
        { h: 'Part 2. Find your Measurement ID', lead: 'The Measurement ID is a short code that starts with G- and tells Google which website to count. It is not a password.', steps: [
          { t: 'Click **Admin**. It is the gear at the bottom left.' },
          { t: 'Under **Data collection and modification**, click **Data streams**, then click your website.' },
          { t: 'Find **Measurement ID** and copy it.' },
          { t: 'Send it to us on WhatsApp or Instagram. It is safe to send.', message: 'My Google Analytics Measurement ID is: ' }] },
        { h: 'Part 3. Add us', steps: [
          { t: 'Stay in **Admin**. Click **Account access management**.' },
          { t: 'Click the blue **+** button, then click **Add users**.' },
          { t: 'Type this email address: {email}', copy: true },
          { t: 'Tick **Notify new users by email**.' },
          { t: 'Choose the **Editor** role. Editor means we can set things up and change them.' },
          { t: 'Click **Add**.' }] }],
      after: 'We can now set up your tracking and link Analytics with Search Console.',
    },
    {
      key: 'citations', title: 'Add your business to the online directories', minutes: null, directories: true,
      short: 'Make your listing on the main directories and add us.',
      intro: ['A citation is any website that lists your business name, address and phone number.',
        'Google checks these listings against your Google profile. When they all match, Google trusts your business more. That helps you show up higher on the map.'],
      rule: { h: 'The one rule', lead: 'Write your business name, address and phone number exactly the same as they are on your Google Business Profile.', bullets: [
        'Same spelling. If Google says Street, do not write St.',
        'Same phone number, written the same way.',
        'Same business hours.',
        'Open your Google profile in another tab and copy and paste from it.',
        'Search for your business first. If a listing is there already, claim it. Do not make a second one. Two listings for one business confuse Google.',
        'Everything here is free. If a site asks you to pay, skip that part.'] },
      before: [],
      after: 'Open each directory below, do the steps, add us, then tick it. The Done button turns on when every one is ticked.',
    },
    {
      key: 'logins', title: 'Send us a login the safe way', minutes: 5,
      short: 'How to share a password without anyone else seeing it.',
      intro: ['Some websites do not let you add another person. For those, we need your login. This is the only time you share a password.',
        'A password typed in a message or an email can be read by anyone who gets into that account. Use the safe way below.'],
      before: [],
      sections: [
        { h: 'The rules', bullets: [
          'Never type a password in a message, in an email, in a text or in WhatsApp.',
          'If a site lets you add a person, add us. The other guides show how. Then we need no password.',
          'Make a new password just for that site. Do not use one you use anywhere else.'] },
        { h: 'How to share a login', steps: [
          { t: 'Use the share tool in a password manager. A password manager is an app that keeps your passwords safe. Bitwarden, 1Password and Dashlane all have a share tool.' },
          { t: 'No password manager? Bitwarden is free, and it takes about 3 minutes to start. Open bitwarden.com.' },
          { t: 'Make a share for that one login only. Set it to end as soon as the tool lets you.' },
          { t: 'Send us the share link on WhatsApp or Instagram. The link is safe to paste, because it is not the password and it stops working when it ends.' },
          { t: 'Tell us the website and the email or username in the same message. A username is safe to send.' },
          { t: 'When we tell you we are finished, change the password.' }] },
        { h: 'Where did you buy your web address?', lead: 'Your web address is the yourbusiness.com part. The company that sold it to you is called the registrar. We need to know which company it is.', steps: [
          { t: 'Open the ICANN lookup page and type your website address.', link: { label: 'Open lookup.icann.org', href: 'https://lookup.icann.org' } },
          { t: 'Find the line called **Registrar**. Send us that company name on WhatsApp or Instagram.' },
          { t: 'Look in that company\'s account settings for a way to give another person access. Some call it **Delegate access** or **Share access**. If you find it, add {email}. If not, share the login with the steps above.' }] }],
      after: 'That is all. We take it from here.',
    },
  ];

  const DIRECTORY_KEYS = DIRECTORIES.map((d) => d.key);
  const GUIDE_KEYS = GUIDES.map((g) => g.key);
  const ALL_KEYS = [...GUIDE_KEYS, ...DIRECTORY_KEYS];
  const isKey = (k) => ALL_KEYS.includes(k);
  const isDirectory = (k) => DIRECTORY_KEYS.includes(k);
  const isOptional = (k) => { const d = DIRECTORIES.find((x) => x.key === k); return !!(d && d.optional); };

  /* Which to-dos link to which guide. src/clients.js reads this to make the default to-do list. */
  const TODOS = [
    { guide: 'gbp', title: 'Add us to your Google Business Profile', detail: 'Open the guide. It takes about 5 minutes.' },
    { guide: 'search_console', title: 'Set up Google Search Console and add us', detail: 'Open the guide. It takes about 10 minutes.' },
    { guide: 'analytics', title: 'Set up Google Analytics and add us', detail: 'Open the guide. It takes about 10 minutes.' },
    { guide: 'citations', title: 'Add your business to the online directories', detail: 'Open the guide. Each directory has its own tick.' },
  ];
  /* The existing to-do that the "Send us a login the safe way" guide ticks. Its title is matched, so it must stay the same as in src/clients.js. */
  const LOGINS_TODO_TITLE = 'Tell us where your web address is registered';

  /* ---------- time words ---------- */
  const round5 = (m) => (m >= 10 ? Math.round(m / 5) * 5 : m);
  function fmtMinutes(m) {
    m = Math.max(1, Math.round(m));
    if (m >= 50 && m <= 70) return 'About 1 hour';
    if (m < 50) return 'About ' + round5(m) + ' minutes';
    const halves = Math.round(m / 30);
    return 'About ' + (halves % 2 ? Math.floor(halves / 2) + ' and a half' : halves / 2) + ' hours';
  }
  /* minutes for a guide, given the directory keys that are switched on for this client */
  function minutesOf(guide, enabledDirectories) { return guide.directories ? MIN_PER_DIRECTORY * enabledDirectories.length : guide.minutes; }

  /* ---------- YouTube links the owner can set per guide ---------- */
  function youtubeId(url) {
    let u; try { u = new URL(String(url || '').trim()); } catch (e) { return null; }
    const host = u.hostname.replace(/^www\.|^m\./, '');
    let id = null;
    if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
    else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      if (u.pathname === '/watch') id = u.searchParams.get('v');
      else { const m = /^\/(?:shorts|embed|live)\/([\w-]{11})/.exec(u.pathname); if (m) id = m[1]; }
    }
    return id && /^[\w-]{11}$/.test(id) ? id : null;
  }

  return { AGENCY_EMAIL, AGENCY_FIRST, AGENCY_LAST, MIN_PER_DIRECTORY, GUIDES, DIRECTORIES: DIRECTORIES.map(directoryText), GUIDE_KEYS, DIRECTORY_KEYS, ALL_KEYS, TODOS, LOGINS_TODO_TITLE, isKey, isDirectory, isOptional, fmtMinutes, minutesOf, youtubeId, T };
});
