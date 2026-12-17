import AdmZip from "adm-zip";
import path from "node:path";
import { fetchBuffer, httpFetch } from "./http.js";
import { saveTemplateAsset } from "../store.js";

function normalizeGoogleDriveUrl(url) {
  const m1 = url.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i);
  const m2 = url.match(/drive\.google\.com\/(?:open|uc)\?[^#]*id=([a-zA-Z0-9_-]+)/i);
  const id = m1?.[1] || m2?.[1];
  return id ? `https://drive.google.com/uc?export=download&id=${id}` : url;
}

function getAttr(tagStr, name) {
  const re = new RegExp(`\\b${name}="([^"]*)"`, "i");
  const m = tagStr.match(re);
  return m ? m[1] : null;
}

function parseKeyframes(body, propName) {
  const propRe = new RegExp(`<property[^>]*name="${propName}"[^>]*>([\\s\\S]*?)<\\/property>`, "i");
  const m = body.match(propRe);
  if (!m) return [];
  const kfs = [];
  const kfRe = /<kf\s+([^>]*?)\/?\s*>/gi;
  let km;
  while ((km = kfRe.exec(m[1])) !== null) {
    const t = parseFloat(getAttr(km[1], "t") || "0");
    const v = getAttr(km[1], "v") || "";
    kfs.push({ t, v });
  }
  return kfs.sort((a, b) => a.t - b.t);
}

function buildKeyframesFromXml(body, sceneW, sceneH) {
  const locKfs = parseKeyframes(body, "location");
  const scaleKfs = parseKeyframes(body, "scale");
  const angleKfs = parseKeyframes(body, "angle");
  const alphaKfs = parseKeyframes(body, "alpha");

  const times = new Set([0, 1]);
  [locKfs, scaleKfs, angleKfs, alphaKfs].forEach(arr => arr.forEach(k => times.add(k.t)));
  const sortedTimes = [...times].sort((a, b) => a - b);

  const sampleAt = (arr, t, fallback) => {
    if (!arr.length) return fallback;
    let best = arr[0];
    for (const k of arr) {
      if (k.t <= t) best = k;
    }
    return best.v || fallback;
  };

  return sortedTimes.map(t => {
    const loc = sampleAt(locKfs, t, `${sceneW / 2},${sceneH / 2}`).split(",").map(Number);
    const sc = sampleAt(scaleKfs, t, "1,1").split(",").map(Number);
    const rot = parseFloat(sampleAt(angleKfs, t, "0")) || 0;
    const op = parseFloat(sampleAt(alphaKfs, t, "1"));
    const dx = isFinite(loc[0]) ? ((loc[0] - sceneW / 2) / sceneW) * 100 : 0;
    const dy = isFinite(loc[1]) ? ((loc[1] - sceneH / 2) / sceneH) * 100 : 0;
    return {
      t,
      dx: Math.max(-50, Math.min(50, dx)),
      dy: Math.max(-50, Math.min(50, dy)),
      scaleX: isFinite(sc[0]) && sc[0] > 0.05 ? Math.min(4, sc[0]) : 1,
      scaleY: isFinite(sc[1]) && sc[1] > 0.05 ? Math.min(4, sc[1]) : (isFinite(sc[0]) && sc[0] > 0.05 ? Math.min(4, sc[0]) : 1),
      rotation: rot,
      opacity: isFinite(op) ? Math.max(0, Math.min(1, op)) : 1
    };
  });
}

export function parseAlightMotionXmlString(xmlText, { templateId, titleFallback = "Preset Alight Motion", assetMap = {} }) {
  const sceneMatch = xmlText.match(/<scene\s+([^>]*)>/i);
  if (!sceneMatch) {
    throw new Error("File XML tidak memiliki tag <scene> Alight Motion yang valid.");
  }
  const sceneAttrs = sceneMatch[1];
  const title = (getAttr(sceneAttrs, "title") || titleFallback).slice(0, 64);
  const width = parseInt(getAttr(sceneAttrs, "width") || "1080", 10) || 1080;
  const height = parseInt(getAttr(sceneAttrs, "height") || "1920", 10) || 1920;
  const totalMs = parseInt(getAttr(sceneAttrs, "totalTime") || "12000", 10) || 12000;
  const duration = +Math.max(3, Math.min(90, totalMs / 1000)).toFixed(2);
  const fps = parseInt(getAttr(sceneAttrs, "fps") || "60", 10) || 60;

  const layers = [];
  let zCounter = 0;
  let photoSlotCount = 0;
  let audioUrl = "";
  let audioName = "Audio Preset AM";

  // Match all primary Alight Motion layer tags in document order (bottom -> top z-order)
  const layerRe = /<(image|video|shape|text|audio)\s+([^>]*)>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = layerRe.exec(xmlText)) !== null) {
    const tag = m[1].toLowerCase();
    const attrs = m[2];
    const body = m[3];

    const startMs = parseInt(getAttr(attrs, "startTime") || "0", 10) || 0;
    const endMs = parseInt(getAttr(attrs, "endTime") || String(totalMs), 10) || totalMs;
    const start = +(startMs / 1000).toFixed(2);
    const end = +Math.min(duration, Math.max(start + 0.2, endMs / 1000)).toFixed(2);
    const label = getAttr(attrs, "label") || `${tag.toUpperCase()} #${zCounter + 1}`;
    const srcAttr = getAttr(attrs, "src") || "";
    const resolvedAsset = assetMap[srcAttr] || assetMap[path.basename(srcAttr)] || null;

    if (tag === "audio") {
      if (resolvedAsset && !audioUrl) {
        audioUrl = resolvedAsset;
        audioName = label;
      }
      continue;
    }

    const keyframes = buildKeyframesFromXml(body, width, height);

    if (tag === "text") {
      const contentMatch = body.match(/<content[^>]*>([\s\S]*?)<\/content>/i);
      const rawText = (contentMatch ? contentMatch[1] : "").replace(/<[^>]+>/g, "").trim();
      const colorMatch = body.match(/color="#?([0-9a-fA-F]{6,8})"/i);
      const hex = colorMatch ? `#${colorMatch[1].slice(-6)}` : "#ffffff";
      layers.push({
        id: `txt_${zCounter}`,
        type: "text",
        label,
        zIndex: zCounter++,
        visible: true,
        start,
        end,
        text: rawText || label,
        fontSize: 42,
        color: hex,
        strokeColor: "#000000",
        anim: "bounce",
        keyframes,
        box: { x: 10, y: 74, w: 80, h: 16, radius: 0 }
      });
      continue;
    }

    // Heuristic: PNG sticker/overlay/watermark/frame layers stay as foreground overlays; main photo/media layers become replaceable photo_slot!
    const lowerLabel = `${label} ${srcAttr}`.toLowerCase();
    const isOverlayAsset =
      Boolean(resolvedAsset) &&
      (/\.png$/i.test(srcAttr) || /(overlay|sticker|stiker|frame|bingkai|wm|watermark|cutout|decor|effect)/i.test(lowerLabel));

    if (isOverlayAsset) {
      layers.push({
        id: `ov_${zCounter}`,
        type: "overlay_image",
        label,
        zIndex: zCounter++,
        visible: true,
        start,
        end,
        assetUrl: resolvedAsset,
        opacity: 1,
        blendMode: "source-over",
        keyframes,
        box: { x: 0, y: 0, w: 100, h: 100, radius: 0 }
      });
    } else if (tag === "image" || tag === "video" || (tag === "shape" && /media|foto|photo|img|pic/i.test(lowerLabel))) {
      photoSlotCount++;
      layers.push({
        id: `slot_${photoSlotCount}`,
        type: "photo_slot",
        label: `Foto ${photoSlotCount} (${label.slice(0, 20)})`,
        zIndex: zCounter++,
        visible: true,
        start,
        end,
        assetUrl: resolvedAsset,
        userPhoto: null,
        crop: { zoom: 1, offsetX: 0, offsetY: 0 },
        box: { x: 0, y: 0, w: 100, h: 100, radius: 0 },
        opacity: 1,
        blendMode: "source-over",
        keyframes
      });
    }
  }

  // Ensure at least 1 photo slot exists even for minimal XMLs
  if (photoSlotCount === 0) {
    const count = Math.min(8, Math.max(3, Math.round(duration / 3)));
    const seg = duration / count;
    for (let i = 0; i < count; i++) {
      layers.unshift({
        id: `slot_${i + 1}`,
        type: "photo_slot",
        label: `Foto ${i + 1}`,
        zIndex: i,
        visible: true,
        start: +(i * seg).toFixed(2),
        end: +Math.min(duration, (i + 1) * seg).toFixed(2),
        assetUrl: null,
        userPhoto: null,
        crop: { zoom: 1, offsetX: 0, offsetY: 0 },
        box: { x: 0, y: 0, w: 100, h: 100, radius: 0 },
        opacity: 1,
        blendMode: "source-over",
        keyframes: []
      });
    }
  }

  // Re-normalize zIndex
  layers.forEach((l, idx) => { l.zIndex = idx; });

  return {
    id: templateId,
    title,
    creator: "@alight_motion",
    engine: "alight_motion",
    sourceUrl: "",
    capcutOpenUrl: null,
    width,
    height,
    duration,
    fps,
    cover: layers.find(l => l.assetUrl)?.assetUrl || "",
    videoUrl: "",
    audioUrl,
    audioName,
    layers,
    createdAt: new Date().toISOString()
  };
}

