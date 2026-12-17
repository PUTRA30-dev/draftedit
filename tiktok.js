import { httpFetch, resolveFinalUrl } from "./http.js";

function extractUrls(text) {
  if (!text) return [];
  const matches = text.match(/https?:\/\/[^\s"'<>\\)\]]+/gi) || [];
  return [...new Set(matches.map(u => u.replace(/[.,;!?]+$/, "")))];
}

function findCapCutAnchorFromJson(obj) {
  const found = { capcutUrl: null, capcutTemplateId: null, anchorTitle: null };
  if (!obj || typeof obj !== "object") return found;

  const stack = [obj];
  const seen = new Set();
  while (stack.length) {
    const cur = stack.pop();
    if (!cur || typeof cur !== "object" || seen.has(cur)) continue;
    seen.add(cur);

    // TikTok itemStruct.anchors format
    if (Array.isArray(cur.anchors)) {
      for (const a of cur.anchors) {
        const kw = String(a?.keyword || a?.description || a?.extra || "").toLowerCase();
        if (kw.includes("capcut") || String(a?.type) === "35" || String(a?.id || "").length >= 15) {
          const extraStr = typeof a?.extra === "string" ? a.extra : JSON.stringify(a?.extra || {});
          const urlMatch = extraStr.match(/https?:\/\/(?:www\.)?capcut\.com\/[^\s"'\\]+/i);
          if (urlMatch) found.capcutUrl = urlMatch[0];
          const idMatch =
            extraStr.match(/(?:template_id|templateId|id)["':=\s]+(\d{15,22})/i) ||
            String(a?.id || "").match(/^(\d{15,22})$/);
          if (idMatch) found.capcutTemplateId = idMatch[1];
          if (a?.keyword) found.anchorTitle = a.keyword;
        }
      }
    }

    for (const val of Object.values(cur)) {
      if (val && typeof val === "object") stack.push(val);
    }
  }
  return found;
}

export async function extractTikTokVT(rawUrl, onProgress = () => {}) {
  onProgress(12, "Menyelesaikan shortlink TikTok...");
  const finalUrl = await resolveFinalUrl(rawUrl);

  let html = "";
  let capcutAnchor = { capcutUrl: null, capcutTemplateId: null, anchorTitle: null };
  let discoveredLinks = [];

  // 1. Fetch TikTok page HTML to scan embedded CapCut anchors & caption/bio links
  onProgress(24, "Memindai anchor CapCut & link preset di halaman TikTok...");
  try {
    const pageRes = await httpFetch(finalUrl, {
      mobile: false,
      headers: {
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        Referer: "https://www.tiktok.com/"
      },
      timeoutMs: 12000
    });
    if (pageRes.ok) {
      html = await pageRes.text();
      // Parse __UNIVERSAL_DATA_FOR_REHYDRATION__
      const uniMatch = html.match(
        /<script[^>]*id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/i
      );
      if (uniMatch && uniMatch[1]) {
        try {
          const parsed = JSON.parse(uniMatch[1]);
          capcutAnchor = findCapCutAnchorFromJson(parsed);
        } catch {}
      }
      // Fallback regex scan in raw HTML for CapCut template URLs or template_id
      if (!capcutAnchor.capcutUrl) {
        const ccUrl = html.match(/https?:\/\/(?:www\.)?capcut\.com\/(?:t\/[A-Za-z0-9_-]+|template-detail\/\d+)/i);
        if (ccUrl) capcutAnchor.capcutUrl = ccUrl[0];
      }
      if (!capcutAnchor.capcutTemplateId) {
        const ccId = html.match(/capcut\.com\\?\/template-detail\\?\/(\d{15,22})/i);
        if (ccId) capcutAnchor.capcutTemplateId = ccId[1];
      }
      discoveredLinks.push(...extractUrls(html));
    }
  } catch {}

  // 2. Fetch uncompressed HD video, original audio, cover & photo-mode images via TikWM
  onProgress(40, "Mengambil video HD & audio asli VT...");
  let tikwmData = null;
  try {
    const apiRes = await httpFetch(`https://www.tikwm.com/api/?url=${encodeURIComponent(finalUrl)}&hd=1`, {
      timeoutMs: 12000
    });
    const apiJson = await apiRes.json();
    if (apiJson && apiJson.code === 0 && apiJson.data) {
      tikwmData = apiJson.data;
      if (tikwmData.title) discoveredLinks.push(...extractUrls(tikwmData.title));
    }
  } catch {}

  if (!tikwmData && !capcutAnchor.capcutUrl && !capcutAnchor.capcutTemplateId) {
    throw new Error("Gagal mengambil data TikTok VT. Pastikan link publik & valid (atau atur PROXY_URL di .env jika IP server dibatasi TikTok).");
  }

  // Filter useful template links (Alight Motion XML, .amproj, Google Drive, alight.link, CapCut)
  const uniqueLinks = [...new Set(discoveredLinks)];
  const xmlLinks = uniqueLinks.filter(u =>
    /(\.xml(\?|$)|\.amproj(\?|$)|drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?)|mediafire\.com\/file\/)/i.test(u)
  );
  const alightShareLinks = uniqueLinks.filter(u => /alight\.link|alightcreative\.com\/am\/share/i.test(u));
  const capcutLinks = uniqueLinks.filter(u => /capcut\.com\/(t\/|template-detail\/)/i.test(u));

  const capcutUrl =
    capcutAnchor.capcutUrl ||
    capcutLinks[0] ||
    (capcutAnchor.capcutTemplateId
      ? `https://www.capcut.com/template-detail/${capcutAnchor.capcutTemplateId}`
      : null);

  return {
    finalUrl,
    title: (tikwmData?.title || capcutAnchor.anchorTitle || "Template VT").slice(0, 72),
    creator: tikwmData?.author?.unique_id ? `@${tikwmData.author.unique_id}` : "@tiktok_creator",
    duration: Math.min(90, Math.max(4, Number(tikwmData?.duration) || 15)),
    videoUrl: tikwmData?.hdplay || tikwmData?.play || "",
    audioUrl: tikwmData?.music || tikwmData?.music_info?.play || "",
    audioName: tikwmData?.music_info?.title
      ? `${tikwmData.music_info.title}${tikwmData.music_info.author ? " - " + tikwmData.music_info.author : ""}`
      : "Audio Asli VT",
    cover: tikwmData?.origin_cover || tikwmData?.cover || "",
    images: Array.isArray(tikwmData?.images) && tikwmData.images.length ? tikwmData.images : null,
    detected: {
      capcutUrl,
      capcutTemplateId: capcutAnchor.capcutTemplateId,
      xmlLinks,
      alightShareLinks
    }
  };
}
