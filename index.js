import express from "express";
import cors from "cors";
import multer from "multer";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

import {
  STORAGE_ROOT,
  ensureStorageDirs,
  generateTemplateId,
  listTemplates,
  getTemplate,
  saveTemplate,
  deleteTemplate
} from "./store.js";
import { httpFetch } from "./extractors/http.js";
import { extractTikTokVT } from "./extractors/tiktok.js";
import {
  extractAlightMotionFromUrl,
  parseAlightMotionXmlString,
  unpackAmprojBuffer
} from "./extractors/alightMotion.js";
import {
  extractCapCutFromUrl,
  unpackCapCutZipBuffer
} from "./extractors/capcut.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, "../public");
const PORT = parseInt(process.env.PORT || "3000", 10);

ensureStorageDirs();

const app = express();
app.use(cors());
app.use(express.json({ limit: "2mb" }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 80 * 1024 * 1024 } // 80 MB max for .amproj / CapCut .zip
});

// ==================== IN-MEMORY LINK QUEUE ====================
const jobs = new Map();

function createJob(url) {
  const id = crypto.randomBytes(6).toString("hex");
  const job = {
    id,
    url,
    status: "queued",
    progress: 5,
    stage: "Masuk antrean server...",
    templateId: null,
    warning: null,
    error: null,
    createdAt: Date.now()
  };
  jobs.set(id, job);
  return job;
}

async function processLinkJob(job) {
  const setProg = (progress, stage) => {
    job.status = "processing";
    job.progress = progress;
    job.stage = stage;
  };

  try {
    const url = job.url.trim();
    const templateId = generateTemplateId();
    let tpl = null;

    if (/(\.xml(\?|$)|\.amproj(\?|$)|drive\.google\.com\/|alight\.link|alightcreative\.com\/am\/share)/i.test(url)) {
      tpl = await extractAlightMotionFromUrl(url, templateId, setProg);
    } else if (/capcut\.com\/(t\/|template-detail\/)/i.test(url)) {
      tpl = await extractCapCutFromUrl(url, templateId, {}, setProg);
    } else if (/tiktok\.com/i.test(url)) {
      const vt = await extractTikTokVT(url, setProg);

      // Priority 1: Auto-download embedded Alight Motion .xml / .amproj link found in VT
      if (vt.detected.xmlLinks.length) {
        for (const xmlUrl of vt.detected.xmlLinks.slice(0, 2)) {
          try {
            tpl = await extractAlightMotionFromUrl(xmlUrl, templateId, setProg);
            tpl.title = vt.title || tpl.title;
            tpl.creator = vt.creator || tpl.creator;
            tpl.cover = vt.cover || tpl.cover;
            tpl.audioUrl = vt.audioUrl || tpl.audioUrl;
            tpl.audioName = vt.audioName || tpl.audioName;
            tpl.sourceUrl = url;
            break;
          } catch {}
        }
      }

      // Priority 2: Auto-resolve TikTok's built-in CapCut Template anchor!
      if (!tpl && vt.detected.capcutUrl) {
        try {
          tpl = await extractCapCutFromUrl(vt.detected.capcutUrl, templateId, vt, setProg);
          tpl.sourceUrl = url;
        } catch {}
      }

      // Priority 3: TikTok Photo Mode slideshow (each photo becomes a full-screen replaceable slot)
      if (!tpl && vt.images?.length) {
        setProg(85, "Menyusun slot foto slideshow TikTok...");
        const seg = vt.duration / vt.images.length;
        tpl = {
          id: templateId,
          title: vt.title,
          creator: vt.creator,
          engine: "tiktok_slideshow",
          sourceUrl: url,
          capcutOpenUrl: vt.detected.capcutUrl || null,
          width: 1080,
          height: 1920,
          duration: vt.duration,
          fps: 60,
          cover: vt.cover,
          videoUrl: "",
          audioUrl: vt.audioUrl,
          audioName: vt.audioName,
          layers: vt.images.map((imgUrl, i) => ({
            id: `slot_${i + 1}`,
            type: "photo_slot",
            label: `Foto ${i + 1}`,
            zIndex: i,
            visible: true,
            start: +(i * seg).toFixed(2),
            end: +Math.min(vt.duration, (i + 1) * seg).toFixed(2),
            assetUrl: imgUrl,
            userPhoto: null,
            crop: { zoom: 1, offsetX: 0, offsetY: 0 },
            box: { x: 0, y: 0, w: 100, h: 100, radius: 0 },
            opacity: 1,
            blendMode: "source-over",
            keyframes: []
          })),
          createdAt: new Date().toISOString()
        };
      }

      // Priority 4: Standard TikTok VT video (no public CapCut anchor or XML found)
      if (!tpl) {
        setProg(90, "Menyiapkan video HD & audio asli VT...");
        const count = Math.min(8, Math.max(3, Math.round(vt.duration / 3)));
        const seg = vt.duration / count;
        tpl = {
          id: templateId,
          title: vt.title,
          creator: vt.creator,
          engine: "tiktok_video",
          sourceUrl: url,
          capcutOpenUrl: vt.detected.capcutUrl || null,
          width: 1080,
          height: 1920,
          duration: vt.duration,
          fps: 60,
          cover: vt.cover,
          videoUrl: vt.videoUrl,
          audioUrl: vt.audioUrl,
          audioName: vt.audioName,
          layers: Array.from({ length: count }, (_, i) => ({
            id: `slot_${i + 1}`,
            type: "photo_slot",
            label: `Scene ${i + 1}`,
            zIndex: i,
            visible: true,
            start: +(i * seg).toFixed(2),
            end: +Math.min(vt.duration, (i + 1) * seg).toFixed(2),
            assetUrl: null,
            userPhoto: null,
            crop: { zoom: 1, offsetX: 0, offsetY: 0 },
            box: { x: 8, y: 12, w: 84, h: 52, radius: 20 },
            opacity: 1,
            blendMode: "source-over",
            keyframes: []
          })),
          createdAt: new Date().toISOString()
        };
        job.warning =
          "VT ini tidak memiliki link .XML/.AMPROJ atau anchor CapCut publik di halamannya (atau IP server dibatasi TikTok). Mode video HD aktif — untuk layer penuh, upload file .AMPROJ/.XML/CapCut .ZIP atau atur PROXY_URL.";
      }
    } else {
      throw new Error("Link tidak dikenali. Gunakan link TikTok VT, CapCut template, Alight Motion (.xml/.amproj), atau Google Drive.");
    }

    saveTemplate(tpl);
    job.status = "done";
    job.progress = 100;
    job.stage = "Template siap diedit!";
    job.templateId = tpl.id;
  } catch (err) {
    job.status = "error";
    job.progress = 100;
    job.error = err.message || "Gagal memproses link.";
    job.stage = "Gagal";
  }
}

