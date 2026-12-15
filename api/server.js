// Приём заявок с treyvas.ru: отправка в CRM Point Estate и копия в Telegram.
// Без зависимостей, Node 18+. Секреты только в переменных окружения:
//   CRM_USER, CRM_PASS            логин и пароль API Point (crm.pointestate.ru)
//   TG_TOKEN, TG_CHAT             бот и чат для копии заявки (необязательно)
//   CRM_URL                       по умолчанию https://crm.pointestate.ru
//   ALLOW_ORIGINS                 через запятую, по умолчанию treyvas.ru и www
//   PORT                          по умолчанию 3000
"use strict";
const http = require("node:http");

const CRM = (process.env.CRM_URL || "https://crm.pointestate.ru").replace(/\/$/, "");
const ORIGINS = (process.env.ALLOW_ORIGINS || "https://treyvas.ru,https://www.treyvas.ru")
  .split(",").map(s => s.trim()).filter(Boolean);
const PORT = +process.env.PORT || 3000;

const LOTS = {
  l11: "Лот 1 Лазурная 11", l191: "Лот 2 Лазурная 19.1", l192: "Лот 3 Лазурная 19.2",
  l193: "Лот 4 Лазурная 19.3", z35: "Лот 5 Заречная 35", z36: "Лот 6 Заречная 36",
  r1: "Лот 7 Речная 1", r2: "Лот 8 Речная 2",
};

const cut = (v, n = 500) => String(v == null ? "" : v).trim().slice(0, n);
const log = (...a) => console.log(new Date().toISOString(), ...a);

// --- токен CRM: берём один раз и держим до истечения ---
let tok = null, tokExp = 0;
function jwtExp(t) {
  try { return JSON.parse(Buffer.from(t.split(".")[1], "base64url").toString()).exp * 1000 || 0; }
  catch { return 0; }
}
async function crmToken(force) {
  if (!force && tok && Date.now() < tokExp - 120e3) return tok;
  const r = await fetch(CRM + "/api/Auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", accept: "text/plain" },
    body: JSON.stringify({ username: process.env.CRM_USER, password: process.env.CRM_PASS }),
    signal: AbortSignal.timeout(10e3),
  });
  if (!r.ok) throw new Error("login " + r.status);
  const j = JSON.parse(await r.text());
  if (!j.token) throw new Error("login: нет token");
  tok = j.token; tokExp = jwtExp(tok) || Date.now() + 3600e3;
  return tok;
}
async function crmAdd(lead) {
  for (let i = 0; i < 2; i++) {
    const t = await crmToken(i > 0);
    const r = await fetch(CRM + "/api/Leads/AddTreyvasSiteLead", {
      method: "POST",
      headers: { "Content-Type": "application/json", accept: "*/*", Authorization: "Bearer " + t },
      body: JSON.stringify(lead),
      signal: AbortSignal.timeout(10e3),
    });
    if (r.status === 401 && i === 0) continue; // токен протух раньше срока
    const txt = await r.text();
    if (!r.ok) throw new Error("lead " + r.status + " " + txt.slice(0, 200));
    const j = JSON.parse(txt);
    if (!(j.id > 0)) throw new Error("lead: id=" + j.id);
    return j.id;
  }
  throw new Error("lead: 401");
}

async function tgSend(text) {
  if (!process.env.TG_TOKEN || !process.env.TG_CHAT) return false;
  for (let i = 0; i < 3; i++) {
    try { return await tgOnce(text); }
    catch (e) { log("tg try " + (i + 1), e.message); if (i === 2) throw e; }
  }
}
async function tgOnce(text) {
  const r = await fetch("https://api.telegram.org/bot" + process.env.TG_TOKEN + "/sendMessage", {
    method: "POST",
    body: new URLSearchParams({ chat_id: process.env.TG_CHAT, text, disable_web_page_preview: "true" }),
    signal: AbortSignal.timeout(20e3),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error("tg " + r.status);
  return true;
}

// --- разбор контакта: телефон или ник в Telegram ---
function contact(raw) {
  const s = cut(raw, 80);
  const nick = s.match(/^(?:@|https?:\/\/t\.me\/|t\.me\/)?([A-Za-z][A-Za-z0-9_]{3,31})$/);
  if (nick && !/^\+?\d/.test(s)) return { phone: "", telegramUsername: "@" + nick[1] };
  let d = s.replace(/\D/g, "");
  if (d.length === 11 && d[0] === "8") d = "7" + d.slice(1);
  if (d.length === 10 && d[0] === "9") d = "7" + d;
  return { phone: d || s, telegramUsername: "" };
}
// "2026-12-20" -> unix-время полудня по Москве
function dayTs(v) {
  const m = String(v || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "";
  return String(Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3], 9) / 1000));
}

