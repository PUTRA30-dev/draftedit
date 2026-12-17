import { renderCompositeFrame } from "./compositor.js";

const state = {
  templates: [],
  template: null,
  layerMediaCache: new Map(),
  baseVideoEl: null,
  audioEl: null,
  audioCtx: null,
  audioDest: null,
  audioGain: null,
  audioMediaNode: null,
  customAudioBuffer: null,
  customAudioSource: null,

  isPlaying: false,
  currentTime: 0,
  lastTs: 0,
  rafId: null,

  resolution: 1080,
  fps: 60,
  hdSharpen: true,
  hdrBoost: true,

  activeSlotId: null,
  cropLayerId: null
};

function mediaUrl(u) {
  if (!u) return "";
  if (u.startsWith("/storage/") || u.startsWith("blob:") || u.startsWith("data:")) return u;
  if (/^https:\/\//i.test(u)) return `/api/proxy?url=${encodeURIComponent(u)}`;
  return u;
}

function fmt(sec) {
  const s = Math.max(0, sec || 0);
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function toast(msg, type = "lime") {
  const wrap = document.getElementById("toastWrap");
  const el = document.createElement("div");
  const cls = type === "error"
    ? "border-rose-500/60 text-rose-200"
    : "border-[#c6ff33]/50 text-[#c6ff33]";
  el.className = `pointer-events-auto px-4 py-2.5 rounded-xl bg-[#0d1018]/95 border ${cls} text-xs font-bold shadow-2xl`;
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 3600);
}

// ==================== VIEWS & ROUTING ====================
function showView(name) {
  document.getElementById("viewHome").classList.toggle("hidden", name !== "home");
  document.getElementById("viewEditor").classList.toggle("hidden", name !== "editor");
  if (name === "home") {
    stopPlayback();
    if (window.location.pathname !== "/") history.pushState({}, "", "/");
  }
}

async function fetchLibrary() {
  try {
    const res = await fetch("/api/templates");
    const json = await res.json();
    state.templates = json.templates || [];
    renderLibrary();
  } catch {
    toast("Gagal memuat daftar template dari server.", "error");
  }
}

function renderLibrary() {
  const grid = document.getElementById("templateGrid");
  document.getElementById("tplCountBadge").textContent = String(state.templates.length);
  if (!state.templates.length) {
    grid.innerHTML = `
      <div class="col-span-full py-12 px-4 text-center glass-panel rounded-3xl border border-dashed border-white/15 space-y-2">
        <p class="text-sm font-bold text-white">Belum ada template di server</p>
        <p class="text-xs text-slate-400">Tempel link TikTok VT / CapCut / Alight Motion di atas atau klik <b>Upload Preset</b> (.amproj / .xml / .zip).</p>
      </div>`;
    return;
  }

  grid.innerHTML = state.templates.map(t => {
    const slots = (t.layers || []).filter(l => l.type === "photo_slot").length;
    const badge = t.engine === "alight_motion" ? "AM" : t.engine === "capcut" ? "CAPCUT" : "VT HD";
    const coverSrc = t.cover ? mediaUrl(t.cover) : "";
    return `
      <article data-open-id="${t.id}" class="group cursor-pointer rounded-2xl overflow-hidden glass-panel border border-white/10 hover:border-[#c6ff33]/60 transition flex flex-col">
        <div class="relative aspect-[9/14] bg-[#0a0d16] overflow-hidden flex items-center justify-center">
          ${coverSrc
            ? `<img src="${coverSrc}" alt="${t.title}" class="w-full h-full object-cover group-hover:scale-105 transition duration-500" />`
            : `<i data-lucide="layers" class="w-8 h-8 text-[#c6ff33]"></i>`
          }
          <div class="absolute inset-0 bg-gradient-to-t from-[#07080d] via-transparent to-black/30"></div>
          <span class="absolute top-2 left-2 px-2 py-0.5 rounded-md bg-[#7c5cff] text-[9px] font-extrabold text-white">${badge}</span>
          <button data-del-id="${t.id}" type="button" class="absolute top-2 right-2 p-1.5 rounded-lg bg-black/70 hover:bg-rose-500 text-slate-300 hover:text-white">
            <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
          </button>
          <div class="absolute bottom-2 left-2 right-2">
            <h3 class="font-display font-bold text-xs text-white truncate">${t.title}</h3>
            <p class="text-[10px] text-slate-300 truncate">${slots} Foto · ${Math.round(t.duration)}s</p>
          </div>
        </div>
      </article>`;
  }).join("");
  lucide.createIcons();
}

// ==================== LINK QUEUE ====================
async function submitLinkToQueue(url) {
  const btn = document.getElementById("linkSubmitBtn");
  const box = document.getElementById("queueStatusBox");
  const stageEl = document.getElementById("queueStageText");
  const pctEl = document.getElementById("queuePercentText");
  const barEl = document.getElementById("queueProgressBar");

  btn.disabled = true;
  box.classList.remove("hidden");
  stageEl.textContent = "Mengirim link ke antrean server...";
  pctEl.textContent = "5%";
  barEl.style.width = "5%";

  try {
    const startRes = await fetch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url })
    });
    const startJson = await startRes.json();
    if (!startJson.ok) throw new Error(startJson.error || "Gagal membuat antrean.");

    const jobId = startJson.job.id;
    while (true) {
      await new Promise(r => setTimeout(r, 700));
      const pollRes = await fetch(`/api/jobs/${jobId}`);
      const pollJson = await pollRes.json();
      if (!pollJson.ok) throw new Error(pollJson.error || "Antrean gagal.");

      const job = pollJson.job;
      stageEl.textContent = job.stage || "Memproses...";
      pctEl.textContent = `${job.progress || 0}%`;
      barEl.style.width = `${job.progress || 0}%`;

      if (job.status === "done" && pollJson.template) {
        box.classList.add("hidden");
        await fetchLibrary();
        await openTemplateEditor(pollJson.template, job.warning);
        toast("Template berhasil dibongkar & siap diedit!");
        return;
      }
      if (job.status === "error") {
        throw new Error(job.error || "Gagal mengekstrak template.");
      }
    }
  } catch (err) {
    box.classList.add("hidden");
    toast(err.message || "Gagal memproses link.", "error");
  } finally {
    btn.disabled = false;
  }
}

