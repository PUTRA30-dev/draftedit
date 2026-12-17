import AdmZip from "adm-zip";
import path from "node:path";
import { fetchBuffer, httpFetch, resolveFinalUrl } from "./http.js";
import { saveTemplateAsset } from "../store.js";

export function parseCapCutDraftJson(draftObj, { templateId, titleFallback = "Template CapCut", assetMap = {}, fallbackMeta = {} }) {
  const durationUs = Number(draftObj?.duration) || 12_000_000;
  const duration = +Math.max(3, Math.min(90, durationUs / 1_000_000)).toFixed(2);
  const width = Number(draftObj?.canvas_config?.width) || 1080;
  const height = Number(draftObj?.canvas_config?.height) || 1920;

  const videoMats = new Map();
  const textMats = new Map();
  const stickerMats = new Map();
  const audioMats = new Map();

  for (const v of draftObj?.materials?.videos || []) videoMats.set(v.id, v);
  for (const t of draftObj?.materials?.texts || []) textMats.set(t.id, t);
  for (const s of draftObj?.materials?.stickers || []) stickerMats.set(s.id, s);
  for (const a of draftObj?.materials?.audios || []) audioMats.set(a.id, a);

  const resolveMatAsset = (matPath) => {
    if (!matPath) return null;
    const base = path.basename(String(matPath));
    return assetMap[matPath] || assetMap[base] || null;
  };

  const layers = [];
  let zCounter = 0;
  let slotCounter = 0;
  let audioUrl = fallbackMeta.audioUrl || "";
  let audioName = fallbackMeta.audioName || "Audio Template CapCut";

  const tracks = Array.isArray(draftObj?.tracks) ? draftObj.tracks : [];
  tracks.forEach((track, trackIdx) => {
    const tType = String(track?.type || "").toLowerCase();
    const segments = Array.isArray(track?.segments) ? track.segments : [];

    for (const seg of segments) {
      const start = +((Number(seg?.target_timerange?.start) || 0) / 1_000_000).toFixed(2);
      const dur = +((Number(seg?.target_timerange?.duration) || 2_000_000) / 1_000_000).toFixed(2);
      const end = +Math.min(duration, Math.max(start + 0.2, start + dur)).toFixed(2);

      const scaleX = Number(seg?.clip?.scale?.x) || 1;
      const scaleY = Number(seg?.clip?.scale?.y) || 1;
      const dx = (Number(seg?.clip?.transform?.x) || 0) * 50;
      const dy = -(Number(seg?.clip?.transform?.y) || 0) * 50;
      const rotation = Number(seg?.clip?.rotation) || 0;
      const opacity = seg?.clip?.alpha != null ? Number(seg.clip.alpha) : 1;

      const keyframes = [{ t: 0, dx, dy, scaleX, scaleY, rotation, opacity }];

      if (tType === "audio") {
        const amat = audioMats.get(seg.material_id);
        const aAsset = resolveMatAsset(amat?.path);
        if (aAsset && !audioUrl) {
          audioUrl = aAsset;
          audioName = amat?.name || audioName;
        }
        continue;
      }

      if (tType === "text") {
        const tmat = textMats.get(seg.material_id);
        let textStr = "";
        try {
          const parsedContent = JSON.parse(tmat?.content || "{}");
          textStr = parsedContent?.text || "";
        } catch {
          textStr = String(tmat?.content || "").replace(/<[^>]+>/g, "");
        }
        if (textStr.trim()) {
          layers.push({
            id: `cc_txt_${zCounter}`,
            type: "text",
            label: `Teks #${zCounter + 1}`,
            zIndex: zCounter++,
            visible: true,
            start,
            end,
            text: textStr.trim(),
            fontSize: 40,
            color: "#ffffff",
            strokeColor: "#000000",
            anim: "bounce",
            keyframes,
            box: { x: 10, y: 74, w: 80, h: 16, radius: 0 }
          });
        }
        continue;
      }

      if (tType === "sticker") {
        const smat = stickerMats.get(seg.material_id);
        const sAsset = resolveMatAsset(smat?.path);
        if (sAsset) {
          layers.push({
            id: `cc_stk_${zCounter}`,
            type: "overlay_image",
            label: smat?.name || `Stiker #${zCounter + 1}`,
            zIndex: zCounter++,
            visible: true,
            start,
            end,
            assetUrl: sAsset,
            opacity,
            blendMode: "source-over",
            keyframes,
            box: { x: 0, y: 0, w: 100, h: 100, radius: 0 }
          });
        }
        continue;
      }

      if (tType === "video") {
        const vmat = videoMats.get(seg.material_id);
        const vAsset = resolveMatAsset(vmat?.path);
        const isPrimaryTrack = trackIdx === 0;
        const isOverlay = !isPrimaryTrack && Boolean(vAsset);

        if (isOverlay) {
          layers.push({
            id: `cc_ov_${zCounter}`,
            type: /\.mp4$/i.test(vAsset) ? "overlay_video" : "overlay_image",
            label: vmat?.material_name || `Overlay #${zCounter + 1}`,
            zIndex: zCounter++,
            visible: true,
            start,
            end,
            assetUrl: vAsset,
            opacity,
            blendMode: "source-over",
            keyframes,
            box: { x: 0, y: 0, w: 100, h: 100, radius: 0 }
          });
        } else {
          slotCounter++;
          layers.push({
            id: `slot_${slotCounter}`,
            type: "photo_slot",
            label: `Foto ${slotCounter}`,
            zIndex: zCounter++,
            visible: true,
            start,
            end,
            assetUrl: vAsset,
            userPhoto: null,
            crop: { zoom: 1, offsetX: 0, offsetY: 0 },
            box: { x: 0, y: 0, w: 100, h: 100, radius: 0 },
            opacity,
            blendMode: "source-over",
            keyframes
          });
        }
      }
    }
  });

  if (slotCounter === 0) {
    const count = Math.min(12, Math.max(3, Number(fallbackMeta.fragmentCount) || Math.round(duration / 3)));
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

  layers.forEach((l, i) => { l.zIndex = i; });

  return {
    id: templateId,
    title: (fallbackMeta.title || titleFallback).slice(0, 68),
    creator: fallbackMeta.creator || "@capcut_template",
    engine: "capcut",
    sourceUrl: fallbackMeta.sourceUrl || "",
    capcutOpenUrl: fallbackMeta.capcutOpenUrl || null,
    width,
    height,
    duration,
    fps: 60,
    cover: fallbackMeta.cover || layers.find(l => l.assetUrl)?.assetUrl || "",
    videoUrl: fallbackMeta.videoUrl || "",
    audioUrl,
    audioName,
    layers,
    createdAt: new Date().toISOString()
  };
}

export function unpackCapCutZipBuffer(buffer, templateId, fallbackMeta = {}) {
  const zip = new AdmZip(buffer);
  const entries = zip.getEntries();
  let draftObj = null;
  const assetMap = {};

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const name = entry.entryName;
    const base = path.basename(name);
    if (/(draft_content\.json|template\.tmp|draft_info\.json)$/i.test(base) && !draftObj) {
      try {
        draftObj = JSON.parse(entry.getData().toString("utf-8"));
      } catch {}
    } else if (/\.(png|jpg|jpeg|webp|gif|mp3|m4a|wav|aac|mp4)$/i.test(base)) {
      const publicUrl = saveTemplateAsset(templateId, base, entry.getData());
      assetMap[name] = publicUrl;
      assetMap[base] = publicUrl;
    }
  }

  if (!draftObj) {
    throw new Error("Arsip CapCut ZIP tidak berisi draft_content.json / template.tmp yang valid.");
  }

  return parseCapCutDraftJson(draftObj, { templateId, assetMap, fallbackMeta });
}

