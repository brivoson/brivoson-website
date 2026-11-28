/**
 * Brivoson site interactivity:
 *  - Mobile navigation toggle
 *  - Accessible FAQ accordion
 *  - Audit / Contact form handler (optional JSON endpoint + zero-backend mailto/clipboard fallback)
 *  - Floating AI Assistant preview widget (ready to wire to a chat.brivoson.com proxy)
 */

// Live Chat Hub connection (uses the origin-allowlisted /api/public/:slug/* routes
// in Projects/chat). Falls back to local demo replies if the Chat Hub or `brivoson`
// bot isn't reachable/configured yet.
const CHAT_HUB_BASE =
  window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost'
    ? 'http://127.0.0.1:3013'
    : 'https://chat.brivoson.com';
const CHAT_BOT_SLUG = 'brivoson';
const CHAT_STORAGE_KEY = `brivoson_chat_conv_${CHAT_BOT_SLUG}`;

document.addEventListener('DOMContentLoaded', () => {
  initMobileNav();
  initFaqAccordion();
  initAuditForm();
  initChatWidget();
});

function initMobileNav() {
  const toggle = document.querySelector('.nav-toggle');
  const navLinks = document.querySelector('.nav-links');
  if (!toggle || !navLinks) return;

  toggle.addEventListener('click', () => {
    const isOpen = navLinks.classList.toggle('is-open');
    toggle.setAttribute('aria-expanded', String(isOpen));
  });

  navLinks.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => {
      navLinks.classList.remove('is-open');
      toggle.setAttribute('aria-expanded', 'false');
    });
  });
}

function initFaqAccordion() {
  const triggers = document.querySelectorAll('.faq-trigger');
  triggers.forEach((trigger) => {
    trigger.addEventListener('click', () => {
      const item = trigger.closest('.faq-item');
      if (!item) return;
      const isOpen = item.classList.toggle('is-open');
      trigger.setAttribute('aria-expanded', String(isOpen));
    });
  });
}

function initAuditForm() {
  const form = document.getElementById('audit-form');
  const statusEl = document.getElementById('form-status');
  if (!form || !statusEl) return;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();

    const name = (form.querySelector('#name')?.value || '').trim();
    const business = (form.querySelector('#business')?.value || '').trim();
    const email = (form.querySelector('#email')?.value || '').trim();
    const phone = (form.querySelector('#phone')?.value || '').trim();
    const industry = (form.querySelector('#industry')?.value || '').trim();
    const interest = (form.querySelector('#interest')?.value || '').trim();
    const message = (form.querySelector('#message')?.value || '').trim();

    if (!name || !email || !message) {
      renderStatus(statusEl, 'error', 'Please fill in your name, email address, and what you would like to automate.');
      return;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      renderStatus(statusEl, 'error', 'Please enter a valid email address.');
      return;
    }

    const payload = { name, business, email, phone, industry, interest, message };
    const endpoint = (form.getAttribute('data-endpoint') || '').trim();

    if (endpoint) {
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error('Request failed');
        renderStatus(
          statusEl,
          'success',
          'Thanks! Your audit request has been received. Phil will follow up from phil@brivoson.com within one business day.'
        );
        form.reset();
        return;
      } catch (_err) {
        // Fall through to mailto + clipboard confirmation so no lead is ever lost.
      }
    }

    const summaryLines = [
      `Name: ${name}`,
      business ? `Business: ${business}` : null,
      `Email: ${email}`,
      phone ? `Phone: ${phone}` : null,
      industry ? `Industry: ${industry}` : null,
      interest ? `Package Interest: ${interest}` : null,
      '',
      'What I want to improve:',
      message,
    ].filter((line) => line !== null);

    const summaryText = summaryLines.join('\n');
    const subject = `DFW AI Audit Request — ${business || name}`;
    const mailtoHref = `mailto:phil@brivoson.com?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(summaryText)}`;

    // Open user's email client as the primary static send mechanism
    window.location.href = mailtoHref;

    renderStatus(
      statusEl,
      'success',
      'Your email draft to phil@brivoson.com is ready. If your email app did not open automatically, copy your details below or click Open Email App.',
      { summaryText, mailtoHref }
    );
  });
}

