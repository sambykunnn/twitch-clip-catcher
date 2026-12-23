importScripts("lib/core.js");

// The public client ID the Twitch website itself uses.
const CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";
const FOLDER = "Twitch Clips";
const CACHE_MS = 10 * 60 * 1000;
const HISTORY_LIMIT = 30;

const CLIP_QUERY = `query($slug: ID!) {
  clip(slug: $slug) {
    slug title durationSeconds viewCount
    thumbnailURL(width: 480, height: 272)
    broadcaster { displayName }
    game { displayName }
    playbackAccessToken(params: { platform: "web", playerType: "site" }) { signature value }
    videoQualities { frameRate quality sourceURL }
    assets { type aspectRatio videoQualities { frameRate quality sourceURL } }
  }
}`;

/* ---------- Clip lookup ---------- */

const clipCache = new Map(); // slug -> { at, promise }

function getClip(slug, fresh = false) {
  const hit = clipCache.get(slug);
  if (hit && !fresh && Date.now() - hit.at < CACHE_MS) return hit.promise;
  const promise = fetchClip(slug);
  clipCache.set(slug, { at: Date.now(), promise });
  promise.catch(() => clipCache.delete(slug));
  return promise;
}

async function fetchClip(slug) {
  let body;
  try {
    const res = await fetch("https://gql.twitch.tv/gql", {
      method: "POST",
      credentials: "omit",
      headers: { "Client-ID": CLIENT_ID, "Content-Type": "application/json" },
      body: JSON.stringify({ query: CLIP_QUERY, variables: { slug } }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(String(res.status));
    body = await res.json();
  } catch {
    throw new Error("Couldn't reach Twitch. Check your connection and try again.");
  }
  const clip = body.data?.clip;
  if (!clip) {
    throw new Error(body.errors?.length
      ? "Twitch couldn't return this clip. Try again in a moment."
      : "This clip doesn't exist or was deleted.");
  }

  const token = clip.playbackAccessToken;
  let forbidden = !token;
  try { forbidden ||= JSON.parse(token.value).authorization?.forbidden === true; } catch {}
  if (forbidden) throw new Error("Twitch doesn't allow playback of this clip, so it can't be downloaded.");

  const auth = new URLSearchParams({ sig: token.signature, token: token.value });
  const variants = (list, orientation) => {
    const seen = new Set();
    return (list || [])
      .map((q) => {
        const height = parseInt(q.quality, 10) || 0;
        const fps = Math.round(q.frameRate || 0);
        return {
          key: orientation[0] + height,
          orientation, height, fps,
          label: height ? `${height}p${fps > 30 ? fps : ""}` : "Original",
          url: q.sourceURL + (q.sourceURL.includes("?") ? "&" : "?") + auth,
        };
      })
      .sort((a, b) => b.height - a.height)
      .filter((v) => !seen.has(v.key) && seen.add(v.key));
  };
  const portrait = (clip.assets || []).find((a) => a.aspectRatio && a.aspectRatio < 1);
  const landscape = (clip.assets || []).find((a) => a.aspectRatio >= 1);
  const qualities = [
    ...variants(clip.videoQualities?.length ? clip.videoQualities : landscape?.videoQualities, "landscape"),
    ...variants(portrait?.videoQualities, "portrait"),
  ];
  if (!qualities.length) throw new Error("Twitch is still processing this clip. Try again in a minute.");

  return {
    slug: clip.slug || slug,
    title: clip.title || "Untitled clip",
    channel: clip.broadcaster?.displayName || "Unknown channel",
    game: clip.game?.displayName || "",
    views: clip.viewCount || 0,
    duration: clip.durationSeconds || 0,
    thumb: clip.thumbnailURL || "",
    qualities,
  };
}

/** Exact file sizes, keyed by quality key. Missing entries just mean "unknown". */
async function getSizes(slug) {
  const clip = await getClip(slug);
  const sizes = {};
  await Promise.all(clip.qualities.map(async (q) => {
    try {
      q.size ??= Number((await fetch(q.url, { method: "HEAD" })).headers.get("content-length")) || undefined;
      if (q.size) sizes[q.key] = q.size;
    } catch {}
  }));
  return sizes;
}

/* ---------- Download jobs ----------
   Chrome's download manager does the transfer, so it keeps going when the popup
   or the Twitch tab closes. This worker mirrors progress into storage, which the
   popup and the in-page button watch. */

let jobs = [];
const samples = new Map(); // job id -> { at, received }
const ready = chrome.storage.local.get("jobs").then((s) => { jobs = s.jobs || []; });
let timer = null;
let syncing = null;

function save() {
  const active = jobs.filter(Core.isActive);
  const done = jobs.filter((j) => !Core.isActive(j)).slice(0, HISTORY_LIMIT);
  jobs = jobs.filter((j) => active.includes(j) || done.includes(j));
  if (active.length && !timer) timer = setInterval(poll, 400);
  if (!active.length && timer) { clearInterval(timer); timer = null; }
  updateBadge();
  return chrome.storage.local.set({ jobs });
}

const ERRORS = [
  [/NO_SPACE/, "Your disk is full."],
  [/ACCESS_DENIED|FILE_/, "Chrome couldn't write the file. Check your downloads folder."],
  [/NETWORK/, "The connection dropped."],
  [/FORBIDDEN|UNAUTHORIZED/, "The download link expired."],
  [/SERVER/, "Twitch's server refused the file."],
];

function poll() {
  chrome.runtime.getPlatformInfo(); // any API call keeps the worker awake, e.g. while Save As is open
  sync();
}

function sync() {
  syncing ??= doSync().finally(() => { syncing = null; });
  return syncing;
}

async function doSync() {
  await ready;
  let changed = false;
  for (const job of jobs.filter((j) => Core.isActive(j) && j.downloadId != null)) {
    const [item] = await chrome.downloads.search({ id: job.downloadId });
    const before = JSON.stringify(job);
    if (!item) {
      Object.assign(job, { state: "error", error: "The download was removed from Chrome." });
    } else {
      job.received = item.bytesReceived;
      if (item.totalBytes > 0) job.total = item.totalBytes;
      if (item.state === "complete") {
        Object.assign(job, { state: "complete", received: item.fileSize, total: item.fileSize, speed: 0 });
      } else if (item.state === "interrupted") {
        if (item.error === "USER_CANCELED") {
          jobs = jobs.filter((j) => j !== job);
          changed = true;
          continue;
        }
        const hit = ERRORS.find(([re]) => re.test(item.error || ""));
        Object.assign(job, { state: "error", speed: 0, error: hit ? hit[1] : "The download was interrupted." });
      } else {
        job.state = item.paused ? "paused" : "downloading";
        const now = Date.now();
        const last = samples.get(job.id);
        if (item.paused) {
          job.speed = 0;
          samples.delete(job.id);
        } else if (!last) {
          samples.set(job.id, { at: now, received: job.received });
        } else if (now - last.at >= 350) {
          const rate = (job.received - last.received) / ((now - last.at) / 1000);
          job.speed = Math.round(job.speed ? job.speed * 0.7 + rate * 0.3 : rate);
          samples.set(job.id, { at: now, received: job.received });
        }
      }
    }
    if (!Core.isActive(job)) samples.delete(job.id);
    if (JSON.stringify(job) !== before) changed = true;
  }
  if (changed) await save();
}

/** "Channel - Clip title.mp4". Chrome adds (1), (2)… if the name is taken. */
function fileName(clip) {
  const clean = (s) => s.normalize("NFC")
    .replace(/[\p{C}\u2028\u2029]/gu, "")
    .replace(/[\\/:*?"<>|%~]/g, " ")
    .replace(/\s+/g, " ").trim();
  const title = [...clean(clip.title)].slice(0, 90).join("").trim() || clip.slug;
  return `${clean(clip.channel).replace(/^\.+/, "") || "Twitch"} - ${title}.mp4`;
}

// When another extension (a download manager, for example) listens for file names,
// Chrome ignores the name given to downloads.download() and saves "index.mp4".
// Two things together keep the right name:
//  1. We answer that event too. This wins if we were installed after the other one.
//  2. Otherwise Chrome uses the server's name, so we ask the video server to send ours.
// The listener is attached only while one of our downloads is starting.
const pendingNames = new Map(); // url -> filename

function nameDownload(item, suggest) {
  const filename = item.byExtensionId === chrome.runtime.id && pendingNames.get(item.url);
  if (filename) suggest({ filename, conflictAction: "uniquify" });
}

/** Adds the server-side file name, or returns the plain link if the server rejects it. */
async function withServerName(url, filename) {
  const name = encodeURIComponent(filename.split("/").pop())
    .replace(/['()*!]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  const named = new URL(`${url}&response-content-disposition=${encodeURIComponent(`attachment; filename*=UTF-8''${name}`)}`).href; // same form Chrome reports back
  try {
    const res = await fetch(named, { method: "HEAD", signal: AbortSignal.timeout(5000) });
    return res.ok ? named : url;
  } catch { return url; }
}

async function downloadAs(options) {
  options = { ...options, url: await withServerName(options.url, options.filename) };
  const event = chrome.downloads.onDeterminingFilename;
  pendingNames.set(options.url, options.filename);
  if (!event.hasListener(nameDownload)) event.addListener(nameDownload);
  try {
    const id = await chrome.downloads.download(options);
    // The promise can resolve before the name is settled, so wait for it.
    for (let i = 0; i < 150; i++) {
      const [item] = await chrome.downloads.search({ id });
      if (!item || item.filename || item.state !== "in_progress") break;
      await new Promise((r) => setTimeout(r, 200));
    }
    return id;
  } finally {
    pendingNames.delete(options.url);
    if (!pendingNames.size) event.removeListener(nameDownload);
  }
}

async function startDownload(slug, key, fresh = false) {
  await ready;
  const running = jobs.find((j) => j.slug === slug && j.key === key && Core.isActive(j));
  if (running) return running.id;

  // Registered before any await, so a double click can't start two downloads.
  const job = {
    id: crypto.randomUUID(), slug, key, state: "starting", downloadId: null,
    title: "", channel: "", thumb: "", label: "", received: 0, total: 0, speed: 0, error: "",
  };
  jobs = [job, ...jobs.filter((j) => !(j.slug === slug && j.key === key))];

  try {
    const clip = await getClip(slug, fresh);
    const q = clip.qualities.find((v) => v.key === key);
    if (!q) throw new Error("That quality is no longer available for this clip.");
    Object.assign(job, {
      title: clip.title, channel: clip.channel, thumb: clip.thumb, total: q.size || 0,
      label: q.orientation === "portrait" ? `${q.label} portrait` : q.label,
    });
    await save();
    const { saveAs } = await Core.getPrefs();
    const options = { url: q.url, saveAs, conflictAction: "uniquify" };
    try {
      job.downloadId = await downloadAs({ ...options, filename: `${FOLDER}/${fileName(clip)}` });
    } catch (e) {
      if (!/filename/i.test(e.message)) throw e;
      job.downloadId = await downloadAs({ ...options, filename: `${FOLDER}/${clip.slug}.mp4` });
    }
    job.state = "downloading";
  } catch (e) {
    if (/cancel/i.test(e.message)) jobs = jobs.filter((j) => j !== job); // closed the Save As dialog
    else Object.assign(job, { state: "error", error: e.message, title: job.title || slug });
  }
  await save();
  if (Core.isActive(job)) sync();
  return job.id;
}

async function jobAction(id, action) {
  await ready;
  const job = jobs.find((j) => j.id === id);
  if (!job) return;
  if (action === "retry") return startDownload(job.slug, job.key, true);
  if (action === "show") {
    const [item] = await chrome.downloads.search({ id: job.downloadId });
    if (!item || !item.exists) throw new Error("The file was moved or deleted.");
    return chrome.downloads.show(job.downloadId);
  }
  if (action === "remove") {
    if (Core.isActive(job)) return;
    jobs = jobs.filter((j) => j !== job);
    return save();
  }
  if (job.downloadId == null) return;
  if (action === "pause" || action === "resume" || action === "cancel") {
    try { await chrome.downloads[action](job.downloadId); } catch {} // it may have just finished
    await sync();
  }
}

async function clearFinished() {
  await ready;
  jobs = jobs.filter(Core.isActive);
  return save();
}

/* ---------- Detection and badge ---------- */

// Clips embedded on other sites are reported by the content script inside the
// Twitch player frame. Clips open in a tab are read straight from its URL.
const embedKey = (tabId) => "embeds:" + tabId;

async function embedsFor(tabId) {
  const k = embedKey(tabId);
  return (await chrome.storage.session.get(k))[k] || [];
}

let embedQueue = Promise.resolve(); // several frames can report at once
function addEmbed(tabId, slug) {
  embedQueue = embedQueue.then(async () => {
    const list = await embedsFor(tabId);
    if (!list.includes(slug)) await chrome.storage.session.set({ [embedKey(tabId)]: [...list, slug] });
    await badgeTab(tabId);
  }).catch(() => {});
  return embedQueue;
}

async function slugsForTab(tab) {
  const own = tab.url && Core.slugFromUrl(tab.url);
  const embeds = await embedsFor(tab.id);
  return [...new Set([own, ...embeds].filter(Boolean))];
}

let showingProgress = false;

async function badgeTab(tabId) {
  try {
    const slugs = await slugsForTab(await chrome.tabs.get(tabId));
    const text = !showingProgress && slugs.length ? String(slugs.length) : null;
    await chrome.action.setBadgeText({ tabId, text });
    await chrome.action.setTitle({ tabId, title: slugs.length ? "Clip found. Click to download" : "Clip Catcher" });
  } catch {} // tab closed
}

async function badgeAllTabs() {
  const tabs = await chrome.tabs.query({});
  await Promise.all(tabs.map((t) => badgeTab(t.id)));
}

function updateBadge() {
  const active = jobs.filter(Core.isActive);
  const total = active.reduce((n, j) => n + j.total, 0);
  const received = active.reduce((n, j) => n + j.received, 0);
  const text = active.length ? (total ? Math.min(99, Math.floor((received / total) * 100)) + "%" : "…") : "";
  chrome.action.setBadgeText({ text });
  if (showingProgress !== !!active.length) {
    showingProgress = !!active.length;
    badgeAllTabs();
  }
}

chrome.action.setBadgeBackgroundColor({ color: "#772ce8" });
chrome.action.setBadgeTextColor({ color: "#ffffff" });

chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if (info.status === "loading" && !info.url?.includes("#")) await chrome.storage.session.remove(embedKey(tabId));
  // Single-page sites also report "loading", so let surviving player frames report again.
  if (info.status === "complete") chrome.tabs.sendMessage(tabId, { type: "report" }).catch(() => {});
  if (info.status || info.url) badgeTab(tabId);
  const slug = info.url && Core.slugFromUrl(info.url);
  if (slug) getClip(slug).catch(() => {}); // warm the cache so the popup opens instantly
});
chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove(embedKey(tabId)));
chrome.downloads.onChanged.addListener(sync);
chrome.runtime.onInstalled.addListener(badgeAllTabs);
chrome.runtime.onStartup.addListener(sync);
ready.then(() => { if (jobs.some(Core.isActive)) recover(); });

/** After a restart, pick running downloads back up and fail any that never began. */
function recover() {
  for (const j of jobs) {
    if (j.state === "starting" && j.downloadId == null) {
      Object.assign(j, { state: "error", error: "The download didn't start." });
    }
  }
  save();
  sync();
}

/* ---------- Messages ---------- */

const handlers = {
  clip: (m) => getClip(m.slug),
  sizes: (m) => getSizes(m.slug),
  download: (m) => startDownload(m.slug, m.key),
  job: (m) => jobAction(m.id, m.action),
  clear: () => clearFinished(),
  embed: (m, sender) => sender.tab && addEmbed(sender.tab.id, m.slug),
  detect: async (m) => slugsForTab(await chrome.tabs.get(m.tabId)),
};

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const handler = handlers[msg?.type];
  if (!handler) return false;
  Promise.resolve()
    .then(() => handler(msg, sender))
    .then((value) => reply({ value: value ?? null }), (e) => reply({ error: e.message }));
  return true;
});