// ==================== OPEN TEMPLATE & PRELOAD ASSETS ====================
async function openTemplateById(id) {
  try {
    const res = await fetch(`/api/templates/${id}`);
    const json = await res.json();
    if (!json.ok || !json.template) throw new Error("Template tidak ditemukan.");
    await openTemplateEditor(json.template, null);
  } catch (err) {
    toast(err.message, "error");
    showView("home");
  }
}

async function openTemplateEditor(tpl, warning = null) {
  stopPlayback();
  state.template = JSON.parse(JSON.stringify(tpl));
  state.currentTime = 0;
  state.customAudioBuffer = null;
  state.layerMediaCache.clear();

  if (state.baseVideoEl) { state.baseVideoEl.pause(); state.baseVideoEl = null; }
  if (state.audioEl) { state.audioEl.pause(); state.audioEl = null; }
  if (state.audioMediaNode) { try { state.audioMediaNode.disconnect(); } catch {} state.audioMediaNode = null; }

  history.pushState({}, "", `/t/${tpl.id}`);
  showView("editor");

  const slots = (tpl.layers || []).filter(l => l.type === "photo_slot").length;
  const overlays = (tpl.layers || []).filter(l => l.type === "overlay_image" || l.type === "overlay_video").length;
  document.getElementById("editorTitle").textContent = tpl.title;
  document.getElementById("editorMeta").textContent =
    `${tpl.engine.toUpperCase()} · ${slots} Slot Foto · ${overlays} Layer Overlay · ${tpl.duration}s`;

  const ccBtn = document.getElementById("openCapcutBtn");
  if (tpl.capcutOpenUrl) {
    ccBtn.href = tpl.capcutOpenUrl;
    ccBtn.classList.remove("hidden");
  } else {
    ccBtn.classList.add("hidden");
  }

  const warnEl = document.getElementById("editorWarningBanner");
  if (warning) {
    warnEl.textContent = warning;
    warnEl.classList.remove("hidden");
  } else {
    warnEl.classList.add("hidden");
  }

  document.getElementById("timelineScrubber").max = tpl.duration;
  document.getElementById("timelineScrubber").value = 0;
  document.getElementById("timeReadout").textContent = `00:00 / ${fmt(tpl.duration)}`;
  document.getElementById("audioNameReadout").textContent = tpl.audioName || "Audio Template";

  // Preload base video if present
  if (tpl.videoUrl) {
    const v = document.createElement("video");
    v.crossOrigin = "anonymous";
    v.playsInline = true;
    v.loop = true;
    v.src = mediaUrl(tpl.videoUrl);
    v.load();
    state.baseVideoEl = v;
  }

  // Preload standalone audio if no base video
  if (tpl.audioUrl && !tpl.videoUrl) {
    const a = document.createElement("audio");
    a.crossOrigin = "anonymous";
    a.loop = true;
    a.src = mediaUrl(tpl.audioUrl);
    state.audioEl = a;
  }

  await preloadAllLayerAssets();
  renderPhotoTab();
  renderTextTab();
  renderLayerTab();
  drawCurrentFrame();
}

