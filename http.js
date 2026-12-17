import { fetch as undiciFetch, ProxyAgent } from "undici";

const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const MOBILE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

let cachedDispatcher = null;
function getDispatcher() {
  const proxyUrl = (process.env.PROXY_URL || "").trim();
  if (!proxyUrl) return undefined;
  if (!cachedDispatcher) {
    cachedDispatcher = new ProxyAgent(proxyUrl);
  }
  return cachedDispatcher;
}

export async function httpFetch(url, options = {}) {
  const { mobile = false, headers = {}, timeoutMs = 15000, redirect = "follow", ...rest } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await undiciFetch(url, {
      redirect,
      signal: controller.signal,
      dispatcher: getDispatcher(),
      headers: {
        "User-Agent": mobile ? MOBILE_UA : DESKTOP_UA,
        "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
        ...headers
      },
      ...rest
    });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveFinalUrl(rawUrl) {
  try {
    const res = await httpFetch(rawUrl, { method: "GET", redirect: "follow", timeoutMs: 12000 });
    return res.url || rawUrl;
  } catch {
    return rawUrl;
  }
}

export async function fetchBuffer(url, options = {}) {
  const res = await httpFetch(url, options);
  if (!res.ok) throw new Error(`HTTP ${res.status} saat mengunduh ${url}`);
  const arr = await res.arrayBuffer();
  return {
    buffer: Buffer.from(arr),
    contentType: res.headers.get("content-type") || "",
    finalUrl: res.url || url
  };
}
