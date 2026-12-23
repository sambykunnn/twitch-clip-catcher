// Title, quality picker and download control for one clip.
// Used by both the popup and the in-page button.

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "text") el.textContent = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...children.filter((c) => c != null && c !== false));
  return el;
}

const ICONS = {
  download: "M4 3.5h12L10 12zM3.5 15h13v2h-13z",
  pause: "M5 4h3.5v12H5zM11.5 4H15v12h-3.5z",
  play: "M6 3.5v13L16.5 10z",
  close: "M5.4 4 10 8.6 14.6 4 16 5.4 11.4 10l4.6 4.6-1.4 1.4-4.6-4.6L5.4 16 4 14.6 8.6 10 4 5.4z",
  folder: "M2.5 4.5h5.6l1.8 2h7.6v9.5h-15z",
  retry: "M10 4a6 6 0 1 0 5.7 7.9l-1.9-.6A4 4 0 1 1 12.6 7L10.5 9H17V2.6l-2.9 2.9A6 6 0 0 0 10 4z",
  check: "m8 15.4-5-5 1.5-1.5L8 12.4l7.5-7.5L17 6.4z",
  settings: "M3 5h7.2a2.5 2.5 0 0 1 4.6 0H17v2h-2.2a2.5 2.5 0 0 1-4.6 0H3zM3 13h2.2a2.5 2.5 0 0 1 4.6 0H17v2H9.8a2.5 2.5 0 0 1-4.6 0H3z",
};
function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "icon");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

const iconButton = (name, label, onclick) =>
  h("button", { type: "button", class: "icon-btn", title: label, "aria-label": label, onclick }, icon(name));

/** A progress bar that can be updated in place. */
function progressBar(label) {
  const fill = h("div", { class: "bar-fill" });
  const el = h("div", { class: "bar", role: "progressbar", "aria-label": label, "aria-valuemin": 0, "aria-valuemax": 100 }, fill);
  return {
    el,
    set(job) {
      const r = Core.ratio(job);
      el.classList.toggle("unknown", r == null);
      el.classList.toggle("paused", job.state === "paused");
      fill.style.transform = `scaleX(${r ?? 1})`;
      if (r == null) el.removeAttribute("aria-valuenow");
      else el.setAttribute("aria-valuenow", Math.floor(r * 100));
    },
  };
}
const percent = (job) => {
  const r = Core.ratio(job);
  return r == null ? "" : Math.floor(r * 100) + "%";
};

function createCard({ clip, prefs, onchange }) {
  let jobs = [];
  let sizes = {};
  let actionError = "";
  let orientation = "landscape";
  if (!clip.qualities.some((q) => q.orientation === "landscape")) orientation = "portrait";
  let selected = preferred();

  function act(id, action) {
    return Core.send("job", { id, action }).catch((e) => { actionError = e.message; render(); });
  }
  function options() { return clip.qualities.filter((q) => q.orientation === orientation); }

  /** The remembered quality, or the closest one below it. */
  function preferred() {
    const list = options();
    if (prefs.quality === "best") return list[0];
    return list.find((q) => q.height <= prefs.quality) || list[list.length - 1];
  }

  const meta = [clip.channel, clip.game, clip.views ? clip.views.toLocaleString() + (clip.views === 1 ? " view" : " views") : ""];
  const grid = h("div", { class: "qualities", role: "radiogroup", "aria-label": "Quality" });
  const action = h("div", { class: "action" });
  const error = h("p", { class: "error", role: "alert" });

  const shapes = new Set(clip.qualities.map((q) => q.orientation));
  const shapePicker = shapes.size > 1 && h("div", { class: "shapes", role: "group", "aria-label": "Video shape" },
    ...["landscape", "portrait"].map((o) => h("button", {
      type: "button", "data-shape": o, text: o === "landscape" ? "Landscape" : "Portrait",
      onclick: () => { orientation = o; selected = preferred(); actionError = ""; drawQualities(); render(); },
    })));

  const el = h("section", { class: "card" },
    h("h2", { class: "clip-title", text: clip.title, title: clip.title }),
    h("p", { class: "clip-meta", text: meta.filter(Boolean).join(" · ") }),
    shapePicker, grid, action, error);

  const group = "quality-" + Math.random().toString(36).slice(2);
  function drawQualities() {
    shapePicker && shapePicker.querySelectorAll("button").forEach((b) =>
      b.setAttribute("aria-pressed", String(b.dataset.shape === orientation)));
    grid.replaceChildren(...options().map((q) => h("label", { class: "quality" },
      h("input", {
        type: "radio", name: group, value: q.key, checked: q === selected,
        onchange: () => {
          selected = q;
          actionError = "";
          prefs.quality = q === options()[0] ? "best" : q.height;
          Core.setPrefs({ quality: prefs.quality });
          render();
        },
      }),
      h("span", { class: "q-label", text: q.label }),
      h("span", { class: "q-size", "data-key": q.key, text: sizes[q.key] ? Core.bytes(sizes[q.key]) : "" }))));
  }

  async function download() {
    actionError = "";
    button.disabled = true;
    try { await Core.send("download", { slug: clip.slug, key: selected.key }); }
    catch (e) { actionError = e.message; }
    button.disabled = false;
    render();
  }
  const buttonText = h("span");
  const button = h("button", { type: "button", class: "primary", onclick: download }, icon("download"), buttonText);

  // The active view is built once per state and then only its text changes, so
  // Pause and Cancel stay clickable while progress updates arrive.
  let view = null;
  function buildView(job, kind) {
    if (kind === "active") {
      const bar = progressBar("Download progress");
      const pct = h("strong", { class: "pct" });
      const detail = h("span", { class: "detail" });
      const paused = job.state === "paused";
      const box = h("div", { class: "progress" },
        h("div", { class: "progress-row" }, pct, detail,
          job.state !== "starting" && iconButton(paused ? "play" : "pause", paused ? "Resume" : "Pause", () => act(job.id, paused ? "resume" : "pause")),
          job.state !== "starting" && iconButton("close", "Cancel download", () => act(job.id, "cancel"))),
        bar.el);
      return { nodes: [box], update(j) { bar.set(j); pct.textContent = percent(j); detail.textContent = Core.progressText(j); } };
    }
    if (kind === "complete") {
      const done = h("div", { class: "done" },
        h("span", { class: "done-text" }, icon("check"), h("span", { text: `${job.label} saved` })),
        h("button", { type: "button", class: "secondary", text: "Show in folder", onclick: () => act(job.id, "show") }));
      return { nodes: [done], update() {} };
    }
    return { nodes: [button], update() { buttonText.textContent = `Download ${selected.label}`; } };
  }

  function render() {
    const job = jobs.find((j) => j.slug === clip.slug && j.key === selected.key);
    const kind = !job || job.state === "error" ? "idle" : Core.isActive(job) ? "active" : "complete";
    const id = [kind, job?.id, kind === "active" && job.state].join();
    if (view?.id !== id) {
      view = { id, ...buildView(job, kind) };
      action.replaceChildren(...view.nodes);
    }
    view.update(job);
    error.textContent = actionError || (job?.state === "error" ? job.error + " Try again." : "");
    onchange?.(job || null);
  }

  drawQualities();
  Core.send("sizes", { slug: clip.slug }).then((s) => {
    sizes = s || {};
    grid.querySelectorAll(".q-size").forEach((n) => { n.textContent = sizes[n.dataset.key] ? Core.bytes(sizes[n.dataset.key]) : ""; });
  }).catch(() => {});

  return { el, setJobs(next) { jobs = next; render(); } };
}