export async function extractCapCutFromUrl(rawUrl, templateId, fallbackMedia = {}, onProgress = () => {}) {
  onProgress(55, "Menyelesaikan link template CapCut...");
  const finalUrl = await resolveFinalUrl(rawUrl);

  let html = "";
  try {
    const res = await httpFetch(finalUrl, {
      headers: {
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        Referer: "https://www.capcut.com/"
      },
      timeoutMs: 14000
    });
    if (res.ok) html = await res.text();
  } catch {}

  const titleMatch = html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i);
  const coverMatch = html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i);
  const fragMatch = html.match(/"fragment_count"\s*:\s*(\d+)/i);
  const durMatch = html.match(/"duration"\s*:\s*(\d+)/i);
  const videoMatch = html.match(/"video_url"\s*:\s*"(https?:[^"]+)"/i);
  const zipMatch = html.match(/"template_url"\s*:\s*"(https?:[^"]+)"/i);

  const meta = {
    title: (titleMatch?.[1]?.replace(/\s*\|\s*CapCut.*$/i, "").trim()) || fallbackMedia.title || "Template CapCut",
    creator: fallbackMedia.creator || "@capcut_template",
    cover: coverMatch?.[1] || fallbackMedia.cover || "",
    videoUrl: (videoMatch?.[1] ? videoMatch[1].replace(/\\u002F/gi, "/") : "") || fallbackMedia.videoUrl || "",
    audioUrl: fallbackMedia.audioUrl || "",
    audioName: fallbackMedia.audioName || "Audio Template CapCut",
    fragmentCount: fragMatch ? parseInt(fragMatch[1], 10) : 0,
    sourceUrl: rawUrl,
    capcutOpenUrl: finalUrl
  };

  // If CapCut exposes a downloadable template ZIP package, download & unpack its real draft_content.json + overlays!
  if (zipMatch && zipMatch[1]) {
    const zipUrl = zipMatch[1].replace(/\\u002F/gi, "/");
    try {
      onProgress(75, "Mengunduh & membongkar paket proyek CapCut (draft_content + layer)...");
      const { buffer } = await fetchBuffer(zipUrl, { timeoutMs: 20000 });
      if (buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b) {
        return unpackCapCutZipBuffer(buffer, templateId, meta);
      }
    } catch {}
  }

  // Otherwise construct timed slots from CapCut's fragment_count + duration + HD preview video + CapCut App deep link
  onProgress(85, "Menyusun slot foto CapCut & audio asli...");
  let duration = fallbackMedia.duration || 15;
  if (durMatch) {
    const rawDur = parseInt(durMatch[1], 10);
    duration = rawDur > 1000 ? +(rawDur / 1000).toFixed(2) : rawDur;
    duration = Math.min(90, Math.max(4, duration));
  }
  const count = meta.fragmentCount > 0 ? Math.min(20, meta.fragmentCount) : Math.min(10, Math.max(3, Math.round(duration / 3)));
  const seg = duration / count;

  const layers = Array.from({ length: count }, (_, i) => ({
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
  }));

  return {
    id: templateId,
    title: meta.title,
    creator: meta.creator,
    engine: "capcut",
    sourceUrl: rawUrl,
    capcutOpenUrl: finalUrl,
    width: 1080,
    height: 1920,
    duration,
    fps: 60,
    cover: meta.cover,
    videoUrl: meta.videoUrl,
    audioUrl: meta.audioUrl,
    audioName: meta.audioName,
    layers,
    createdAt: new Date().toISOString()
  };
}