function loadImage(src) {
  return new Promise(resolve => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

async function preloadAllLayerAssets() {
  const layers = state.template?.layers || [];
  await Promise.all(layers.map(async layer => {
    const src = layer.userPhoto || layer.assetUrl;
    if (!src) return;
    if (layer.type === "overlay_video") {
      const v = document.createElement("video");
      v.crossOrigin = "anonymous";
      v.muted = true;
      v.playsInline = true;
      v.loop = true;
      v.src = mediaUrl(src);
      v.load();
      state.layerMediaCache.set(layer.id, v);
    } else if (layer.type === "photo_slot" || layer.type === "overlay_image") {
      const img = await loadImage(mediaUrl(src));
      if (img) state.layerMediaCache.set(layer.id, img);
    }
  }));
}

// ==================== TABS RENDERING ====================
function renderPhotoTab() {
  const wrap = document.getElementById("tab-foto");
  const slots = (state.template?.layers || []).filter(l => l.type === "photo_slot");
  if (!slots.length) {
    wrap.innerHTML = `<p class="text-xs text-slate-400 text-center py-6">Tidak ada slot foto pada template ini.</p>`;
    return;
  }
  wrap.innerHTML = slots.map(s => {
    const thumb = s.userPhoto || (s.assetUrl ? mediaUrl(s.assetUrl) : "");
    return `
      <div class="p-3 rounded-2xl bg-white/[0.03] border ${s.userPhoto ? "border-[#c6ff33]/50" : "border-white/10"} flex items-center gap-3">
        <div class="w-12 h-16 rounded-xl bg-black/60 border border-white/10 overflow-hidden shrink-0 flex items-center justify-center">
          ${thumb ? `<img src="${thumb}" class="w-full h-full object-cover" />` : `<i data-lucide="image" class="w-4 h-4 text-slate-500"></i>`}
        </div>
        <div class="flex-1 min-w-0">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-bold text-white truncate">${s.label}</span>
            <button data-jump-sec="${s.start}" type="button" class="text-[10px] font-mono text-[#22d3ee] hover:underline shrink-0">${s.start}s–${s.end}s</button>
          </div>
          <p class="text-[10px] ${s.userPhoto ? "text-[#c6ff33]" : "text-slate-400"} mt-0.5">${s.userPhoto ? "Foto kamu terpasang" : "Belum diganti"}</p>
          <div class="flex items-center gap-2 mt-2">
            <button data-replace-id="${s.id}" type="button" class="px-3 py-1 rounded-lg bg-[#c6ff33] text-[#07080d] text-[11px] font-extrabold">Ganti Foto</button>
            <button data-crop-id="${s.id}" type="button" class="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-white text-[11px] font-semibold">Crop</button>
          </div>
        </div>
      </div>`;
  }).join("");
  lucide.createIcons();
}

function renderTextTab() {
  const wrap = document.getElementById("textLayerList");
  const texts = (state.template?.layers || []).filter(l => l.type === "text");
  if (!texts.length) {
    wrap.innerHTML = `<p class="text-xs text-slate-400 text-center py-4">Belum ada layer teks. Klik tombol di atas untuk menambah.</p>`;
    return;
  }
  wrap.innerHTML = texts.map(t => `
    <div class="p-3 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2">
      <div class="flex items-center justify-between text-[11px]">
        <span class="font-bold text-[#c6ff33]">${t.label} (${t.start}s–${t.end}s)</span>
        <button data-del-layer="${t.id}" type="button" class="text-slate-400 hover:text-rose-400">Hapus</button>
      </div>
      <input data-edit-text="${t.id}" type="text" value="${(t.text || "").replace(/"/g, "&quot;")}"
        class="w-full px-3 py-1.5 rounded-xl bg-[#07080d] border border-white/15 text-xs text-white" />
    </div>`).join("");
}

function renderLayerTab() {
  const wrap = document.getElementById("tab-layer");
  const sorted = [...(state.template?.layers || [])].sort((a, b) => (b.zIndex ?? 0) - (a.zIndex ?? 0));
  wrap.innerHTML = sorted.map(l => `
    <div class="px-3 py-2.5 rounded-xl bg-white/[0.03] border border-white/10 flex items-center justify-between gap-2 text-xs">
      <div class="min-w-0">
        <span class="font-mono text-[10px] text-[#7c5cff] mr-1.5">Z${l.zIndex}</span>
        <span class="font-bold text-white truncate">${l.label}</span>
        <span class="text-[10px] text-slate-400 ml-1.5">${l.type} · ${l.start}s–${l.end}s</span>
      </div>
      <button data-toggle-vis="${l.id}" type="button" class="px-2 py-1 rounded-lg ${l.visible ? "bg-[#c6ff33]/15 text-[#c6ff33]" : "bg-white/5 text-slate-500"} text-[10px] font-bold">
        ${l.visible ? "Tampil" : "Sembunyi"}
      </button>
    </div>`).join("");
}

// ==================== PLAYBACK & AUDIO ====================
function ensureAudioCtx() {
  if (!state.audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    state.audioCtx = new AC();
    state.audioGain = state.audioCtx.createGain();
    state.audioDest = state.audioCtx.createMediaStreamDestination();
    state.audioGain.connect(state.audioCtx.destination);
    state.audioGain.connect(state.audioDest);
  }
  if (state.audioCtx.state === "suspended") state.audioCtx.resume();
}

function startAudio(offsetSec) {
  stopAudio();
  if (state.customAudioBuffer) {
    ensureAudioCtx();
    const src = state.audioCtx.createBufferSource();
    src.buffer = state.customAudioBuffer;
    src.loop = true;
    src.connect(state.audioGain);
    src.start(0, offsetSec % state.customAudioBuffer.duration);
    state.customAudioSource = src;
    return;
  }
  if (state.audioEl) {
    try {
      ensureAudioCtx();
      if (!state.audioMediaNode) {
        state.audioMediaNode = state.audioCtx.createMediaElementSource(state.audioEl);
        state.audioMediaNode.connect(state.audioGain);
      }
      state.audioEl.currentTime = offsetSec % (state.audioEl.duration || state.template.duration);
      state.audioEl.play().catch(() => {});
    } catch {
      state.audioEl.play().catch(() => {});
    }
  }
}

function stopAudio() {
  if (state.customAudioSource) {
    try { state.customAudioSource.stop(); } catch {}
    state.customAudioSource = null;
  }
  if (state.audioEl) state.audioEl.pause();
}

function drawCurrentFrame() {
  const canvas = document.getElementById("previewCanvas");
  const ctx = canvas.getContext("2d");
  renderCompositeFrame(ctx, canvas.width, canvas.height, state, state.currentTime);
}

function startPlayback() {
  if (!state.template) return;
  state.isPlaying = true;
  state.lastTs = performance.now();
  document.getElementById("centerPlayBtn").classList.add("hidden");
  document.getElementById("playPauseBtn").innerHTML = '<i data-lucide="pause" class="w-4 h-4 fill-current"></i>';
  lucide.createIcons();

  if (state.baseVideoEl) {
    state.baseVideoEl.muted = Boolean(state.customAudioBuffer);
    state.baseVideoEl.currentTime = state.currentTime % (state.baseVideoEl.duration || state.template.duration);
    state.baseVideoEl.play().catch(() => {});
  }
  if (state.customAudioBuffer || !state.baseVideoEl) startAudio(state.currentTime);

  const scrubber = document.getElementById("timelineScrubber");
  const readout = document.getElementById("timeReadout");

  function tick(now) {
    if (!state.isPlaying) return;
    if (state.baseVideoEl && state.baseVideoEl.readyState >= 2) {
      state.currentTime = state.baseVideoEl.currentTime;
    } else {
      const dt = Math.min(0.05, (now - state.lastTs) / 1000);
      state.currentTime += dt;
      if (state.currentTime >= state.template.duration) {
        state.currentTime = 0;
        startAudio(0);
      }
    }
    state.lastTs = now;
    drawCurrentFrame();
    scrubber.value = state.currentTime;
    readout.textContent = `${fmt(state.currentTime)} / ${fmt(state.template.duration)}`;
    state.rafId = requestAnimationFrame(tick);
  }
  state.rafId = requestAnimationFrame(tick);
}

function stopPlayback() {
  state.isPlaying = false;
  if (state.rafId) { cancelAnimationFrame(state.rafId); state.rafId = null; }
  if (state.baseVideoEl) state.baseVideoEl.pause();
  stopAudio();
  document.getElementById("centerPlayBtn")?.classList.remove("hidden");
  const btn = document.getElementById("playPauseBtn");
  if (btn) {
    btn.innerHTML = '<i data-lucide="play" class="w-4 h-4 fill-current"></i>';
    lucide.createIcons();
  }
}

// ==================== HD EXPORT ====================
async function runExport() {
  if (!state.template || typeof MediaRecorder === "undefined") {
    toast("Browser tidak mendukung MediaRecorder.", "error");
    return;
  }
  stopPlayback();
  ensureAudioCtx();

  const startBtn = document.getElementById("startExportBtn");
  const progWrap = document.getElementById("exportProgWrap");
  const progBar = document.getElementById("exportProgBar");
  const pctText = document.getElementById("exportPctText");
  const dlBtn = document.getElementById("exportDownloadBtn");

  startBtn.disabled = true;
  dlBtn.classList.add("hidden");
  progWrap.classList.remove("hidden");

  const expCanvas = document.createElement("canvas");
  expCanvas.width = state.resolution;
  expCanvas.height = Math.round((state.resolution * 16) / 9);
  const expCtx = expCanvas.getContext("2d");

  const vStream = expCanvas.captureStream(Math.min(60, state.fps));
  const tracks = [...vStream.getVideoTracks()];
  if (state.customAudioBuffer && state.audioDest?.stream.getAudioTracks().length) {
    tracks.push(...state.audioDest.stream.getAudioTracks());
  } else if (state.baseVideoEl && typeof state.baseVideoEl.captureStream === "function") {
    try {
      const at = state.baseVideoEl.captureStream().getAudioTracks();
      if (at.length) tracks.push(...at);
    } catch {}
  } else if (state.audioDest?.stream.getAudioTracks().length) {
    tracks.push(...state.audioDest.stream.getAudioTracks());
  }

  const mimes = ["video/mp4;codecs=avc1,mp4a.40.2", "video/webm;codecs=vp9,opus", "video/webm"];
  const chosen = mimes.find(m => MediaRecorder.isTypeSupported(m)) || "";
  const ext = chosen.includes("mp4") ? "mp4" : "webm";

  const chunks = [];
  const rec = new MediaRecorder(new MediaStream(tracks), chosen ? { mimeType: chosen, videoBitsPerSecond: 12_000_000 } : {});
  rec.ondataavailable = e => { if (e.data?.size) chunks.push(e.data); };

  const dur = state.template.duration;
  rec.onstop = () => {
    if (state.baseVideoEl) state.baseVideoEl.pause();
    stopAudio();
    const blob = new Blob(chunks, { type: chosen || "video/webm" });
    dlBtn.href = URL.createObjectURL(blob);
    dlBtn.download = `DRAFTMOTION_${state.template.title.replace(/[^a-zA-Z0-9_-]/g, "_")}_${state.resolution}p_${state.fps}FPS.${ext}`;
    dlBtn.classList.remove("hidden");
    progBar.style.width = "100%";
    pctText.textContent = "100%";
    startBtn.disabled = false;
    dlBtn.click();
    toast(`Export ${state.resolution}p ${state.fps} FPS selesai!`);
  };

  if (state.baseVideoEl) {
    state.baseVideoEl.currentTime = 0;
    state.baseVideoEl.play().catch(() => {});
  }
  rec.start(100);
  if (state.customAudioBuffer || !state.baseVideoEl) startAudio(0);

  const t0 = performance.now();
  function expStep(now) {
    const elapsed = (now - t0) / 1000;
    const pct = Math.min(100, Math.round((elapsed / dur) * 100));
    progBar.style.width = `${pct}%`;
    pctText.textContent = `${pct}%`;
    renderCompositeFrame(expCtx, expCanvas.width, expCanvas.height, state, Math.min(elapsed, dur - 0.01));
    if (elapsed < dur) requestAnimationFrame(expStep);
    else rec.stop();
  }
  requestAnimationFrame(expStep);
}

// ==================== EVENT WIRING ====================
document.getElementById("brandHomeBtn").addEventListener("click", () => showView("home"));
document.getElementById("backHomeBtn").addEventListener("click", () => showView("home"));
document.getElementById("refreshLibraryBtn").addEventListener("click", fetchLibrary);

document.getElementById("linkQueueForm").addEventListener("submit", e => {
  e.preventDefault();
  const url = document.getElementById("linkInput").value.trim();
  if (url) submitLinkToQueue(url);
});

document.getElementById("presetUploadInput").addEventListener("change", async e => {
  const file = e.target.files?.[0];
  if (!file) return;
  const fd = new FormData();
  fd.append("file", file);
  toast(`Membongkar ${file.name}...`);
  try {
    const res = await fetch("/api/upload", { method: "POST", body: fd });
    const json = await res.json();
    if (!json.ok) throw new Error(json.error);
    await fetchLibrary();
    await openTemplateEditor(json.template, null);
    toast(`Berhasil bongkar preset "${json.template.title}"!`);
  } catch (err) {
    toast(err.message || "Gagal upload preset.", "error");
  } finally {
    e.target.value = "";
  }
});

document.getElementById("templateGrid").addEventListener("click", async e => {
  const delBtn = e.target.closest("[data-del-id]");
  if (delBtn) {
    e.stopPropagation();
    await fetch(`/api/templates/${delBtn.dataset.delId}`, { method: "DELETE" });
    fetchLibrary();
    return;
  }
  const card = e.target.closest("[data-open-id]");
  if (card) openTemplateById(card.dataset.openId);
});

document.getElementById("centerPlayBtn").addEventListener("click", startPlayback);
document.getElementById("playPauseBtn").addEventListener("click", () => state.isPlaying ? stopPlayback() : startPlayback());
document.getElementById("timelineScrubber").addEventListener("input", e => {
  state.currentTime = parseFloat(e.target.value) || 0;
  if (state.baseVideoEl) state.baseVideoEl.currentTime = state.currentTime;
  document.getElementById("timeReadout").textContent = `${fmt(state.currentTime)} / ${fmt(state.template.duration)}`;
  drawCurrentFrame();
});

document.querySelectorAll(".editor-tab").forEach(btn => {
  btn.addEventListener("click", () => {
    const tab = btn.dataset.tab;
    document.querySelectorAll(".editor-tab").forEach(b => {
      const on = b.dataset.tab === tab;
      b.className = on
        ? "editor-tab py-2 rounded-xl text-xs font-bold bg-[#c6ff33] text-[#07080d]"
        : "editor-tab py-2 rounded-xl text-xs font-bold text-slate-300";
    });
    document.querySelectorAll(".tab-panel").forEach(p => p.classList.toggle("hidden", p.id !== `tab-${tab}`));
  });
});

document.getElementById("tab-foto").addEventListener("click", e => {
  const jump = e.target.closest("[data-jump-sec]");
  if (jump) {
    state.currentTime = parseFloat(jump.dataset.jumpSec) || 0;
    document.getElementById("timelineScrubber").value = state.currentTime;
    if (state.baseVideoEl) state.baseVideoEl.currentTime = state.currentTime;
    drawCurrentFrame();
    return;
  }
  const rep = e.target.closest("[data-replace-id]");
  if (rep) {
    state.activeSlotId = rep.dataset.replaceId;
    document.getElementById("slotPhotoInput").click();
    return;
  }
  const cropBtn = e.target.closest("[data-crop-id]");
  if (cropBtn) {
    state.cropLayerId = cropBtn.dataset.cropId;
    const layer = state.template.layers.find(l => l.id === state.cropLayerId);
    if (!layer) return;
    document.getElementById("cropZoomSlider").value = layer.crop?.zoom || 1;
    document.getElementById("cropXSlider").value = layer.crop?.offsetX || 0;
    document.getElementById("cropYSlider").value = layer.crop?.offsetY || 0;
    document.getElementById("cropZoomVal").textContent = `${(layer.crop?.zoom || 1).toFixed(2)}x`;
    document.getElementById("cropXVal").textContent = `${layer.crop?.offsetX || 0}%`;
    document.getElementById("cropYVal").textContent = `${layer.crop?.offsetY || 0}%`;
    document.getElementById("cropModal").classList.remove("hidden");
  }
});

document.getElementById("slotPhotoInput").addEventListener("change", async e => {
  const file = e.target.files?.[0];
  if (!file || !state.activeSlotId) return;
  const layer = state.template.layers.find(l => l.id === state.activeSlotId);
  if (!layer) return;
  const url = URL.createObjectURL(file);
  layer.userPhoto = url;
  const img = await loadImage(url);
  if (img) state.layerMediaCache.set(layer.id, img);
  state.currentTime = layer.start + 0.05;
  document.getElementById("timelineScrubber").value = state.currentTime;
  renderPhotoTab();
  drawCurrentFrame();
  toast(`${layer.label} diganti!`);
  e.target.value = "";
});

["cropZoomSlider", "cropXSlider", "cropYSlider"].forEach(id => {
  document.getElementById(id).addEventListener("input", () => {
    const layer = state.template?.layers.find(l => l.id === state.cropLayerId);
    if (!layer) return;
    layer.crop = {
      zoom: parseFloat(document.getElementById("cropZoomSlider").value),
      offsetX: parseFloat(document.getElementById("cropXSlider").value),
      offsetY: parseFloat(document.getElementById("cropYSlider").value)
    };
    document.getElementById("cropZoomVal").textContent = `${layer.crop.zoom.toFixed(2)}x`;
    document.getElementById("cropXVal").textContent = `${layer.crop.offsetX}%`;
    document.getElementById("cropYVal").textContent = `${layer.crop.offsetY}%`;
    drawCurrentFrame();
  });
});

document.getElementById("closeCropModalBtn").addEventListener("click", () => document.getElementById("cropModal").classList.add("hidden"));
document.getElementById("saveCropBtn").addEventListener("click", () => document.getElementById("cropModal").classList.add("hidden"));

document.getElementById("addTextLayerBtn").addEventListener("click", () => {
  if (!state.template) return;
  const maxZ = Math.max(0, ...state.template.layers.map(l => l.zIndex ?? 0));
  state.template.layers.push({
    id: `txt_${Date.now()}`,
    type: "text",
    label: `Teks #${state.template.layers.filter(l => l.type === "text").length + 1}`,
    zIndex: maxZ + 1,
    visible: true,
    start: +state.currentTime.toFixed(2),
    end: +Math.min(state.template.duration, state.currentTime + 3).toFixed(2),
    text: "Teks baru kamu",
    fontSize: 42,
    color: "#ffffff",
    strokeColor: "#000000",
    anim: "bounce",
    keyframes: [],
    box: { x: 10, y: 74, w: 80, h: 16, radius: 0 }
  });
  renderTextTab();
  renderLayerTab();
  drawCurrentFrame();
});

document.getElementById("textLayerList").addEventListener("input", e => {
  const inp = e.target.closest("[data-edit-text]");
  if (!inp) return;
  const layer = state.template.layers.find(l => l.id === inp.dataset.editText);
  if (layer) { layer.text = inp.value; drawCurrentFrame(); }
});

document.getElementById("textLayerList").addEventListener("click", e => {
  const del = e.target.closest("[data-del-layer]");
  if (!del) return;
  state.template.layers = state.template.layers.filter(l => l.id !== del.dataset.delLayer);
  renderTextTab();
  renderLayerTab();
  drawCurrentFrame();
});

document.getElementById("tab-layer").addEventListener("click", e => {
  const btn = e.target.closest("[data-toggle-vis]");
  if (!btn) return;
  const layer = state.template.layers.find(l => l.id === btn.dataset.toggleVis);
  if (layer) {
    layer.visible = !layer.visible;
    renderLayerTab();
    drawCurrentFrame();
  }
});

document.getElementById("resSelect").addEventListener("change", e => { state.resolution = parseInt(e.target.value, 10); });
document.getElementById("fpsSelect").addEventListener("change", e => { state.fps = parseInt(e.target.value, 10); });
document.getElementById("hdToggle").addEventListener("change", e => {
  state.hdSharpen = e.target.checked;
  state.hdrBoost = e.target.checked;
  drawCurrentFrame();
});

document.getElementById("customAudioInput").addEventListener("change", async e => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    ensureAudioCtx();
    const buf = await file.arrayBuffer();
    state.customAudioBuffer = await state.audioCtx.decodeAudioData(buf);
    document.getElementById("audioNameReadout").textContent = file.name;
    toast(`Lagu "${file.name}" dipasang!`);
  } catch {
    toast("Gagal membaca file audio.", "error");
  }
});

