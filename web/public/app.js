(() => {
  'use strict';

  /* ---------- Outils ---------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  // Création d'éléments sans innerHTML : tout le texte saisi par des clients reste du texte
  function h(tag, props = {}, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) node.append(kid);
    return node;
  }

  // Petites icônes (SVG créées proprement, pas de innerHTML)
  const SVG_NS = 'http://www.w3.org/2000/svg';
  function icon(paths) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of paths) {
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      svg.append(p);
    }
    return svg;
  }

  const money = (n) => Number(n).toFixed(2).replace('.', ',') + ' €';
  const when = (ts) =>
    new Date(ts).toLocaleString('fr-FR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const parsePrice = (raw) => {
    const n = Number(String(raw).replace(/\s|€/g, '').replace(',', '.'));
    return Number.isFinite(n) && n > 0 && n < 10000 ? n : null;
  };

  function starsNode(n) {
    return h(
      'p',
      { class: 'rating', 'aria-label': n + ' sur 5' },
      h('span', { 'aria-hidden': 'true', text: '★'.repeat(n) }),
      h('span', { class: 'off', 'aria-hidden': 'true', text: '★'.repeat(5 - n) })
    );
  }

  async function api(url, options) {
    let res;
    try {
      res = await fetch(url, options);
    } catch {
      throw new Error('Connexion impossible. Vérifie ta connexion internet et réessaie.');
    }
    let data = null;
    try { data = await res.json(); } catch { /* réponse vide */ }
    if (!res.ok) throw new Error((data && data.error) || 'Une erreur est survenue. Réessaie dans un instant.');
    return data;
  }
  const postJson = (url, body) =>
    api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  function setBusy(button, busy, label) {
    button.disabled = busy;
    if (busy) {
      button.dataset.label = button.dataset.label || button.textContent;
      button.textContent = label;
    } else if (button.dataset.label) {
      button.textContent = button.dataset.label;
    }
  }

  /* ---------- Apparition au scroll ---------- */
  function reveal(nodes) {
    if (!('IntersectionObserver' in window)) return;
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); }
      }
    }, { rootMargin: '0px 0px -8% 0px' });
    nodes.forEach((n, i) => {
      n.classList.add('reveal');
      n.style.transitionDelay = Math.min(i % 3, 2) * 80 + 'ms';
      io.observe(n);
    });
  }

  /* ---------- Mémoire du navigateur (commandes déjà passées) ---------- */
  const KEY = 'bunker.orders';
  function savedOrders() {
    try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; }
  }
  function rememberOrder(token) {
    try {
      const list = savedOrders().filter((t) => t !== token);
      list.unshift(token);
      localStorage.setItem(KEY, JSON.stringify(list.slice(0, 10)));
    } catch { /* stockage indisponible */ }
  }
  const getPref = (k) => { try { return localStorage.getItem('bunker.' + k) || ''; } catch { return ''; } };
  const setPref = (k, v) => { try { localStorage.setItem('bunker.' + k, v); } catch { /* ignore */ } };

  /* =========================================================
     Accueil
     ========================================================= */
  function reviewCard(r) {
    const name = String(r.name || 'Client');
    return h(
      'article',
      { class: 'review' },
      r.photo
        ? h('div', { class: 'review-photo' }, h('img', { src: '/avis-img/' + r.photo, alt: 'Photo de la commande de ' + name, loading: 'lazy' }))
        : null,
      h(
        'div',
        { class: 'review-body' },
        starsNode(r.rating),
        r.comment ? h('p', { class: 'comment', text: '« ' + r.comment + ' »' }) : null,
        h('p', { class: 'who' }, h('span', { class: 'avatar', 'aria-hidden': 'true', text: name.trim().charAt(0) || '?' }), name)
      )
    );
  }

  function ratingSummary(reviews) {
    const box = $('#rating-summary');
    if (!box || !reviews.length) return;
    const avg = reviews.reduce((s, r) => s + Number(r.rating || 0), 0) / reviews.length;
    const rounded = Math.round(avg);
    box.replaceChildren(
      h('strong', { text: avg.toFixed(1).replace('.', ',') }),
      h('div', {},
        h('div', { class: 'stars-row', 'aria-hidden': 'true', text: '★'.repeat(rounded) + '☆'.repeat(5 - rounded) }),
        h('small', { text: 'Moyenne des ' + reviews.length + ' derniers avis' })
      )
    );
    box.setAttribute('aria-label', 'Note moyenne ' + avg.toFixed(1) + ' sur 5');
    box.hidden = false;
  }

  async function initHome() {
    const box = $('#reviews');
    try {
      const { reviews } = await api('/api/reviews');
      box.replaceChildren();
      if (!reviews.length) {
        box.append(h('p', { class: 'empty', text: "Aucun avis pour l'instant. Passe la première commande et laisse le tien !" }));
      } else {
        reviews.forEach((r) => box.append(reviewCard(r)));
        ratingSummary(reviews);
        reveal($$('.review', box));
      }
    } catch (err) {
      box.replaceChildren(h('p', { class: 'empty', text: err.message }));
    }

    const last = savedOrders()[0];
    if (last) {
      const link = $('#resume');
      link.href = '/commande?t=' + encodeURIComponent(last);
      link.hidden = false;
    }

    reveal($$('.step-card, .promo, .faq details, .final-cta'));

    // Bouton "Commander" collant sur mobile, une fois le hero dépassé
    const bar = $('.mobile-bar');
    const hero = $('.hero');
    if (bar && hero && 'IntersectionObserver' in window) {
      new IntersectionObserver(([e]) => bar.classList.toggle('is-visible', !e.isIntersecting)).observe(hero);
    }
  }

  /* =========================================================
     Formulaire de commande
     ========================================================= */
  function initOrderForm() {
    const form = $('#order-form');
    const error = $('#form-error');
    const button = $('#submit');
    const price = $('#f-price');
    const code = $('#f-code');
    $('#f-name').value = getPref('name');
    $('#f-contact').value = getPref('contact');

    let credits = 0;
    let discount = 50;
    const login = $('#discord-login');
    const discordStatus = $('#discord-status');
    async function loadDiscordStatus() {
      try {
        const status = await api('/api/auth/status');
        discount = status.isBooster ? 55 : 50;
        if (status.connected) {
          login.textContent = 'Déconnecter Discord';
          login.href = '#';
          login.onclick = async (event) => { event.preventDefault(); await postJson('/api/auth/logout', {}); location.reload(); };
          discordStatus.textContent = status.isBooster ? `✨ Connecté en tant que ${status.username} — réduction booster de -55 % activée !` : `Connecté en tant que ${status.username} — réduction classique de -50 % (aucun boost actif détecté).`;
          discordStatus.hidden = false;
        }
      } catch { /* la commande reste accessible sans connexion */ }
      updateSummary();
    }

    // Récapitulatif en direct
    function updateSummary() {
      const p = parsePrice(price.value);
      $('#sum-price').textContent = p ? money(p) : '—';
      $('#sum-total').textContent = p ? money(p * (1 - discount / 100)) : '—';
      $('#sum-discount').textContent = `−${discount} %`;
      const fees = $('#sum-fees');
      fees.classList.remove('sum-free');
      if (credits > 0) { fees.textContent = 'Offerte'; fees.classList.add('sum-free'); }
      else if (code.value.trim()) { fees.textContent = 'Offerte si code valide'; fees.classList.add('sum-free'); }
      else fees.textContent = 'En plus';
    }
    price.addEventListener('input', updateSummary);
    code.addEventListener('input', updateSummary);

    // Livraison offerte grâce à un parrainage : on le montre avant même de commander
    const note = $('#credits-note');
    async function showCredits() {
      const contact = $('#f-contact').value;
      note.hidden = true;
      credits = 0;
      updateSummary();
      if (contact.trim().length < 5) return;
      try {
        const res = await postJson('/api/credits', { contact });
        credits = res.credits || 0;
        if (credits > 0) {
          note.textContent = credits > 1
            ? `🎁 Tu as ${credits} livraisons offertes. Une sera appliquée automatiquement à cette commande.`
            : '🎁 Tu as une livraison offerte. Elle sera appliquée automatiquement à cette commande.';
          note.hidden = false;
        }
        updateSummary();
      } catch { /* sans importance : la commande reste possible */ }
    }
    $('#f-contact').addEventListener('change', showCredits);
    showCredits();
    loadDiscordStatus();

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      error.hidden = true;
      const payload = {
        name: $('#f-name').value,
        contact: $('#f-contact').value,
        price: price.value,
        address: $('#f-address').value,
        referralCode: code.value,
        website: $('#f-website').value,
      };
      const missing = [];
      if (payload.name.trim().length < 2) missing.push('ton prénom');
      if (payload.contact.trim().length < 5) missing.push('un moyen de contact');
      if (!payload.price.trim()) missing.push('le prix du panier');
      if (payload.address.trim().length < 10) missing.push('ton adresse complète');
      if (missing.length) {
        error.textContent = 'Il manque ' + missing.join(', ') + '.';
        error.hidden = false;
        error.scrollIntoView({ block: 'center', behavior: 'smooth' });
        return;
      }
      setBusy(button, true, 'Envoi en cours…');
      try {
        const { token } = await postJson('/api/orders', payload);
        rememberOrder(token);
        setPref('name', payload.name.trim());
        setPref('contact', payload.contact.trim());
        location.href = '/commande?t=' + encodeURIComponent(token);
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
        setBusy(button, false);
        error.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    });
  }

  /* =========================================================
     Suivi de commande
     ========================================================= */
  const STEPS = [
    ['pending', 'Reçue'],
    ['claimed', 'Prise en charge'],
    ['tracking', 'En livraison'],
    ['done', 'Terminée'],
  ];

  const STATUS = {
    pending: { badge: ['Reçue', 'badge'], title: 'Commande reçue', sub: 'Un cuistot va la prendre en charge.' },
    claimed: { badge: ['En préparation', 'badge badge-live'], title: 'Un cuistot est dessus', sub: 'Le suivi de livraison arrive bientôt.' },
    tracking: { badge: ['En livraison', 'badge badge-live'], title: 'Ta commande est en route', sub: 'Garde un œil sur le suivi.' },
    done: { badge: ['Terminée', 'badge badge-ok'], title: 'Commande terminée', sub: 'Merci pour ta confiance !' },
    closed: { badge: ['Clôturée', 'badge badge-muted'], title: 'Commande clôturée', sub: "Elle a été clôturée par l'équipe." },
  };

  function orderCard(s) {
    const st = STATUS[s.status] || STATUS.pending;
    const index = s.status === 'closed' ? -1 : STEPS.findIndex(([k]) => k === s.status);

    const progress = s.status === 'closed' ? null : h(
      'ol',
      { class: 'progress', 'aria-label': 'Avancement de la commande' },
      STEPS.map(([, label], i) => {
        const done = s.status === 'done' || i < index;
        const now = !done && i === index;
        return h(
          'li',
          { class: done ? 'is-done' : now ? 'is-now' : '' },
          h('span', { class: 'bar', 'aria-hidden': 'true' }),
          label,
          h('span', { class: 'sr-only', text: done ? ' (terminé)' : now ? ' (en cours)' : ' (à venir)' })
        );
      })
    );

    const item = (label, value, cls) => h('div', { class: cls || null }, h('dt', { text: label }), h('dd', {}, value));

    return h(
      'article',
      { class: 'card order-card', 'aria-label': 'Ta commande' },
      h(
        'div',
        { class: 'order-top' },
        h('div', { class: 'order-meta' },
          h('span', { class: 'order-id', text: 'Commande #' + s.id }),
          h('span', { class: st.badge[1], text: st.badge[0] })
        ),
        h('div', {},
          h('h2', { class: 'order-title', text: st.title }),
          h('p', { class: 'order-sub', text: 'Passée le ' + when(s.createdAt) + ' · ' + st.sub })
        ),
        progress
      ),
      h(
        'dl',
        { class: 'order-details' },
        item('Client', s.name),
        item('Panier TTC', money(s.price)),
        item('Livraison', s.freeFees ? h('span', { class: 'free-tag', text: 'Offerte 🎁' }) : 'Standard'),
        item('Adresse', s.address, 'full')
      )
    );
  }

  function infoPanel(s) {
    const panel = (emoji, title, body, extra, cls) =>
      h('section', { class: 'card panel' + (cls ? ' ' + cls : '') },
        h('div', { class: 'panel-head' }, h('span', { class: 'panel-ico', 'aria-hidden': 'true', text: emoji }), h('h2', { text: title })),
        body ? h('p', { text: body }) : null,
        extra
      );

    switch (s.status) {
      case 'pending':
        return panel('👨‍🍳', "On s'occupe de toi", "Ta commande est bien reçue. Un cuistot va la prendre en charge et l'équipe te contactera avec le moyen indiqué. Cette page se met à jour toute seule.");
      case 'claimed':
        return panel('🍟', 'Un cuistot a pris ta commande', 'Le lien de suivi de ta livraison apparaîtra ici dès que la livraison démarrera.');
      case 'tracking': {
        const safe = /^https:\/\/delivery\.uber\.com\//.test(s.trackingUrl || '');
        return panel('🛵', 'Ta commande est en route', null, [
          safe ? h('a', { class: 'btn btn-lg', href: s.trackingUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Suivre ma livraison', h('span', { 'aria-hidden': 'true', text: '↗' })) : null,
          h('p', { class: 'warn-box', text: "Consulte régulièrement le suivi et sois là avant le livreur : il n'a aucun moyen de te joindre. Si ta commande n'est pas récupérée à temps, nous ne sommes en aucun cas responsables." }),
          h('p', { text: 'Une fois ta commande reçue, laisse ton avis avec une photo juste en dessous. Bon appétit !' }),
        ], 'is-live');
      }
      case 'done':
        return panel('⭐', 'Merci pour ton avis !', 'Ta commande est terminée et ton avis est publié.', [
          h('a', { class: 'btn btn-soft', href: '/#avis', text: 'Voir les avis' }),
          h('a', { class: 'btn btn-soft', href: '/parrainage', text: 'Parrainer un pote' }),
        ]);
      default:
        return panel('📦', 'Commande clôturée', "Cette commande a été clôturée par l'équipe. Tu peux en passer une nouvelle quand tu veux.", h('a', { class: 'btn', href: '/commander', text: 'Nouvelle commande' }));
    }
  }

  // Réduit la photo avant l'envoi (plus rapide, et accepté quelle que soit la taille d'origine)
  function compressImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const hgt = Math.max(1, Math.round(img.naturalHeight * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = hgt;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, w, hgt);
        ctx.drawImage(img, 0, 0, w, hgt);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Impossible de lire cette image. Choisis une photo PNG ou JPEG.'));
      };
      img.src = url;
    });
  }

  function reviewForm(token, onDone) {
    const stars = h('fieldset', { class: 'stars' }, h('legend', { class: 'sr-only', text: 'Ta note de 1 à 5' }));
    for (let n = 5; n >= 1; n--) {
      stars.append(
        h('input', { type: 'radio', name: 'rating', id: 'star' + n, value: String(n) }),
        h('label', { for: 'star' + n, title: n + ' sur 5' }, '★', h('span', { class: 'sr-only', text: ' ' + n + ' sur 5' }))
      );
    }
    const file = h('input', { type: 'file', id: 'r-photo', accept: 'image/png,image/jpeg' });
    const dropText = h('strong', { text: 'Ajoute une photo de ta commande' });
    const drop = h(
      'label',
      { class: 'drop', for: 'r-photo' },
      icon(['M4 16l4.6-4.6a2 2 0 0 1 2.8 0L16 16m-2-2 1.6-1.6a2 2 0 0 1 2.8 0L20 14M6 20h12a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2Zm8-12h.01']),
      dropText,
      h('span', { text: 'PNG ou JPEG · touche pour choisir' }),
      file
    );
    const preview = h('img', { class: 'preview', alt: 'Aperçu de ta photo', hidden: true });
    const comment = h('textarea', { id: 'r-comment', maxlength: '300', placeholder: 'C\'était chaud, rapide, bon…' });
    const error = h('p', { class: 'notice notice-error', role: 'alert', hidden: true });
    const button = h('button', { class: 'btn btn-lg btn-block', type: 'submit', text: 'Publier mon avis' });

    file.addEventListener('change', () => {
      const f = file.files[0];
      if (f) {
        preview.src = URL.createObjectURL(f);
        preview.hidden = false;
        dropText.textContent = f.name;
      } else {
        preview.hidden = true;
        dropText.textContent = 'Ajoute une photo de ta commande';
      }
    });
    ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, () => drop.classList.add('is-over')));
    ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, () => drop.classList.remove('is-over')));

    const form = h(
      'form',
      { class: 'form', novalidate: true },
      h('div', { class: 'field' }, h('span', { class: 'label', text: 'Ta note' }), stars),
      h('div', { class: 'field' }, h('span', { class: 'label', text: 'Photo' }), drop, preview),
      h('div', { class: 'field' }, h('label', { for: 'r-comment', text: 'Ton commentaire (facultatif)' }), comment),
      error,
      button
    );

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      error.hidden = true;
      const picked = form.querySelector('input[name="rating"]:checked');
      const showError = (msg) => { error.textContent = msg; error.hidden = false; };
      if (!picked) return showError('Choisis une note de 1 à 5.');
      if (!file.files[0]) return showError('Ajoute une photo de ta commande.');
      setBusy(button, true, 'Envoi en cours…');
      try {
        const image = await compressImage(file.files[0]);
        await postJson('/api/orders/' + token + '/review', { rating: Number(picked.value), comment: comment.value, image });
        onDone();
      } catch (err) {
        showError(err.message);
        setBusy(button, false);
      }
    });

    return h('section', { class: 'card panel' },
      h('div', { class: 'panel-head' }, h('span', { class: 'panel-ico', 'aria-hidden': 'true', text: '📸' }), h('h2', { text: 'Laisse ton avis' })),
      form
    );
  }

  function initStatus() {
    const box = $('#status');
    const zone = $('#review-zone');
    const token = new URLSearchParams(location.search).get('t') || '';

    if (!/^[A-Za-z0-9_-]{24}$/.test(token)) {
      box.replaceChildren(
        h('div', { class: 'card panel' },
          h('h2', { text: "Ce lien de suivi n'est pas valide." }),
          h('p', { text: 'Vérifie le lien, ou passe une nouvelle commande.' }),
          h('a', { class: 'btn', href: '/commander', text: 'Passer une commande' })
        )
      );
      return;
    }
    rememberOrder(token);

    let timer = null;
    let formShown = false;

    async function load() {
      try {
        const s = await api('/api/orders/' + token);
        box.replaceChildren(orderCard(s), infoPanel(s));

        if (s.canReview && !formShown) {
          zone.replaceChildren(reviewForm(token, () => { formShown = false; zone.replaceChildren(); load(); }));
          formShown = true;
        } else if (!s.canReview && formShown) {
          zone.replaceChildren();
          formShown = false;
        }
        if (s.status === 'done' || s.status === 'closed') clearInterval(timer);
      } catch (err) {
        box.replaceChildren(h('p', { class: 'notice notice-error', text: err.message }));
        clearInterval(timer);
      }
    }

    load();
    timer = setInterval(() => { if (!document.hidden) load(); }, 15000);
  }

  /* =========================================================
     Parrainage
     ========================================================= */
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const area = h('textarea', { 'aria-hidden': 'true' });
      area.value = text;
      document.body.append(area);
      area.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { /* ignore */ }
      area.remove();
      return ok;
    }
  }

  function initReferral() {
    const form = $('#code-form');
    const error = $('#code-error');
    const button = $('#code-submit');
    const result = $('#code-result');
    $('#c-contact').value = getPref('contact');

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      error.hidden = true;
      const contact = $('#c-contact').value;
      if (contact.trim().length < 5) {
        error.textContent = 'Indique ton moyen de contact (téléphone, email…).';
        error.hidden = false;
        return;
      }
      setBusy(button, true, 'Recherche…');
      try {
        const { code, credits } = await postJson('/api/code', { contact });
        setPref('contact', contact.trim());

        const copy = h('button', { class: 'btn btn-dark', type: 'button', text: 'Copier le code' });
        copy.addEventListener('click', async () => {
          const ok = await copyText(code);
          copy.textContent = ok ? 'Copié ✓' : 'Copie impossible';
          setTimeout(() => { copy.textContent = 'Copier le code'; }, 1800);
        });

        const message = `Commande ton McDo à -50 % sur Bonap avec mon code ${code} : ta livraison est offerte ! ${location.origin}/commander`;
        let share = null;
        if (navigator.share) {
          share = h('button', { class: 'btn btn-soft', type: 'button', text: 'Partager' });
          share.addEventListener('click', () => navigator.share({ text: message }).catch(() => {}));
        } else {
          share = h('button', { class: 'btn btn-soft', type: 'button', text: 'Copier le message' });
          share.addEventListener('click', async () => {
            const ok = await copyText(message);
            share.textContent = ok ? 'Message copié ✓' : 'Copie impossible';
            setTimeout(() => { share.textContent = 'Copier le message'; }, 1800);
          });
        }

        result.replaceChildren(
          h('div', { class: 'voucher' },
            h('span', { class: 'coupon-label', text: 'Ton code de parrainage' }),
            h('output', { text: code }),
            h('span', { class: 'coupon-foot', text: 'Livraison offerte pour ton filleul' }),
            h('div', { class: 'voucher-actions' }, copy, share)
          ),
          credits > 0
            ? h('p', { class: 'notice notice-ok credits-line', text: '🎁 Tu as ' + credits + ' livraison' + (credits > 1 ? 's' : '') + ' offerte' + (credits > 1 ? 's' : '') + ' en réserve.' })
            : null
        );
        form.hidden = true;
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
      } finally {
        setBusy(button, false);
      }
    });
  }

  /* ---------- Démarrage ---------- */
  const page = document.body.dataset.page;
  if (page === 'home') initHome();
  else if (page === 'order') initOrderForm();
  else if (page === 'status') initStatus();
  else if (page === 'referral') initReferral();
})();
