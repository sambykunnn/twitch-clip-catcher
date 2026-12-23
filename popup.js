const $ = (id) => document.getElementById(id);
let prefs;
let jobs = [];
let card = null;
let cardJobId = null; // the job shown in the card, left out of the list below it
let request = 0;

/* ---------- Clip ---------- */

const message = (title, text, button) =>
  h("div", { class: "message" }, h("h2", { text: title }), h("p", { text }), button);

async function showClip(slug) {
  const mine = ++request;
  card = null;
  cardJobId = null;
  $("clip").replaceChildren(h("div", { class: "loading", role: "status" },
    h("div", { class: "thumb" }), h("p", { text: "Loading clip…" })));
  drawList();
  try {
    const clip = await Core.send("clip", { slug });
    if (mine !== request) return;
    const img = clip.thumb && h("img", { src: clip.thumb, alt: "", onerror: (e) => e.target.remove() });
    card = createCard({
      clip, prefs,
      onchange: (job) => { cardJobId = job?.id ?? null; drawList(); },
    });
    $("clip").replaceChildren(
      h("div", { class: "thumb" }, img, h("span", { class: "duration", text: Core.clock(clip.duration) })), card.el);
    card.setJobs(jobs);
  } catch (e) {
    if (mine !== request) return;
    $("clip").replaceChildren(message("Couldn't load the clip", e.message,
      h("button", { type: "button", class: "secondary", text: "Try again", onclick: () => showClip(slug) })));
  }
}

function showSlugs(slugs, index = 0) {
  $("pager").hidden = slugs.length < 2;
  if (slugs.length > 1) {
    const go = (d) => {
      showSlugs(slugs, (index + d + slugs.length) % slugs.length);
      $("pager").querySelector(d < 0 ? ".prev" : ".next").focus();
    };
    const prev = iconButton("play", "Previous clip", () => go(-1));
    const next = iconButton("play", "Next clip", () => go(1));
    prev.classList.add("prev");
    next.classList.add("next");
    $("pager").replaceChildren(h("span", { text: `Clip ${index + 1} of ${slugs.length} on this page` }), prev, next);
  }
  showClip(slugs[index]);
}

$("paste").addEventListener("submit", (e) => {
  e.preventDefault();
  const slug = Core.slugFromText($("link").value);
  $("paste-error").textContent = slug ? "" : "That isn't a Twitch clip link. Copy one from the clip's Share menu.";
  if (!slug) return $("link").focus();
  $("link").value = "";
  showSlugs([slug]);
  scrollTo(0, 0);
});

/* ---------- Downloads ---------- */

const rows = new Map(); // job id -> { state, el, update }

function buildRow(job) {
  const act = (action) => async () => {
    try { await Core.send("job", { id: job.id, action }); }
    catch (e) { el.classList.add("is-error"); sub.textContent = e.message; }
  };
  const active = Core.isActive(job);
  const bar = active && progressBar(`Downloading ${job.title}`);
  const sub = h("div", { class: "job-sub" });
  const buttons = {
    starting: [],
    downloading: [["pause", "Pause", "pause"], ["close", "Cancel download", "cancel"]],
    paused: [["play", "Resume", "resume"], ["close", "Cancel download", "cancel"]],
    complete: [["folder", "Show in folder", "show"], ["close", "Remove from list", "remove"]],
    error: [["retry", "Try again", "retry"], ["close", "Remove from list", "remove"]],
  }[job.state];
  const el = h("li", { class: "job" + (job.state === "error" ? " is-error" : "") },
    h("img", { src: job.thumb || "icons/48.png", alt: "" }),
    h("div", { class: "job-body" },
      h("div", { class: "job-title", text: job.title || "Loading clip…", title: job.title }), bar && bar.el, sub),
    h("div", { class: "job-actions" }, ...buttons.map(([i, label, action]) => iconButton(i, label, act(action)))));
  return {
    el,
    update(j) {
      if (bar) {
        bar.set(j);
        sub.textContent = [percent(j), Core.progressText(j, true)].filter(Boolean).join(" · ");
      } else if (j.state === "error") sub.textContent = j.error;
      else sub.textContent = `${j.label} · ${Core.bytes(j.total)} · ${j.channel}`;
    },
  };
}

function drawList() {
  const shown = jobs.filter((j) => j.id !== cardJobId);
  $("downloads").hidden = !shown.length;
  $("clear").hidden = shown.every(Core.isActive);
  const els = shown.map((job) => {
    const id = job.state + job.title;
    let row = rows.get(job.id);
    if (row?.id !== id) {
      row = { id, ...buildRow(job) };
      rows.set(job.id, row);
      row.update(job);
    } else if (Core.isActive(job)) row.update(job);
    return row.el;
  });
  const now = [...$("list").children];
  if (now.length !== els.length || els.some((el, i) => el !== now[i])) $("list").replaceChildren(...els);
}

$("clear").addEventListener("click", () => Core.send("clear"));

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.jobs) return;
  jobs = changes.jobs.newValue || [];
  if (card) card.setJobs(jobs);
  else drawList();
});

/* ---------- Settings ---------- */

$("settings-btn").append(icon("settings"));
$("settings-btn").addEventListener("click", () => {
  const open = $("settings").toggleAttribute("hidden") === false;
  $("settings-btn").setAttribute("aria-expanded", String(open));
});

/* ---------- Start ---------- */

(async () => {
  prefs = await Core.getPrefs();
  for (const key of ["button", "saveAs"]) {
    const box = $("pref-" + key);
    box.checked = prefs[key];
    box.addEventListener("change", () => { prefs[key] = box.checked; Core.setPrefs({ [key]: box.checked }); });
  }
  jobs = (await chrome.storage.local.get("jobs")).jobs || [];
  // ?tab= lets the popup page be opened in a normal tab for testing.
  const forced = Number(new URLSearchParams(location.search).get("tab"));
  const tabId = forced || (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id;
  const slugs = tabId ? await Core.send("detect", { tabId }).catch(() => []) : [];
  if (slugs.length) showSlugs(slugs);
  else {
    $("clip").replaceChildren(message("No clip on this page", "Open a Twitch clip and it shows up here on its own, or paste a link below."));
    drawList();
  }
})();
