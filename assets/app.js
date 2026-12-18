(() => {
  const SCREENS = [
    {
      title: 'Anime Details & IST Airing Countdown',
      caption: 'Checks local Indian Standard Time airing schedules, adds reminders, and displays episodes, recommendations, and comments.',
      src: './assets/screen-detail.jpg',
      alt: 'AniPlay Anime Detail screen displaying Episode 12 Airing Soon reminder card, Synopsis, Play, and Downloads buttons'
    },
    {
      title: 'Episode Queue & Offline MP4 Saves',
      caption: 'Browse full episode lists, filter seasons, or save episodes as MP4 video with matched SRT subtitles.',
      src: './assets/screen-episodes.jpg',
      alt: 'AniPlay Episode list displaying episode titles and per-episode download buttons'
    },
    {
      title: 'Focused Fullscreen Cinema',
      caption: 'Edge-to-edge native playback with auto-hiding player controls and lock orientation for focused viewing.',
      src: './assets/screen-clean.jpg',
      alt: 'AniPlay clean fullscreen playback view showing subtitle rendering without cluttered controls'
    },
    {
      title: 'Native Player, Sub Sync & Dual Servers',
      caption: 'Switch Subtitled or Dubbed audio, toggle Server 1 and Server 2 inside the player, nudge subtitle timing live, or open Picture-in-Picture.',
      src: './assets/screen-player.jpg',
      alt: 'AniPlay video player HUD showing subtitle overlay, Sub Sync control, playback speed selector, Sub/Dub switcher, and Server 1 and 2 toggles'
    },
    {
      title: 'Home Feed & Continue Watching',
      caption: 'Personalized hero carousel, live Continue Watching cards with resume timestamps, and zero popup ads.',
      src: './assets/screen-home.jpg',
      alt: 'AniPlay Home screen showing The Apothecary Diaries Season 3 banner, Continue Watching cards, and bottom navigation bar'
    }
  ];

  const PRIMARY_APK = 'https://github.com/SahilKumar337/AniPlay/releases/download/v5.0.0/AniPlay.apk';
  const SITE_URL = 'https://sahilkumar337.github.io/AniPlay/';

  // Reveal hero entrance cleanly right after first paint
  requestAnimationFrame(() => {
    document.documentElement.classList.add('m-enter-done');
  });

  // Mobile nav drawer
  const navToggle = document.getElementById('nav-toggle');
  const mobileDrawer = document.getElementById('mobile-drawer');
  if (navToggle && mobileDrawer) {
    navToggle.addEventListener('click', () => {
      const open = navToggle.getAttribute('aria-expanded') === 'true';
      navToggle.setAttribute('aria-expanded', String(!open));
      mobileDrawer.classList.toggle('is-open', !open);
    });
    mobileDrawer.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', () => {
        navToggle.setAttribute('aria-expanded', 'false');
        mobileDrawer.classList.remove('is-open');
      });
    });
  }

  // Active nav link highlight on scroll
  const navSectionLinks = Array.from(document.querySelectorAll('.nav__links a[href^="#"]'));
  const observedSections = navSectionLinks
    .map((a) => document.querySelector(a.getAttribute('href')))
    .filter(Boolean);

  function updateCurrentNav() {
    const marker = window.scrollY + 120;
    let currentId = observedSections[0]?.id || 'screens';
    for (const sec of observedSections) {
      if (sec.offsetTop <= marker) currentId = sec.id;
    }
    navSectionLinks.forEach((a) => {
      const active = a.getAttribute('href') === `#${currentId}`;
      a.classList.toggle('is-current', active);
      if (active) a.setAttribute('aria-current', 'location');
      else a.removeAttribute('aria-current');
    });
  }
  window.addEventListener('scroll', updateCurrentNav, { passive: true });
  updateCurrentNav();

  // Interactive screen showcase
  const screenTabs = Array.from(document.querySelectorAll('[data-screen-index]'));
  const screenImg = document.getElementById('showcase-img');
  const screenCounter = document.getElementById('showcase-counter');
  const screenPrev = document.getElementById('screen-prev');
  const screenNext = document.getElementById('screen-next');
  let activeIdx = 0;

  function setScreen(index) {
    const nextIdx = (index + SCREENS.length) % SCREENS.length;
    activeIdx = nextIdx;
    const item = SCREENS[nextIdx];
    screenTabs.forEach((tab, i) => {
      const selected = i === nextIdx;
      tab.classList.toggle('is-active', selected);
      tab.setAttribute('aria-selected', String(selected));
    });
    if (screenImg) {
      screenImg.style.opacity = '0.7';
      screenImg.src = item.src;
      screenImg.alt = item.alt;
      requestAnimationFrame(() => {
        screenImg.style.opacity = '1';
      });
    }
    if (screenCounter) {
      screenCounter.textContent = `0${nextIdx + 1} / 0${SCREENS.length}`;
    }
  }

  screenTabs.forEach((tab, idx) => {
    tab.addEventListener('click', () => setScreen(idx));
  });
  if (screenPrev) screenPrev.addEventListener('click', () => setScreen(activeIdx - 1));
  if (screenNext) screenNext.addEventListener('click', () => setScreen(activeIdx + 1));

  // Accessible FAQ accordion
  document.querySelectorAll('.faq-trigger').forEach((trigger) => {
    trigger.addEventListener('click', () => {
      const expanded = trigger.getAttribute('aria-expanded') === 'true';
      const panelId = trigger.getAttribute('aria-controls');
      const panel = panelId ? document.getElementById(panelId) : null;
      trigger.setAttribute('aria-expanded', String(!expanded));
      if (panel) panel.hidden = expanded;
    });
  });

  // 1-tap Share / Copy Site Link
  const toast = document.getElementById('copy-toast');
  let toastTimer = null;
  function showToast(msg) {
    if (!toast) return;
    toast.textContent = msg;
    toast.classList.add('is-shown');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.remove('is-shown');
    }, 2400);
  }

  document.querySelectorAll('[data-share-site]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const shareData = {
        title: 'AniPlay — Ad-free Android Anime App',
        text: 'Watch anime without popup tabs, switch servers in 1 tap, and save episodes offline.',
        url: SITE_URL
      };
      if (navigator.share) {
        try {
          await navigator.share(shareData);
          return;
        } catch (_) {
          // fall back to clipboard if canceled or unsupported
        }
      }
      try {
        await navigator.clipboard.writeText(SITE_URL);
        showToast('Copied AniPlay download link');
      } catch (_) {
        showToast(SITE_URL);
      }
    });
  });

  // Preserve updater compatibility ONLY when explicitly opened with ?auto=1 or #autostart
  const params = new URLSearchParams(window.location.search);
  const wantsAuto = params.get('auto') === '1' || window.location.hash === '#autostart';
  const autoBanner = document.getElementById('auto-banner');
  if (wantsAuto && autoBanner) {
    autoBanner.classList.add('is-visible');
    setTimeout(() => {
      window.location.href = PRIMARY_APK;
    }, 1500);
  }
})();
