(() => {
  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const PRIMARY_APK = 'https://github.com/SahilKumar337/AniPlay/releases/download/v5.0.0/AniPlay.apk';
  const SITE_URL = 'https://sahilkumar337.github.io/AniPlay/';

  const SCREENS = [
    {
      src: './assets/screen-detail.jpg',
      alt: 'AniPlay Detail view showing Episode 12 Airing Soon reminder card, synopsis, and episode tabs'
    },
    {
      src: './assets/screen-episodes.jpg',
      alt: 'AniPlay Episode queue listing episodes with direct download controls'
    },
    {
      src: './assets/screen-player.jpg',
      alt: 'AniPlay Media3 video player with live subtitles, Sub Sync button, and Server 1 and 2 switches'
    },
    {
      src: './assets/screen-clean.jpg',
      alt: 'AniPlay clean fullscreen cinema view displaying readable subtitles'
    },
    {
      src: './assets/screen-home.jpg',
      alt: 'AniPlay Home screen showing hero carousel and Continue Watching history'
    }
  ];

  // 1. Mobile Nav Drawer & Active Scrollspy
  const navToggle = document.getElementById('nav-toggle');
  const mobileDrawer = document.getElementById('mobile-drawer');
  if (navToggle && mobileDrawer) {
    navToggle.addEventListener('click', () => {
      const open = navToggle.getAttribute('aria-expanded') === 'true';
      navToggle.setAttribute('aria-expanded', String(!open));
      mobileDrawer.classList.toggle('is-open', !open);
    });
    mobileDrawer.querySelectorAll('a').forEach((a) => {
      a.addEventListener('click', () => {
        navToggle.setAttribute('aria-expanded', 'false');
        mobileDrawer.classList.remove('is-open');
      });
    });
  }

  const navLinks = Array.from(document.querySelectorAll('.nav-links a[href^="#"]'));
  const tracked = navLinks.map((a) => document.querySelector(a.getAttribute('href'))).filter(Boolean);
  function syncNav() {
    const y = window.scrollY + 140;
    let activeId = tracked[0]?.id || 'screens';
    for (const sec of tracked) {
      if (sec.offsetTop <= y) activeId = sec.id;
    }
    navLinks.forEach((a) => {
      const isCur = a.getAttribute('href') === `#${activeId}`;
      a.classList.toggle('is-current', isCur);
      if (isCur) a.setAttribute('aria-current', 'location');
      else a.removeAttribute('aria-current');
    });
  }
  window.addEventListener('scroll', syncNav, { passive: true });
  syncNav();

  // 2. Hero 3D Pointer Tilt + Bento Spotlight Hover (--mx, --my)
  if (!reducedMotion && window.matchMedia('(pointer: fine)').matches) {
    const devices = document.getElementById('hero-devices');
    const stage = document.getElementById('hero-showcase');
    if (devices && stage) {
      stage.addEventListener('pointermove', (e) => {
        const r = stage.getBoundingClientRect();
        const nx = (e.clientX - r.left) / r.width - 0.5;
        const ny = (e.clientY - r.top) / r.height - 0.5;
        devices.style.transform = `rotateX(${(-ny * 8).toFixed(2)}deg) rotateY(${(nx * 10).toFixed(2)}deg)`;
      });
      stage.addEventListener('pointerleave', () => {
        devices.style.transform = 'rotateX(0deg) rotateY(0deg)';
      });
    }

    document.querySelectorAll('.bento-card').forEach((card) => {
      card.addEventListener('pointermove', (e) => {
        const r = card.getBoundingClientRect();
        card.style.setProperty('--mx', `${e.clientX - r.left}px`);
        card.style.setProperty('--my', `${e.clientY - r.top}px`);
      });
    });
  }

  // 3. Interactive App Walkthrough
  const tourButtons = Array.from(document.querySelectorAll('[data-screen-index]'));
  const showcaseImg = document.getElementById('showcase-img');
  const stageCounter = document.getElementById('stage-counter');
  const stagePrev = document.getElementById('stage-prev');
  const stageNext = document.getElementById('stage-next');
  let screenIdx = 0;

  function setScreen(index) {
    const next = (index + SCREENS.length) % SCREENS.length;
    screenIdx = next;
    tourButtons.forEach((btn, i) => {
      const sel = i === next;
      btn.classList.toggle('is-active', sel);
      btn.setAttribute('aria-selected', String(sel));
    });
    if (showcaseImg) {
      showcaseImg.style.opacity = '0.55';
      showcaseImg.style.transform = 'scale(0.985)';
      showcaseImg.src = SCREENS[next].src;
      showcaseImg.alt = SCREENS[next].alt;
      requestAnimationFrame(() => {
        showcaseImg.style.opacity = '1';
        showcaseImg.style.transform = 'scale(1)';
      });
    }
    if (stageCounter) stageCounter.textContent = `0${next + 1} / 0${SCREENS.length}`;
  }

  tourButtons.forEach((btn, idx) => btn.addEventListener('click', () => setScreen(idx)));
  if (stagePrev) stagePrev.addEventListener('click', () => setScreen(screenIdx - 1));
  if (stageNext) stageNext.addEventListener('click', () => setScreen(screenIdx + 1));

  // 4. Interactive Mini Player Lab & Live Sub Sync Bento Widgets
  const streamStatus = document.getElementById('lab-stream-status');
  const modeBtns = Array.from(document.querySelectorAll('[data-track-mode]'));
  const srvBtns = Array.from(document.querySelectorAll('[data-srv]'));
  let curMode = 'SUB';
  let curSrv = '1';

  function updateLabReadout() {
    if (!streamStatus) return;
    const srvName = curSrv === '1' ? 'Server 1 (Primary)' : 'Server 2 (Backup)';
    const audioNote = curMode === 'SUB' ? 'Japanese Audio · Soft ASS/SRT' : 'English Dub · Hard-Synced';
    streamStatus.textContent = `${srvName} · ${audioNote}`;
  }
  modeBtns.forEach((b) => b.addEventListener('click', () => {
    curMode = b.dataset.trackMode || 'SUB';
    modeBtns.forEach((x) => x.classList.toggle('is-on', x === b));
    updateLabReadout();
  }));
  srvBtns.forEach((b) => b.addEventListener('click', () => {
    curSrv = b.dataset.srv || '1';
    srvBtns.forEach((x) => x.classList.toggle('is-on', x === b));
    updateLabReadout();
  }));

  let subOffset = 0.0;
  const subValEl = document.getElementById('sub-offset-val');
  const subCueEl = document.getElementById('sub-preview-line');
  const subMinus = document.getElementById('sub-minus');
  const subPlus = document.getElementById('sub-plus');
  function renderSubOffset() {
    const sign = subOffset > 0 ? '+' : '';
    if (subValEl) subValEl.textContent = `${sign}${subOffset.toFixed(1)}s`;
    if (subCueEl) {
      subCueEl.textContent = subOffset === 0
        ? 'Maomao, what brings you here? (In sync)'
        : `Maomao, what brings you here? (${sign}${subOffset.toFixed(1)}s shift)`;
    }
  }
  if (subMinus) subMinus.addEventListener('click', () => {
    subOffset = Math.max(-5, +(subOffset - 0.2).toFixed(1));
    renderSubOffset();
  });
  if (subPlus) subPlus.addEventListener('click', () => {
    subOffset = Math.min(5, +(subOffset + 0.2).toFixed(1));
    renderSubOffset();
  });

  // 5. Accessible FAQ Accordion
  document.querySelectorAll('.faq-trigger').forEach((trigger) => {
    trigger.addEventListener('click', () => {
      const expanded = trigger.getAttribute('aria-expanded') === 'true';
      const panelId = trigger.getAttribute('aria-controls');
      const panel = panelId ? document.getElementById(panelId) : null;
      trigger.setAttribute('aria-expanded', String(!expanded));
      if (panel) panel.hidden = expanded;
    });
  });

  // 6. 1-Tap Native Share / Copy Toast
  const toast = document.getElementById('copy-toast');
  let toastTimer = null;
  function showToast(msg) {
    if (!toast) return;
    toast.textContent = msg;
    toast.classList.add('is-shown');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('is-shown'), 2400);
  }
  document.querySelectorAll('[data-share-site]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const shareData = {
        title: 'AniPlay — Ad-free Android Anime App',
        text: 'Watch anime without popup tabs, switch servers in 1 tap, and save episodes offline.',
        url: SITE_URL
      };
      if (navigator.share) {
        try { await navigator.share(shareData); return; } catch (_) {}
      }
      try {
        await navigator.clipboard.writeText(SITE_URL);
        showToast('Copied AniPlay download link');
      } catch (_) {
        showToast(SITE_URL);
      }
    });
  });

  // 7. ?auto=1 updater compatibility
  const params = new URLSearchParams(window.location.search);
  if ((params.get('auto') === '1' || window.location.hash === '#autostart')) {
    const autoBanner = document.getElementById('auto-banner');
    if (autoBanner) autoBanner.classList.add('is-visible');
    setTimeout(() => { window.location.href = PRIMARY_APK; }, 1500);
  }

  // 8. Cinematic Lenis + GSAP ScrollTrigger Motion System (non-blocking, safe fallback)
  if (!reducedMotion && window.gsap) {
    const gsap = window.gsap;
    if (window.ScrollTrigger) gsap.registerPlugin(window.ScrollTrigger);

    // Subtle non-blocking hero entrance from partial displacement
    gsap.fromTo(
      '.hero-anim',
      { y: 18, opacity: 0.72 },
      { y: 0, opacity: 1, duration: 0.85, stagger: 0.08, ease: 'power3.out', clearProps: 'transform,opacity' }
    );

    if (window.Lenis && window.ScrollTrigger) {
      const lenis = new window.Lenis({ lerp: 0.085, smoothWheel: true, anchors: true });
      lenis.on('scroll', window.ScrollTrigger.update);
      gsap.ticker.add((time) => lenis.raf(time * 1000));
      gsap.ticker.lagSmoothing(0);
    }

    if (window.ScrollTrigger) {
      document.querySelectorAll('[data-reveal-group]').forEach((group) => {
        const items = group.querySelectorAll('[data-reveal-item]');
        if (!items.length) return;
        gsap.fromTo(
          items,
          { y: 22, opacity: 0.85 },
          {
            y: 0,
            opacity: 1,
            duration: 0.75,
            stagger: 0.06,
            ease: 'power3.out',
            immediateRender: false,
            clearProps: 'transform,opacity',
            scrollTrigger: {
              trigger: group,
              start: 'top 84%',
              once: true
            }
          }
        );
      });
    }
  }
})();
