/* motion.js — микроанимации интерфейса. Работает поверх SPA, ничего не меняет в вёрстке.
   Отключается целиком при prefers-reduced-motion. */
(() => {
  if (!window.matchMedia || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const EASE = "cubic-bezier(.22,1,.36,1)";
  const app = document.getElementById("app");
  if (!app) return;

  /* ---------- 02 · Скользящий индикатор у фильтров (#chips) ---------- */
  function placePill(ch, instant) {
    const pill = ch.querySelector(".m-pill"), on = ch.querySelector("button.on");
    if (!pill || !on) return;
    pill.classList.toggle("m-now", !!instant);
    pill.style.width = on.offsetWidth + "px";
    pill.style.height = on.offsetHeight + "px";
    pill.style.transform = `translate(${on.offsetLeft}px,${on.offsetTop}px)`;
    if (instant) { void pill.offsetWidth; pill.classList.remove("m-now"); }
  }
  function setupChips() {
    document.querySelectorAll(".chips").forEach(ch => {
      if (ch.querySelector(".m-pill")) return;
      const pill = document.createElement("span");
      pill.className = "m-pill"; pill.setAttribute("aria-hidden", "true");
      ch.prepend(pill); ch.classList.add("m-ind");
      placePill(ch, true);
    });
  }
  addEventListener("resize", () => document.querySelectorAll(".chips.m-ind").forEach(ch => placePill(ch, true)));

  /* ---------- 10 · Анимация при фильтрации домов ---------- */
  let filterAnims = [];
  document.addEventListener("click", e => {
    const b = e.target.closest(".chips button");
    if (!b) return;
    // обработчик сайта уже отработал (он подписан раньше) — двигаем индикатор и показываем карточки
    requestAnimationFrame(() => {
      const ch = b.closest(".chips"); if (ch) placePill(ch, false);
      filterAnims.forEach(a => a.cancel()); filterAnims = [];   // прерываемо: быстрый клик не копит анимации
      let i = 0;
      document.querySelectorAll(".street:not([hidden])").forEach(st => {
        [st.querySelector(".st-h"), ...st.querySelectorAll(".card")].forEach(el => {
          if (!el) return;
          el.classList.remove("m-rv"); el.classList.add("m-in");
          filterAnims.push(el.animate(
            [{ opacity: 0, transform: "translateY(18px)" }, { opacity: 1, transform: "none" }],
            { duration: 520, delay: Math.min(i++ * 55, 440), easing: EASE, fill: "backwards" }));
        });
      });
    });
  });

  /* ---------- 03 · Счётчики в блоках цифр ---------- */
  const NUM = /^(\D*?)(\d{1,3}(?:[   ]\d{3})+|\d+)(?:([.,])(\d+))?(.*)$/;
  function fmt(v, sep, dec, dsep) {
    let s = dec ? v.toFixed(dec) : String(Math.round(v));
    let [int, fr] = s.split(".");
    if (sep) int = int.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
    return fr ? int + dsep + fr : int;
  }
  function count(el) {
    const orig = el.textContent, m = orig.match(NUM);
    if (!m || /[$€₽]/.test(orig)) return;   // цены не «накручиваем»
    const sepM = m[2].match(/[   ]/), sep = sepM ? sepM[0] : "";
    const dec = m[4] ? m[4].length : 0;
    const target = parseFloat(m[2].replace(/\D/g, "") + (dec ? "." + m[4] : ""));
    if (!(target > 0)) return;
    el.style.minWidth = el.getBoundingClientRect().width + "px";
    el.classList.add("m-cnt");
    const T = 1300, t0 = performance.now();
    let last = orig;
    const step = now => {
      if (el.textContent !== last) return;              // текст поменял кто-то другой (например, перевод на EN) — не мешаем
      const k = Math.min(1, (now - t0) / T), e = 1 - Math.pow(2, -10 * k);
      last = k < 1 ? m[1] + fmt(target * e, sep, dec, m[3] || ",") + m[5] : orig;
      el.textContent = last;
      if (k < 1) requestAnimationFrame(step);
      else { el.style.minWidth = ""; }
    };
    requestAnimationFrame(step);
  }
  const numIO = "IntersectionObserver" in window && new IntersectionObserver(es => es.forEach(e => {
    if (e.isIntersecting) { numIO.unobserve(e.target); count(e.target); }
  }), { threshold: .6 });

  /* ---------- Плавное появление карточек ниже первого экрана ---------- */
  const rvIO = "IntersectionObserver" in window && new IntersectionObserver(es => es.forEach(e => {
    if (!e.isIntersecting) return;
    rvIO.unobserve(e.target);
    const sib = [...e.target.parentElement.children].filter(x => x.classList.contains("m-rv") && !x.classList.contains("m-in"));
    e.target.style.transitionDelay = Math.min(Math.max(0, sib.indexOf(e.target)), 4) * 80 + "ms";
    e.target.classList.add("m-in");
    setTimeout(() => { e.target.style.transitionDelay = ""; }, 1400);
  }), { rootMargin: "0px 0px -8% 0px" });

  function setup() {
    setupChips();
    if (numIO) document.querySelectorAll(".nums b:not([data-m])").forEach(b => { b.dataset.m = "1"; numIO.observe(b); });
    if (rvIO) {
      const vh = innerHeight;
      document.querySelectorAll(".card, .t2, .person, .co").forEach(el => {
        if (el.dataset.m) return; el.dataset.m = "1";
        if (el.getBoundingClientRect().top < vh * .92) return;  // то, что уже видно, не прячем
        el.classList.add("m-rv"); rvIO.observe(el);
      });
    }
  }

  /* ---------- Переход между страницами + направление (вперёд / назад) ---------- */
  let back = false, pageAnim = null;
  addEventListener("popstate", () => { back = true; });
  new MutationObserver(() => {
    if (pageAnim) pageAnim.cancel();
    pageAnim = app.animate(
      [{ opacity: 0, transform: `translateY(${back ? -14 : 14}px)` }, { opacity: 1, transform: "none" }],
      { duration: 480, easing: EASE });
    pageAnim.onfinish = () => { pageAnim = null; };
    back = false;
    requestAnimationFrame(setup);
  }).observe(app, { childList: true });

  if (document.readyState === "complete") setup(); else addEventListener("load", setup);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => document.querySelectorAll(".chips.m-ind").forEach(ch => placePill(ch, true)));
})();
