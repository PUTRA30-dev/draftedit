import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const STORAGE_ROOT = path.resolve(process.cwd(), "storage");
export const TEMPLATES_DIR = path.join(STORAGE_ROOT, "templates");
export const UPLOADS_DIR = path.join(STORAGE_ROOT, "uploads");
const DB_PATH = path.join(STORAGE_ROOT, "db.json");

export function ensureStorageDirs() {
  fs.mkdirSync(TEMPLATES_DIR, { recursive: true });
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  if (!fs.existsSync(DB_PATH)) {
    fs.writeFileSync(DB_PATH, JSON.stringify({ templates: [] }, null, 2), "utf-8");
  }
}

export function generateTemplateId() {
  return crypto.randomBytes(4).toString("hex");
}

export function readDb() {
  ensureStorageDirs();
  try {
    const raw = fs.readFileSync(DB_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed.templates) ? parsed : { templates: [] };
  } catch {
    return { templates: [] };
  }
}

export function writeDb(db) {
  ensureStorageDirs();
  const tmp = `${DB_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), "utf-8");
  fs.renameSync(tmp, DB_PATH);
}

export function listTemplates() {
  const db = readDb();
  return db.templates;
}

export function getTemplate(id) {
  const db = readDb();
  return db.templates.find(t => t.id === id) || null;
}

export function saveTemplate(tpl) {
  const db = readDb();
  const idx = db.templates.findIndex(t => t.id === tpl.id);
  if (idx >= 0) db.templates[idx] = tpl;
  else db.templates.unshift(tpl);
  // Keep latest 200 templates
  if (db.templates.length > 200) db.templates = db.templates.slice(0, 200);
  writeDb(db);
  return tpl;
}

export function deleteTemplate(id) {
  const db = readDb();
  const before = db.templates.length;
  db.templates = db.templates.filter(t => t.id !== id);
  if (db.templates.length !== before) {
    writeDb(db);
    const dir = path.join(TEMPLATES_DIR, id);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    return true;
  }
  return false;
}

export function getTemplateAssetsDir(templateId) {
  const dir = path.join(TEMPLATES_DIR, templateId, "assets");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function saveTemplateAsset(templateId, filename, buffer) {
  const safeName = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, "_");
  const dir = getTemplateAssetsDir(templateId);
  const fullPath = path.join(dir, safeName);
  fs.writeFileSync(fullPath, buffer);
  return `/storage/templates/${templateId}/assets/${encodeURIComponent(safeName)}`;
}