function renderStatus(container, kind, text, options = {}) {
  container.className = `form-status is-visible form-status--${kind}`;
  container.innerHTML = '';

  const msg = document.createElement('p');
  msg.textContent = text;
  container.appendChild(msg);

  if (options.summaryText && options.mailtoHref) {
    const actions = document.createElement('div');
    actions.className = 'form-status__actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-secondary btn-sm';
    copyBtn.textContent = 'Copy Request Details';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(options.summaryText);
        copyBtn.textContent = 'Copied!';
      } catch (_err) {
        copyBtn.textContent = 'Copy Failed — Use Email Link';
      }
    });

    const mailLink = document.createElement('a');
    mailLink.className = 'btn btn-primary btn-sm';
    mailLink.href = options.mailtoHref;
    mailLink.textContent = 'Open Email App';

    actions.appendChild(copyBtn);
    actions.appendChild(mailLink);
    container.appendChild(actions);
  }
}

function initChatWidget() {
  const fab = document.createElement('button');
  fab.type = 'button';
  fab.className = 'chat-fab';
  fab.setAttribute('aria-expanded', 'false');
  fab.setAttribute('aria-controls', 'brivoson-chat-drawer');
  fab.innerHTML = '<span class="chat-fab__dot" aria-hidden="true"></span><span>Ask Brivoson AI</span>';

  const drawer = document.createElement('aside');
  drawer.id = 'brivoson-chat-drawer';
  drawer.className = 'chat-drawer';
  drawer.setAttribute('aria-label', 'Brivoson AI Assistant Preview');
  drawer.innerHTML = `
    <div class="chat-drawer__header">
      <div>
        <div class="chat-drawer__title">Brivoson AI Assistant</div>
        <div class="chat-drawer__sub">Powered by Brivoson Chat · DFW AI &amp; Web</div>
      </div>
      <button type="button" class="chat-drawer__close" aria-label="Close assistant">×</button>
    </div>
    <div class="chat-drawer__messages" id="chat-messages">
      <div class="chat-msg chat-msg--bot">
        Hi! I’m a preview of the AI assistant Brivoson builds for DFW businesses. Ask about packages, turnaround times, or how an assistant captures leads for your company.
      </div>
    </div>
    <div class="chat-quick">
      <button type="button" class="chat-chip" data-prompt="What do packages cost?">Pricing</button>
      <button type="button" class="chat-chip" data-prompt="How does the AI receptionist work?">AI Receptionist</button>
      <button type="button" class="chat-chip" data-prompt="Show me a DFW trade example">DFW Example</button>
      <button type="button" class="chat-chip" data-prompt="How do I book an audit?">Book Audit</button>
    </div>
    <form class="chat-drawer__form" id="chat-widget-form">
      <input type="text" id="chat-widget-input" placeholder="Ask a question..." autocomplete="off" />
      <button type="submit" class="btn btn-primary btn-sm">Send</button>
    </form>
  `;

  document.body.appendChild(fab);
  document.body.appendChild(drawer);

  const closeBtn = drawer.querySelector('.chat-drawer__close');
  const messagesEl = drawer.querySelector('#chat-messages');
  const form = drawer.querySelector('#chat-widget-form');
  const input = drawer.querySelector('#chat-widget-input');

  function setDrawerOpen(open) {
    drawer.classList.toggle('is-open', open);
    fab.setAttribute('aria-expanded', String(open));
    if (open) input?.focus();
  }

  fab.addEventListener('click', () => {
    setDrawerOpen(!drawer.classList.contains('is-open'));
  });

  closeBtn?.addEventListener('click', () => setDrawerOpen(false));

  drawer.querySelectorAll('.chat-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const prompt = chip.getAttribute('data-prompt') || '';
      if (prompt) handleUserMessage(prompt);
    });
  });

  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = (input?.value || '').trim();
    if (!text) return;
    input.value = '';
    handleUserMessage(text);
  });

  let conversationId = Number(sessionStorage.getItem(CHAT_STORAGE_KEY)) || null;
  let sending = false;

  async function ensureConversation() {
    if (conversationId) return conversationId;
    const res = await fetch(`${CHAT_HUB_BASE}/api/public/${encodeURIComponent(CHAT_BOT_SLUG)}/conversation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    if (!res.ok) throw new Error('unable to start session');
    const data = await res.json();
    conversationId = data.id;
    sessionStorage.setItem(CHAT_STORAGE_KEY, String(conversationId));
    return conversationId;
  }

  async function handleUserMessage(text) {
    if (sending) return;
    sending = true;
    appendMessage('user', text);
    const pendingBubble = appendMessage('bot', 'Thinking...');

    try {
      const cid = await ensureConversation();
      let res = await fetch(`${CHAT_HUB_BASE}/api/public/${encodeURIComponent(CHAT_BOT_SLUG)}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: cid, content: text }),
      });

      if (res.status === 404) {
        conversationId = null;
        sessionStorage.removeItem(CHAT_STORAGE_KEY);
        const freshCid = await ensureConversation();
        res = await fetch(`${CHAT_HUB_BASE}/api/public/${encodeURIComponent(CHAT_BOT_SLUG)}/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ conversationId: freshCid, content: text }),
        });
      }

      const data = await res.json().catch(() => ({}));
      if (res.status === 429) {
        pendingBubble.textContent = data.error || 'Please wait a moment before sending another message.';
        return;
      }
      if (!res.ok || !data.reply) {
        throw new Error(data.error || 'fallback');
      }
      pendingBubble.textContent = data.reply;
    } catch (_err) {
      pendingBubble.textContent = getDemoReply(text);
    } finally {
      sending = false;
      if (messagesEl) messagesEl.scrollTop = messagesEl.scrollHeight;
    }
  }

  function appendMessage(role, text) {
    if (!messagesEl) return null;
    const bubble = document.createElement('div');
    bubble.className = `chat-msg chat-msg--${role}`;
    bubble.textContent = text;
    messagesEl.appendChild(bubble);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return bubble;
  }
}

function getDemoReply(input) {
  const q = input.toLowerCase();
  if (q.includes('cost') || q.includes('price') || q.includes('pricing') || q.includes('much')) {
    return 'Packages start at $1,500 for a Smart Lead & Booking System, $2,000 for a 24/7 AI Receptionist & Quote Assistant, and $2,500+ for Custom AI Workflow Automation. Optional monthly hosting & care starts at $150/mo.';
  }
  if (q.includes('receptionist') || q.includes('chat') || q.includes('ai') || q.includes('bot')) {
    return 'Your AI assistant is trained strictly on your services, DFW service area, and rules. It answers customer FAQs 24/7, collects job details, and sends structured leads straight to your phone or email—without guessing prices.';
  }
  if (q.includes('example') || q.includes('salas') || q.includes('mechanic') || q.includes('trade') || q.includes('demo')) {
    return 'Example: For Salas Mobile Mechanic LLC (Midlothian, TX), Brivoson built a fast site with service-request intake, instant owner alerts, live customer status links, and an admin portal—so leads are captured even while under a hood.';
  }
  if (q.includes('book') || q.includes('audit') || q.includes('contact') || q.includes('call') || q.includes('schedule')) {
    return 'You can request a free 15-minute AI audit on the Contact page (contact.html#book) or email phil@brivoson.com directly. Consultations are available weekday evenings and weekends across DFW.';
  }
  if (q.includes('time') || q.includes('long') || q.includes('week')) {
    return 'Most Lead & Booking systems and AI Receptionist builds launch in about 2 weeks with fixed pricing and zero agency bloat.';
  }
  return 'Great question! Brivoson helps DFW businesses capture more leads and eliminate repetitive admin with fixed-scope web & AI systems. Visit Services for pricing or click Book Free Audit on the Contact page to talk through your workflow with Phil.';
}