// --- защита от флуда: не больше 5 заявок с одного IP за 10 минут ---
const hits = new Map();
function tooMany(ip) {
  const now = Date.now(), a = (hits.get(ip) || []).filter(t => now - t < 600e3);
  a.push(now); hits.set(ip, a);
  if (hits.size > 5000) hits.clear();
  return a.length > 5;
}

function build(d) {
  const partner = d.kind === "partner";
  const c = contact(d.phone);
  const lotKeys = [d.lot, ...String(d.lots || "").split(",")].map(s => cut(s, 10)).filter(k => LOTS[k]);
  const lotInfo = [...new Set(lotKeys)].map(k => LOTS[k]).join("; ");
  const comment = [
    partner && d.role ? "Кто: " + cut(d.role, 60) + (d.company ? " (" + cut(d.company, 120) + ")" : "") : "",
    d.msg ? cut(d.msg, 1500) : "",
    d.land ? "Первая страница: " + cut(d.land, 200) : "",
  ].filter(Boolean).join("\n");
  return {
    clientName: cut(d.name, 120),
    clientType: partner ? "партнёр-агент" : "клиент",
    phone: c.phone,
    telegramUsername: c.telegramUsername,
    lotInfo,
    preferredDate: dayTs(d.day),
    comment,
    utmData: cut(d.src, 500),
    sitePage: cut(d.page, 300),
  };
}

function tgText(d, lead, crm) {
  const partner = d.kind === "partner";
  return ["🏠 " + (partner ? "Запрос партнёра с сайта treyvas.ru" : "Заявка на показ с сайта treyvas.ru"), "",
    partner && d.role ? "Кто: " + cut(d.role, 60) + (d.company ? " (" + cut(d.company, 120) + ")" : "") : "",
    "Имя: " + lead.clientName,
    "Контакт: " + (lead.phone || "") + (lead.telegramUsername ? " " + lead.telegramUsername : ""),
    "Дом: " + (lead.lotInfo || cut(d.house, 80) || "не выбран"),
    d.day ? "Удобный день: " + cut(d.day, 20) : "",
    d.msg ? "Комментарий: " + cut(d.msg, 1500) : "",
    "Источник: " + (lead.utmData || "—"),
    "Страница: " + lead.sitePage,
    crm.ok ? "В базе Point: id " + crm.id : "⚠️ В базу Point НЕ ушла: " + crm.err,
  ].filter(Boolean).join("\n");
}

function send(res, code, obj, origin) {
  const h = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  if (origin) { h["Access-Control-Allow-Origin"] = origin; h["Vary"] = "Origin"; }
  res.writeHead(code, h); res.end(obj ? JSON.stringify(obj) : "");
}

const server = http.createServer(async (req, res) => {
  const origin = ORIGINS.includes(req.headers.origin) ? req.headers.origin : "";
  const path = req.url.split("?")[0];
  if (req.method === "GET" && (path === "/" || path === "/health")) return send(res, 200, { ok: true });
  if (path !== "/lead") return send(res, 404, { ok: false });
  if (req.method === "OPTIONS") {
    if (!origin) return send(res, 403);
    res.writeHead(204, { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "POST",
      "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400", Vary: "Origin" });
    return res.end();
  }
  if (req.method !== "POST") return send(res, 405, { ok: false }, origin);
  if (!origin) return send(res, 403, { ok: false });

  let body = "";
  for await (const ch of req) { body += ch; if (body.length > 20000) return send(res, 413, { ok: false }, origin); }
  let d; try { d = JSON.parse(body); } catch { return send(res, 400, { ok: false }, origin); }

  const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
  // ловушка для ботов: отвечаем «ок», но никуда не отправляем
  if (d.website || (+d.ms > 0 && +d.ms < 3000)) { log("bot", ip); return send(res, 200, { ok: true }, origin); }
  if (tooMany(ip)) { log("flood", ip); return send(res, 429, { ok: false }, origin); }
  if (!cut(d.name) || !cut(d.phone)) return send(res, 400, { ok: false }, origin);

  const lead = build(d);
  const crm = { ok: false };
  try { crm.id = await crmAdd(lead); crm.ok = true; } catch (e) { crm.err = e.message; }
  log("lead", crm.ok ? "crm id " + crm.id : "crm fail: " + crm.err);
  const tgP = tgSend(tgText(d, lead, crm)).then(ok => { log("tg", ok ? "ok" : "выключен"); return ok; })
    .catch(e => { log("tg fail", e.message); return false; });
  if (crm.ok) { send(res, 200, { ok: true }, origin); return; }
  const tg = await tgP;
  if (tg) return send(res, 200, { ok: true }, origin);
  return send(res, 502, { ok: false }, origin);
});

server.listen(PORT, () => log("treyvas lead api on", PORT, "crm", CRM));
