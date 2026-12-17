# DRAFTMOTION STUDIO — Full-Stack Server (VPS / Render / Railway / Lokal)

Server full-stack Node.js + Express + Multi-Layer Compositor dengan arsitektur antrean link (*link queue*), pembongkar paket proyek **Alight Motion (`.amproj` / `.xml`)** & **CapCut (`draft_content.json` `.zip` + anchor detector)**, penyimpanan template `/t/<id>`, dan proxy media CORS.

## 1. Jalankan di Laptop / VPS (Paling Cepat)
```bash
npm install
npm start
```
Buka `http://localhost:3000`.

### Pakai Docker di VPS
```bash
docker build -t draftmotion-studio .
docker run -d -p 3000:3000 -v $(pwd)/storage:/app/storage --name draftmotion draftmotion-studio
```

## 2. Deploy Gratis di Render.com (Tanpa Beli VPS Dulu)
1. Upload seluruh isi ZIP ini ke repository **GitHub** (di root repo).
2. Buka **dashboard.render.com** → **New +** → **Blueprint** → pilih repo GitHub kamu.
3. File `render.yaml` otomatis memasang Node.js server gratis.

## 3. Catatan Penting soal Proxy (`PROXY_URL`)
Jika IP VPS/Render kena *rate-limit* saat menarik halaman TikTok/CapCut, isi variabel environment `PROXY_URL` (contoh: `http://user:pass@proxy-host:port`) di file `.env` atau menu Environment Variables Render/Railway.