export function unpackAmprojBuffer(buffer, templateId, titleFallback = "Preset AMPROJ") {
  const zip = new AdmZip(buffer);
  const entries = zip.getEntries();
  let xmlText = "";
  const assetMap = {};

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const name = entry.entryName;
    const base = path.basename(name);
    if (/\.xml$/i.test(name) && !xmlText) {
      xmlText = entry.getData().toString("utf-8");
    } else if (/\.(png|jpg|jpeg|webp|gif|mp3|m4a|wav|aac|mp4)$/i.test(name)) {
      const publicUrl = saveTemplateAsset(templateId, base, entry.getData());
      assetMap[name] = publicUrl;
      assetMap[base] = publicUrl;
      assetMap[`amproj:${base}`] = publicUrl;
    }
  }

  if (!xmlText) {
    throw new Error("Arsip .amproj tidak berisi file .xml scene Alight Motion.");
  }

  return parseAlightMotionXmlString(xmlText, { templateId, titleFallback, assetMap });
}

export async function extractAlightMotionFromUrl(rawUrl, templateId, onProgress = () => {}) {
  let targetUrl = normalizeGoogleDriveUrl(rawUrl);

  // If it's an alight.link share page, inspect HTML for any downloadable package URL
  if (/alight\.link|alightcreative\.com\/am\/share/i.test(targetUrl)) {
    onProgress(50, "Membuka link share Alight Motion...");
    const res = await httpFetch(targetUrl, { timeoutMs: 12000 });
    const html = await res.text();
    const pkgMatch = html.match(/https?:\/\/[^\s"'<>]+(?:\.amproj|\.xml|firebasestorage\.googleapis\.com[^\s"'<>]+)/i);
    if (pkgMatch) {
      targetUrl = pkgMatch[0];
    } else {
      throw new Error(
        "Link alight.link ini terkunci ke aplikasi Alight Motion (tidak mengekspos .amproj/.xml publik). Ekspor preset sebagai .XML atau .AMPROJ lalu upload ke tombol Upload Preset."
      );
    }
  }

  onProgress(65, "Mengunduh paket Alight Motion (.xml / .amproj)...");
  const { buffer, contentType } = await fetchBuffer(targetUrl, { timeoutMs: 20000 });

  // Detect ZIP magic bytes ("PK") -> .amproj archive
  if (buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b) {
    onProgress(85, "Membongkar arsip .amproj & mengekstrak aset layer...");
    const tpl = unpackAmprojBuffer(buffer, templateId, "Preset AMPROJ");
    tpl.sourceUrl = rawUrl;
    return tpl;
  }

  const text = buffer.toString("utf-8");
  if (!text.includes("<scene")) {
    throw new Error(`File yang diunduh bukan .xml/.amproj Alight Motion yang valid (Content-Type: ${contentType}).`);
  }

  onProgress(85, "Mem-parsing layer, slot foto & keyframe XML...");
  const tpl = parseAlightMotionXmlString(text, { templateId, titleFallback: "Preset XML" });
  tpl.sourceUrl = rawUrl;
  return tpl;
}