// ==================== API ROUTES ====================
app.get("/api/health", (_req, res) => {
  res.json({ ok: true, templates: listTemplates().length, proxyEnabled: Boolean(process.env.PROXY_URL) });
});

app.post("/api/jobs", (req, res) => {
  const url = String(req.body?.url || "").trim();
  if (!url || !/^https?:\/\//i.test(url)) {
    return res.status(400).json({ ok: false, error: "Masukkan link yang diawali http:// atau https://" });
  }
  const job = createJob(url);
  // Start background queue worker
  setImmediate(() => processLinkJob(job));
  res.json({ ok: true, job });
});

app.get("/api/jobs/:id", (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ ok: false, error: "Job tidak ditemukan." });
  const template = job.templateId ? getTemplate(job.templateId) : null;
  res.json({ ok: true, job, template });
});

app.post("/api/upload", upload.single("file"), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ ok: false, error: "Pilih file .xml, .amproj, atau CapCut .zip dulu." });
    }
    const name = req.file.originalname || "preset";
    const buf = req.file.buffer;
    const templateId = generateTemplateId();
    const titleFallback = name.replace(/\.[^/.]+$/, "");
    let tpl;

    if (/\.xml$/i.test(name)) {
      tpl = parseAlightMotionXmlString(buf.toString("utf-8"), { templateId, titleFallback });
    } else if (/\.amproj$/i.test(name)) {
      tpl = unpackAmprojBuffer(buf, templateId, titleFallback);
    } else if (/\.zip$/i.test(name)) {
      // Auto-detect whether ZIP is CapCut draft or Alight Motion amproj
      try {
        tpl = unpackCapCutZipBuffer(buf, templateId, { title: titleFallback });
      } catch {
        tpl = unpackAmprojBuffer(buf, templateId, titleFallback);
      }
    } else {
      return res.status(400).json({ ok: false, error: "Format tidak didukung. Upload .xml, .amproj, atau .zip CapCut." });
    }

    saveTemplate(tpl);
    res.json({ ok: true, template: tpl });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || "Gagal membongkar file preset." });
  }
});

app.get("/api/templates", (_req, res) => {
  res.json({ ok: true, templates: listTemplates() });
});

app.get("/api/templates/:id", (req, res) => {
  const tpl = getTemplate(req.params.id);
  if (!tpl) return res.status(404).json({ ok: false, error: "Template tidak ditemukan." });
  res.json({ ok: true, template: tpl });
});

app.delete("/api/templates/:id", (req, res) => {
  const deleted = deleteTemplate(req.params.id);
  res.json({ ok: deleted });
});

// Range-aware CORS Media Proxy for external HD video/audio/images
app.get("/api/proxy", async (req, res) => {
  const target = String(req.query.url || "");
  if (!/^https:\/\//i.test(target)) {
    return res.status(400).json({ ok: false, error: "URL tidak valid." });
  }
  try {
    const headers = {};
    if (req.headers.range) headers.Range = req.headers.range;
    const upstream = await httpFetch(target, { headers, timeoutMs: 20000 });
    res.status(upstream.status);
    ["content-type", "content-length", "content-range", "accept-ranges"].forEach(h => {
      const v = upstream.headers.get(h);
      if (v) res.setHeader(h, v);
    });
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "public, max-age=3600");
    if (!upstream.body) return res.end();
    const reader = upstream.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(Buffer.from(value));
    }
    res.end();
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message || "Proxy gagal." });
  }
});

// Static assets & SPA fallback (supports /t/:id deep links)
app.use("/storage", express.static(STORAGE_ROOT, { maxAge: "7d" }));
app.use(express.static(PUBLIC_DIR));
app.get("*", (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "index.html"));
});

app.listen(PORT, () => {
  console.log(`DRAFTMOTION STUDIO Full-Stack running on http://localhost:${PORT}`);
});
