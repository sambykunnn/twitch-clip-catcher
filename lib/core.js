// Shared by the background worker, the popup and the in-page button.
const Core = (() => {
  const SLUG = /^[A-Za-z0-9_-]{5,200}$/;
  const RESERVED = new Set(["embed", "create", "clips", "settings"]);

  /** Returns the clip slug for any Twitch clip URL, or null. */
  function slugFromUrl(input) {
    let url;
    try { url = new URL(input); } catch { return null; }
    const host = url.hostname.toLowerCase();
    if (host !== "twitch.tv" && !host.endsWith(".twitch.tv")) return null;
    const parts = url.pathname.split("/").filter(Boolean);
    let slug = null;
    if (host === "clips.twitch.tv") {
      slug = parts[0] === "embed" ? url.searchParams.get("clip") : parts[0];
    } else {
      const i = parts.indexOf("clip"); // /clip/SLUG or /channel/clip/SLUG
      if (i === 0 || i === 1) slug = parts[i + 1];
    }
    return slug && SLUG.test(slug) && !RESERVED.has(slug.toLowerCase()) ? slug : null;
  }

  /** Accepts what people paste: full link, link without https://, or a bare slug. */
  function slugFromText(text) {
    const t = text.trim();
    if (!t) return null;
    if (/twitch\.tv/i.test(t)) return slugFromUrl(/^https?:\/\//i.test(t) ? t : "https://" + t);
    return SLUG.test(t) && t.length >= 12 ? t : null;
  }

  const DEFAULT_PREFS = { quality: "best", button: true, saveAs: false };
  async function getPrefs() {
    const { prefs } = await chrome.storage.local.get("prefs");
    return { ...DEFAULT_PREFS, ...prefs };
  }
  async function setPrefs(patch) {
    await chrome.storage.local.set({ prefs: { ...(await getPrefs()), ...patch } });
  }

  const isActive = (job) => ["starting", "downloading", "paused"].includes(job.state);

  /** 0..1, or null while the size is unknown. */
  const ratio = (job) => (job.total > 0 ? Math.min(1, job.received / job.total) : null);

  function bytes(n) {
    if (!(n > 0)) return "0 MB";
    const mb = n / 1048576;
    if (mb >= 1024) return (mb / 1024).toFixed(2) + " GB";
    if (mb < 0.1) return Math.max(1, Math.round(n / 1024)) + " KB";
    return mb.toFixed(1) + " MB";
  }
  function clock(sec) {
    const s = Math.max(0, Math.round(sec));
    return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  }
  function progressText(job, compact = false) {
    if (job.state === "starting") return "Starting…";
    const size = job.total ? `${(job.received / 1048576).toFixed(1)} / ${bytes(job.total)}` : bytes(job.received);
    if (job.state === "paused") return `Paused · ${size}`;
    const out = compact && job.speed > 0 ? [] : [size];
    if (job.speed > 0) {
      out.push(bytes(job.speed) + "/s");
      if (job.total) out.push(clock((job.total - job.received) / job.speed) + " left");
    }
    return out.join(" · ");
  }

  /** Message the background worker; throws with a readable message on failure. */
  async function send(type, data = {}) {
    const res = await chrome.runtime.sendMessage({ type, ...data });
    if (!res) throw new Error("The extension didn't respond. Try again.");
    if (res.error) throw new Error(res.error);
    return res.value;
  }

  return { slugFromUrl, slugFromText, getPrefs, setPrefs, isActive, ratio, bytes, clock, progressText, send };
})();