document.getElementById("copyShareLinkBtn").addEventListener("click", () => {
  navigator.clipboard?.writeText(window.location.href);
  toast("Link template disalin!");
});

document.getElementById("openExportBtn").addEventListener("click", () => {
  document.getElementById("exportSummaryText").textContent =
    `${state.resolution}p · ${state.fps} FPS · Audio asli ikut terpasang. Biarkan tab terbuka sampai selesai.`;
  document.getElementById("exportProgWrap").classList.add("hidden");
  document.getElementById("exportDownloadBtn").classList.add("hidden");
  document.getElementById("exportModal").classList.remove("hidden");
});
document.getElementById("closeExportModalBtn").addEventListener("click", () => document.getElementById("exportModal").classList.add("hidden"));
document.getElementById("startExportBtn").addEventListener("click", runExport);

// ==================== BOOT ====================
async function init() {
  lucide.createIcons();
  try {
    const h = await fetch("/api/health").then(r => r.json());
    document.getElementById("serverStatusPill").textContent = h.proxyEnabled ? "Server + Proxy Aktif" : "Server Aktif";
  } catch {
    document.getElementById("serverStatusPill").textContent = "Server Offline";
  }
  await fetchLibrary();
  const match = window.location.pathname.match(/^\/t\/([a-zA-Z0-9_-]+)/);
  if (match) openTemplateById(match[1]);
}

init();
