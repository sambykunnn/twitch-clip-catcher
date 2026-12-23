// Runs on Twitch pages and inside Twitch player frames embedded on other sites.
(() => {
  const isFrame = window !== window.top;

  if (isFrame) {
    const report = () => {
      const slug = Core.slugFromUrl(location.href);
      if (slug) Core.send("embed", { slug }).catch(() => {});
    };
    chrome.runtime.onMessage.addListener((m) => { if (m?.type === "report") report(); });
    report();
    return;
  }

  let host = null;
  let slug = null;
  let card = null;
  let ui = null;
  let jobs = [];
  let prefs = null;
  let request = 0;

  function mount() {
    host = document.createElement("div");
    host.id = "clip-catcher";
    const root = host.attachShadow({ mode: "open" });
    const label = h("span", { class: "pill-label", text: "Download clip" });
    const fill = h("span", { class: "pill-fill" });
    const pill = h("button", { type: "button", class: "pill", "aria-expanded": "false", onclick: () => toggle() },
      fill, icon("download"), label);
    const panel = h("div", { class: "panel", role: "dialog", "aria-label": "Download clip", hidden: true });
    const style = h("style", { text: `
      :host { all: initial; position: fixed; z-index: 9000; right: 20px; bottom: 20px; font: 13px/1.4 var(--font); color: var(--text); }
      [hidden] { display: none !important; }
      .wrap { display: flex; flex-direction: column; align-items: flex-end; gap: 8px; }
      .pill { position: relative; overflow: hidden; display: flex; align-items: center; gap: 8px; height: 40px; padding: 0 16px 0 13px;
        border-radius: 8px; background: var(--accent); color: #fff; font: 650 13px/1 var(--font); font-variant-numeric: tabular-nums;
        box-shadow: 0 4px 14px rgb(0 0 0 / .35); }
      .pill:hover { background: var(--accent-hover); }
      .pill > :not(.pill-fill) { position: relative; }
      .pill-fill { position: absolute; inset: 0; background: var(--accent); transform-origin: left; transform: scaleX(0); transition: transform .4s linear; }
      .pill.busy { background: #3d2468; }
      .panel { width: 350px; padding: 14px; border-radius: 12px; background: var(--bg); border: 1px solid var(--line); box-shadow: 0 10px 30px rgb(0 0 0 / .45); }
      .status { margin: 0; color: var(--muted); }
      .panel .secondary { margin-top: 10px; } .done .secondary { margin-top: 0; }
    ` });
    const wrap = h("div", { class: "wrap", hidden: true }, panel, pill);
    const link = h("link", { rel: "stylesheet", href: chrome.runtime.getURL("lib/card.css"), onload: () => { wrap.hidden = false; } });
    root.append(link, style, wrap);
    // Twitch has page-wide keyboard shortcuts that shouldn't fire from the panel.
    for (const type of ["keydown", "keyup", "keypress"]) {
      host.addEventListener(type, (e) => {
        if (type === "keydown" && e.key === "Escape" && !panel.hidden) { toggle(false); pill.focus(); }
        e.stopPropagation();
      });
    }
    ui = { pill, label, fill, panel };
    document.body.append(host);
  }

  function unmount() {
    host?.remove();
    host = ui = card = null;
    request++;
  }

  function toggle(open = ui.panel.hidden) {
    ui.panel.hidden = !open;
    ui.pill.setAttribute("aria-expanded", String(open));
    if (open && !card) load();
  }

  async function load() {
    const mine = ++request;
    ui.panel.replaceChildren(h("p", { class: "status", role: "status", text: "Loading clip…" }));
    try {
      const clip = await Core.send("clip", { slug });
      if (mine !== request) return;
      card = createCard({ clip, prefs });
      ui.panel.replaceChildren(card.el);
      card.setJobs(jobs);
    } catch (e) {
      if (mine !== request) return;
      ui.panel.replaceChildren(h("p", { class: "status", role: "alert", text: e.message }),
        h("button", { type: "button", class: "secondary", text: "Try again", onclick: load }));
    }
  }

  function drawPill() {
    if (!ui) return;
    const mine = jobs.filter((j) => j.slug === slug);
    const job = mine.find(Core.isActive);
    const r = job && Core.ratio(job);
    ui.pill.classList.toggle("busy", !!job);
    ui.fill.style.transform = `scaleX(${r || 0})`;
    ui.label.textContent = job
      ? (job.state === "paused" ? "Paused " : "Downloading ") + percent(job)
      : mine[0]?.state === "complete" ? "Clip saved" : "Download clip";
  }

  function check() {
    if (!chrome.runtime?.id) { // the extension was reloaded or removed
      clearInterval(poll);
      return unmount();
    }
    const next = prefs.button ? Core.slugFromUrl(location.href) : null;
    if (next !== slug) {
      unmount();
      slug = next;
    }
    if (slug && !host) { mount(); drawPill(); }
    else if (host && !host.isConnected) document.body.append(host); // Twitch re-rendered the page
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.prefs) { prefs = { ...prefs, ...changes.prefs.newValue }; check(); }
    if (changes.jobs) {
      jobs = changes.jobs.newValue || [];
      card?.setJobs(jobs);
      drawPill();
    }
  });
  document.addEventListener("pointerdown", (e) => {
    if (ui && !ui.panel.hidden && !e.composedPath().includes(host)) toggle(false);
  }, true);

  let poll;
  (async () => {
    prefs = await Core.getPrefs();
    jobs = (await chrome.storage.local.get("jobs")).jobs || [];
    check();
    poll = setInterval(check, 700); // Twitch changes pages without reloading
  })();
})();
