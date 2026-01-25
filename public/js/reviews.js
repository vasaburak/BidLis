// public/js/reviews.js
(function () {
  // ===== DOM refs
  const listEl = document.getElementById('reviews-list');
  const pagerEl = document.getElementById('reviews-pager');
  const sortEl = document.getElementById('reviews-sort');     // може не існувати (опційно)
  const filterEl = document.getElementById('reviews-filter'); // може не існувати (опційно)
  const openBtn = document.getElementById('open-review-modal');
  const modal = document.getElementById('review-modal');
  const closeModalBtn = document.getElementById('close-review-modal');
  const form = document.getElementById('review-form');
  const starsEl = document.getElementById('stars-input');
  const textEl = document.getElementById('text-input');
  const photoEl = document.getElementById('photo-input');
  const submitBtn = document.getElementById('review-submit');
  const starFilterEl = document.getElementById('rvx-star-filter'); // контейнер чіпів фільтра

  // прапор адміна з EJS (може не бути)
  const isAdmin = document.getElementById('is-admin-flag')?.dataset.isAdmin === 'true';

  // ===== NEW: mobile detection & toggle
  const isMobile = window.matchMedia('(max-width: 480px)').matches;

  // Додати стилі для приховування (щоб не чіпати ваш CSS)
  (function injectMobileStyle(){
    if (!document.getElementById('rvx-reviews-mobile-style')) {
      const style = document.createElement('style');
      style.id = 'rvx-reviews-mobile-style';
      style.textContent = `
        @media (max-width:480px){
          .rvx-mobile-hide{display:none !important;}
          #reviews-list, #reviews-pager{transition:opacity .2s ease;}
        }
      `;
      document.head.appendChild(style);
    }
  })();

  // Додати кнопку "Pokaż opinie", якщо її немає у верстці
  let mobileToggleBtn = document.getElementById('rvx-open-list');
  (function ensureMobileToggle(){
    if (!isMobile) return;
    if (!mobileToggleBtn) {
      const section = document.querySelector('.rvx-reviews') || listEl?.closest('section');
      if (section) {
        const wrap = document.createElement('div');
        wrap.className = 'rvx-mobile-toggle';
        wrap.style.margin = '10px 0 12px';
        wrap.innerHTML = `
          <button id="rvx-open-list" class="rvx-btn rvx-btn-secondary" aria-expanded="false"
                  aria-controls="reviews-list reviews-pager" style="width:100%;justify-content:center;">
            Pokaż opinie
          </button>`;
        section.insertBefore(wrap, listEl);
        mobileToggleBtn = wrap.querySelector('#rvx-open-list');
      }
    }
  })();

  // ===== State
  let state = {
    page: 1,
    pageSize: isMobile ? 5 : 8,   // NEW: мобайл показує по 5
    sort: 'newest',
    filter: 'all',
    stars: null,
    isOpen: isMobile ? false : true // NEW: мобайл закрито за замовчуванням
  };
  let starCounts = null; // кеш лічильників ★
  let hasLoadedOnce = false; // NEW: щоби не тягнути зайве на мобайлі

  // ===== UI helpers
  function starHTML(n) {
    return `<span class="stars" aria-label="${n}/5">${'★'.repeat(n)}${'☆'.repeat(5 - n)}</span>`;
  }
  function starIcon(n) {
    return '★'.repeat(n) + '☆'.repeat(5 - n);
  }
  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
    }[c]));
  }

  // ===== Cards render
  function cardHTML(r) {
    const date = new Date(r.createdAt).toLocaleDateString();
    const img = r.photoUrl ? `<img class="review-photo" src="${r.photoUrl}" alt="zdjęcie opinii">` : '';
    const adminBar = isAdmin
      ? `<div class="review-admin">
           <button class="review-admin-btn" data-act="delete-review" data-id="${r.id}" title="Usuń opinię">Usuń</button>
         </div>`
      : '';
    return `
      <div class="review-card" data-review-id="${r.id}">
        <div class="review-head">
          <div class="review-user">${r.userName}</div>
          <div class="review-meta">${starHTML(r.rating)}<span class="review-date">${date}</span></div>
        </div>
        <div class="review-text">${escapeHtml(r.text)}</div>
        ${img}
        ${r.isEdited ? '<div class="review-edited">Edytowano</div>' : ''}
        ${adminBar}
      </div>
    `;
  }

  function render(items, page, totalPages) {
    listEl.innerHTML = items.map(cardHTML).join('') || '<div class="empty">Brak opinii — bądź pierwszy!</div>';
    const prevDis = page <= 1 ? 'disabled' : '';
    const nextDis = page >= totalPages ? 'disabled' : '';
    pagerEl.innerHTML = `
      <button ${prevDis} data-act="prev">Poprzednia</button>
      <span class="rvx-page-info">Strona ${page}/${totalPages || 1}</span>
      <button ${nextDis} data-act="next">Następna</button>
    `;
  }

  // ===== Fetch list
  function fetchData() {
    const params = new URLSearchParams({
      page: String(state.page),
      pageSize: String(state.pageSize),
      sort: state.sort,
      filter: state.filter
    });
    // важливо: перевіряємо саме на null, щоб 1..5 проходили
    if (state.stars != null) params.set('stars', String(state.stars));

    const url = '/reviews?' + params.toString();
    console.log('[reviews] GET', url);

    fetch(url)
      .then(r => r.json())
      .then(d => {
        if (!d.ok) throw new Error('Błąd pobierania opinii');
        render(d.items, d.page, d.totalPages);
        hasLoadedOnce = true;
      })
      .catch(() => {
        listEl.innerHTML = '<div class="error">Nie udało się załadować opinii.</div>';
      });
  }

  // ===== Stats for star filter
  function renderStarFilter(counts) {
    if (!starFilterEl) return;
    const data = counts || starCounts || { 1:0, 2:0, 3:0, 4:0, 5:0 };
    const total = Object.values(data).reduce((a,b)=>a+b,0);
    const active = state.stars; // null => "Wszystkie"

    const btn = (n) => `
      <button type="button" class="rvx-chip ${active===n?'active':''}" data-stars="${n}" aria-pressed="${active===n}">
        <span class="rvx-chip-stars">${starIcon(n)}</span>
        <span class="rvx-chip-count">${data[n] || 0}</span>
      </button>`;

    starFilterEl.innerHTML = `
      <button type="button" class="rvx-chip ${active==null?'active':''}" data-stars="all" aria-pressed="${active==null}">
        <span class="rvx-chip-all">Wszystkie</span>
        <span class="rvx-chip-count">${total}</span>
      </button>
      ${[5,4,3,2,1].map(btn).join('')}
    `;
  }

  function fetchStats() {
    console.log('[reviews] GET /reviews/stats');
    fetch('/reviews/stats')
      .then(r => r.json())
      .then(d => {
        if (!d.ok) throw new Error();
        starCounts = d.counts || {1:0,2:0,3:0,4:0,5:0};
        renderStarFilter(starCounts);
      })
      .catch(() => {
        if (!starCounts) starCounts = {1:0,2:0,3:0,4:0,5:0};
        renderStarFilter(starCounts);
      });
  }

  // ===== NEW: mobile open/close
  function applyMobileVisibility() {
    if (!isMobile) return;
    if (state.isOpen) {
      listEl.classList.remove('rvx-mobile-hide');
      pagerEl.classList.remove('rvx-mobile-hide');
      if (mobileToggleBtn) {
        mobileToggleBtn.textContent = 'Ukryj';
        mobileToggleBtn.setAttribute('aria-expanded', 'true');
      }
      if (!hasLoadedOnce) fetchData();
    } else {
      listEl.classList.add('rvx-mobile-hide');
      pagerEl.classList.add('rvx-mobile-hide');
      if (mobileToggleBtn) {
        mobileToggleBtn.textContent = 'Pokaż';
        mobileToggleBtn.setAttribute('aria-expanded', 'false');
      }
    }
  }

  mobileToggleBtn?.addEventListener('click', () => {
    state.isOpen = !state.isOpen;
    applyMobileVisibility();
  });

  // ===== Events: star filter chips
  starFilterEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('.rvx-chip');
    if (!btn) return;
    const v = btn.dataset.stars;
    state.stars = (v === 'all') ? null : Number(v);
    state.page = 1;
    renderStarFilter(starCounts); // підсвітити активне одразу

    // NEW: авто-відкриття на мобайлі, якщо не "Wszystkie"
    if (isMobile && state.stars != null && !state.isOpen) {
      state.isOpen = true;
      applyMobileVisibility();
    }

    // якщо мобайл і закрито та "Wszystkie" — не вантажимо
    if (isMobile && !state.isOpen && state.stars == null) return;

    fetchData();
  });

  // ===== Admin delete
  listEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act="delete-review"]');
    if (!btn) return;
    const id = btn.getAttribute('data-id');
    if (!id) return;
    if (!confirm('Na pewno usunąć tę opinię?')) return;

    fetch(`/reviews/${id}`, { method: 'DELETE' })
      .then(r => r.json())
      .then(d => {
        if (!d.ok) throw new Error();
        const card = listEl.querySelector(`.review-card[data-review-id="${id}"]`);
        if (card) card.remove();
        // оновити і список, і лічильники
        fetchStats();
        fetchData();
      })
      .catch(() => alert('Nie udało się usunąć opinii.'));
  });

  // ===== Pager
  pagerEl?.addEventListener('click', (e) => {
    const act = e.target.getAttribute('data-act');
    if (act === 'prev' && state.page > 1) { state.page--; fetchData(); }
    if (act === 'next') { state.page++; fetchData(); }
  });

  // ===== (Опційно) старі селекти — якщо ще є в шаблоні
  sortEl?.addEventListener('change', () => {
    state.sort = sortEl.value; state.page = 1;

    // якщо мобайл і закрито — не вантажимо
    if (isMobile && !state.isOpen) return;
    fetchData();
  });
  filterEl?.addEventListener('change', () => {
    state.filter = filterEl.value; state.page = 1;

    if (isMobile && !state.isOpen) return;
    fetchData();
  });

  // ===== Modal: lock body scroll (щоб не стрибав фон)
  function lockBodyScroll() {
    const y = window.scrollY || document.documentElement.scrollTop || 0;
    document.body.dataset.rvxScrollY = String(y);
    const prevBehavior = document.documentElement.style.scrollBehavior;
    document.documentElement.dataset.rvxPrevScrollBehavior = prevBehavior || '';
    document.documentElement.style.scrollBehavior = 'auto';

    document.body.style.position = 'fixed';
    document.body.style.top = `-${y}px`;
    document.body.style.left = '0';
    document.body.style.right = '0';
    document.body.style.width = '100%';
  }
  function unlockBodyScroll() {
    const y = parseInt(document.body.dataset.rvxScrollY || '0', 10);
    document.body.style.position = '';
    document.body.style.top = '';
    document.body.style.left = '';
    document.body.style.right = '';
    document.body.style.width = '';
    const prevBehavior = document.documentElement.dataset.rvxPrevScrollBehavior || '';
    document.documentElement.style.scrollBehavior = prevBehavior;
    window.scrollTo(0, y);
    delete document.body.dataset.rvxScrollY;
    delete document.documentElement.dataset.rvxPrevScrollBehavior;
  }

  openBtn?.addEventListener('click', () => {
    modal.classList.add('show');
    lockBodyScroll();
  });
  closeModalBtn?.addEventListener('click', closeModal);
  document.getElementById('close-review-modal-2')?.addEventListener('click', closeModal);
  modal?.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
  document.querySelector('.rvx-modal-card')?.addEventListener('click', (e) => e.stopPropagation());

  function closeModal() {
    modal.classList.remove('show');
    unlockBodyScroll();
    form?.reset();
    starsEl?.setAttribute('data-value', '0');
    [...document.querySelectorAll('.rvx-star-picker .rvx-star')].forEach(s => s.classList.remove('active'));
  }

  // ===== Modal: rating stars click
  document.querySelectorAll('.rvx-star-picker .rvx-star').forEach(star => {
    star.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const val = Number(star.getAttribute('data-star'));
      starsEl.setAttribute('data-value', String(val));
      document.querySelectorAll('.rvx-star-picker .rvx-star').forEach(s => {
        const v = Number(s.getAttribute('data-star'));
        s.classList.toggle('active', v <= val);
      });
    });
  });

  // ===== First load
  renderStarFilter(); // скелетон
  fetchStats();       // підтягнути реальні лічильники

  if (isMobile) {
    // мобайл: ховаємо список/пейджер до відкриття, нічого не вантажимо
    listEl.classList.add('rvx-mobile-hide');
    pagerEl.classList.add('rvx-mobile-hide');
  } else {
    // десктоп: як і раніше — одразу тягнемо
    fetchData();
  }
})();