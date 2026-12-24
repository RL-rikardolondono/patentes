// Servidor de Patent-IA — SkyNet Genesis (versión para la venta)
// Varias empresas, usuarios con clave propia, superadministrador, Market de módulos y pagos con el Bold de SkyNet Genesis.
// Los documentos de cada empresa se sirven desde memoria para que Neon pueda dormir entre cambios.
"use strict";
const express = require("express");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { Pool } = require("pg");
require("./motor.js"); const M = globalThis.MotorPI; // motor legal de plazos (el mismo de la pantalla)

const ENV = process.env;
const PUERTO = ENV.PORT || 3000;
const APP_URL = (ENV.APP_URL || "https://patent-ia.skynetgenesis.com").replace(/\/$/, "");
const ORIGENES = (ENV.ORIGENES || ENV.ORIGEN || `${APP_URL},https://patentes.skynetgenesis.com`).split(",").map(s => s.trim()).filter(Boolean);
const SA_CORREO = "superadmin.patent@skynetgenesis.com"; // cada app tiene su propio superadministrador (regla del 29 oct 2026)
const DUENOS = (ENV.DUENO_EMAILS && !/^superadmin@/i.test(ENV.DUENO_EMAILS) ? ENV.DUENO_EMAILS : SA_CORREO).toLowerCase().split(",").map(s => s.trim()).filter(Boolean);
// Los correos personales del dueño viven solo en las variables de Render (ADMIN_SKYNET, DUENO_CORREO), nunca en el código
const ADMIN_SKYNET = (ENV.ADMIN_SKYNET || ENV.DUENO_CORREO || "").toLowerCase().trim();
// Los enlaces de clave de las cuentas del dueño (superadministrador y su empresa) le llegan directo a su correo personal, sin reenvíos
const DUENO_CORREO = (ENV.DUENO_CORREO || "").toLowerCase().trim();
const DUENO_CUENTAS = new Set([...DUENOS, ADMIN_SKYNET, ...(ENV.DUENO_CUENTAS || "").toLowerCase().split(",").map(s => s.trim()).filter(Boolean)].filter(Boolean));
const aDueno = email => !!DUENO_CORREO && DUENO_CUENTAS.has(email) && email !== DUENO_CORREO;
const BREVO_KEY = ENV.BREVO_API_KEY || "";
const REMITENTE = ENV.BREVO_REMITENTE || "patent-ia@skynetgenesis.com";
const LIMITE_CORREOS_DIA = +(ENV.LIMITE_CORREOS_DIA || 100);
const CLAVE_CRON = ENV.CLAVE_CRON || "";
const BOLD_SECRETO = ENV.BOLD_SECRETO || "";
const VERIFICADOR = ENV.BOLD_VERIFICAR || "https://skynetgenesis.com/bold-verificar.php";
const VALOR_MENSUAL = +(ENV.VALOR_MENSUAL || 99000);
const MODO_PRUEBA = ENV.MODO_PRUEBA === "1"; // solo en pruebas locales: devuelve los enlaces de clave en la respuesta
const APP_ID = "patent-ia";
const MODULOS = { grupos: 60000, licencias: 50000, costos: 30000, importar: 25000, vigilancia: 170000, valoracion: 190000 };
const COLECCIONES = new Set(["proyectos", "tramites", "licencias", "movimientos", "bitacora", "archivos", "documentos", "config", "dibujos", "vigilancia", "valoraciones"]);
// Archivos subidos dentro de la app (fotos del prototipo, oficios de la SIC, contratos firmados): guardados en la base, con topes para no llenarla
const ARCH_MAX = +(ENV.ARCH_MAX_MB || 5) * 1048576, ARCH_TOPE = +(ENV.ARCH_TOPE_MB || 60) * 1048576;
const ARCH_TIPOS = new Set(["application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif", "text/plain", "text/csv", "video/mp4", "video/webm"]);
const MAXDOC = 250000;
const ID_OK = /^[A-Za-z0-9_\-.~:@+]{1,200}$/;
const ROLES = ["admin", "investigador", "consulta", "cliente"]; // cliente: persona de una empresa cliente de un despacho; solo ve los proyectos de sus titulares y no cambia nada
const DIAS_PRUEBA = 15; // cuenta gratis: máximo 15 días, sin renovación
const DIA_CIERRE = 5;   // sin mora: si no ha pagado, el día 5 del mes siguiente se cierra
/* IA para empresas: créditos prepagados. Solo pueden comprarlos las empresas que ya compraron algún módulo.
   1 crédito cubre hasta US$ IA_USD_CREDITO de costo real de la API (con el dólar a IA_COP_USD, más alto que el real, como colchón). */
const ANTHROPIC_KEY = ENV.ANTHROPIC_API_KEY || "";
const IA_URL = ENV.IA_URL || "https://api.anthropic.com/v1/messages";
const IA_MODELOS = {
  default: { id: ENV.IA_MODELO_LIGERO || "claude-haiku-5-5", entrada: +(ENV.IA_PRECIO_LIGERO_ENTRADA || 0.10), salida: +(ENV.IA_PRECIO_LIGERO_SALIDA || 0.50), maxSalida: 3000 },
  complex: { id: ENV.IA_MODELO_FUERTE || "claude-sonnet-5-5", entrada: +(ENV.IA_PRECIO_FUERTE_ENTRADA || 2), salida: +(ENV.IA_PRECIO_FUERTE_SALIDA || 10), maxSalida: 4000 }
}; // US$ por millón de tokens
const IA_USD_CREDITO = +(ENV.IA_USD_CREDITO || 0.025);
const IA_TOPE_USD_MES = +(ENV.IA_TOPE_USD_MES || 40); // tope de gasto de toda la plataforma en un mes
const IA_PAQUETES = { ia100: { creditos: 100, valor: 60000 }, ia300: { creditos: 300, valor: 150000 }, ia1000: { creditos: 1000, valor: 400000 } };
const IA_DIAS = 30; // plan mensual de IA: los créditos valen 30 días desde el pago; lo no usado se pierde (no cuesta nada: la API cobra solo lo usado)

const pool = new Pool({
  connectionString: ENV.DATABASE_URL,
  ssl: ENV.DATABASE_URL && !/localhost|127\.0\.0\.1|host=\/tmp/.test(ENV.DATABASE_URL) ? { rejectUnauthorized: true } : false, // Neon tiene certificado válido: se verifica (ECC)
  max: 3, idleTimeoutMillis: 10000, connectionTimeoutMillis: 10000, statement_timeout: 60000, query_timeout: 65000
});
pool.on("error", e => console.error("pg pool:", e.message)); // Neon cierra conexiones inactivas: sin esto el proceso se caía (ECC)
const q = (sql, p) => pool.query(sql, p);
const sha = s => crypto.createHash("sha256").update(String(s)).digest("hex");
const nuevoToken = () => crypto.randomBytes(32).toString("base64url");
const log = (...a) => console.log(new Date().toISOString(), ...a);
let RELOJ_PRUEBA = 0; // solo con MODO_PRUEBA=1 (pruebas locales): días simulados
const hoyCO = () => new Date(Date.now() + RELOJ_PRUEBA - 5 * 3600e3).toISOString().slice(0, 10);
const pad = n => String(n).padStart(2, "0");
function finMes(iso) { const [y, m] = iso.split("-").map(Number); const d = new Date(Date.UTC(y, m, 0)); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; }
function sumarMesFin(iso, n) { const [y, m] = iso.split("-").map(Number); const d = new Date(Date.UTC(y, m - 1 + n + 1, 0)); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; }
const diasEntre = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5);

const MESES_ES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const fechaLarga = iso => { const [y, m, d] = String(iso).split("-").map(Number); return `${d} de ${MESES_ES[m - 1]} de ${y}`; };
const sumarDias = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
/* Créditos de IA vigentes (plan mensual): vencidos valen 0 y no reviven al comprar otro plan */
const lotesIA = (info, hoy) => { const ia = info.ia || {}; const L = Array.isArray(ia.lotes) ? ia.lotes : (ia.vence && ia.creditos ? [{ c: ia.creditos, vence: ia.vence }] : []);
  return L.filter(l => l && l.c > 0 && l.vence >= hoy).sort((a, b) => a.vence.localeCompare(b.vence)); };
const iaVigentes = (info, hoy) => lotesIA(info, hoy).reduce((t, l) => t + l.c, 0);
/* deja en info.ia solo los lotes vigentes y el resumen (creditos = suma, vence = el último vencimiento) */
function guardarLotes(info, L) { info.ia = info.ia || { usados: 0 }; info.ia.lotes = L.filter(l => l.c > 0); info.ia.creditos = info.ia.lotes.reduce((t, l) => t + l.c, 0); info.ia.vence = info.ia.lotes.length ? info.ia.lotes[info.ia.lotes.length - 1].vence : null; }
function tomarIA(info, hoy, n) { const L = lotesIA(info, hoy).map(l => ({ ...l })); let falta = n; for (const l of L) { const t = Math.min(l.c, falta); l.c -= t; falta -= t; if (!falta) break; } guardarLotes(info, L); return n - falta; }
function devolverIA(info, hoy, n) { const L = lotesIA(info, hoy).map(l => ({ ...l })); if (!L.length) return; L[L.length - 1].c += n; guardarLotes(info, L); } // si todos vencieron, no revive nada
/* "Pagado hasta" después de pagar n meses (directiva 19 oct 2026):
   - primer pago (desde la prueba): la prueba no se recorta; el primer día pagado es el siguiente al fin de la prueba (u hoy si ya terminó);
     si ese día cae del 1 al 5, cubre ese mes; si no, el resto de ese mes va gratis y cubre el mes siguiente completo;
   - al día: corre n meses desde "Pagado hasta";
   - atrasado o cerrado: se reconecta desde el mes en que paga, sin cobrar los meses que estuvo cerrado. */
function phTrasPago(info, hoy, n) {
  n = Math.max(1, n || 1);
  if (info.prueba && !info.prueba.terminada && info.prueba.hasta) {
    const ini = hoy > info.prueba.hasta ? hoy : sumarDias(info.prueba.hasta, 1);
    return +ini.slice(8, 10) <= DIA_CIERRE ? sumarMesFin(ini, n - 1) : sumarMesFin(ini, n);
  }
  const ph = info.pagadoHasta || hoy;
  return hoy > ph ? sumarMesFin(hoy, n - 1) : sumarMesFin(ph, n);
}
/* Regla de cobro (todas las apps de SkyNet Genesis): no hay mora.
   - Prueba gratis: 15 días, sin renovación; después, 5 días de aviso rojo y se cierra al terminar el 5.º día.
   - Con mensualidad: "Pagado hasta" es fin de mes; del día 1 al 5 aviso rojo con cuenta regresiva y se cierra al terminar el día 5 (24:00). */
function estadoPago(org, hoy) {
  if (org.interna || org.plataforma) return { estado: "activa", meses: 0 };
  const pr = org.prueba;
  if (pr && !pr.terminada) {
    if (hoy <= pr.hasta) return { estado: "prueba", dias: diasEntre(hoy, pr.hasta) + 1, hasta: pr.hasta, meses: 1 };
    // regla general (18 nov 2026): al terminar la prueba hay 5 días de aviso rojo y se cierra al terminar el día 5
    const cierreP = sumarDias(pr.hasta, DIA_CIERRE);
    if (hoy <= cierreP) return { estado: "pendiente", motivo: "prueba", cierre: cierreP, dias: diasEntre(hoy, cierreP) + 1, hasta: pr.hasta, meses: 1 };
    return { estado: "bloqueada", motivo: "prueba", hasta: pr.hasta, meses: 1 };
  }
  const ph = org.pagadoHasta || hoy;
  if (hoy <= ph) return { estado: "activa", meses: 0, pagadoHasta: ph };
  let meses = 0; while (sumarMesFin(ph, meses) < hoy && meses < 60) meses++;
  meses = Math.max(1, meses);
  const cierre = sumarDias(ph, DIA_CIERRE); // último día con acceso: se cierra al terminar el día 5 (24:00)
  if (hoy > cierre) return { estado: "bloqueada", motivo: "pago", meses, pagadoHasta: ph };
  return { estado: "pendiente", cierre, dias: diasEntre(hoy, cierre) + 1, meses, pagadoHasta: ph };
}

/* ---------- esquema y migración desde la versión de un solo usuario ---------- */
async function preparar() {
  const viejo = await q("select column_name from information_schema.columns where table_name='docs'");
  const cols = viejo.rows.map(r => r.column_name);
  if (cols.length && !cols.includes("org_id")) {
    await q("alter table docs rename to docs_v1");
    log("Migración: tabla docs anterior guardada como docs_v1");
  }
  await q(`create table if not exists orgs(id text primary key, info jsonb not null, creado timestamptz default now(), actualizado timestamptz default now());
  create table if not exists usuarios(id text primary key, org_id text not null, email text unique not null, nombre text not null, rol text not null, activo boolean not null default true, clave_hash text, creado timestamptz default now());
  create table if not exists sesiones(token_hash text primary key, usuario_id text not null, expira timestamptz not null);
  create table if not exists enlaces(token_hash text primary key, email text not null, tipo text not null, expira timestamptz not null, usado boolean default false);
  create table if not exists docs(org_id text not null, col text not null, id text not null, data jsonb not null, actualizado timestamptz not null default now(), primary key(org_id,col,id));
  create table if not exists pagos_bold(pago_id text primary key, org_id text, plan text, valor numeric, resultado jsonb, creado timestamptz default now());
  create table if not exists pagos_claves(clave text primary key, pago_id text, creado timestamptz default now());
  create table if not exists avisos_sa(id serial primary key, texto text not null, creado timestamptz default now(), leido boolean default false);
  create table if not exists contador_correos(dia text primary key, n int not null default 0);
  create table if not exists accesos(usuario_id text primary key, ultimo timestamptz not null default now());
  create table if not exists ia_gasto(mes text primary key, usd numeric not null default 0, llamadas int not null default 0);
  alter table sesiones add column if not exists control text;
  create table if not exists manuales(clave text primary key, pdf bytea not null, actualizado timestamptz not null default now());
  create index if not exists sesiones_u on sesiones(usuario_id);
  alter table usuarios add column if not exists bloqueo_motivo text;
  alter table usuarios add column if not exists titulares jsonb;
  create table if not exists archivos_bin(org_id text not null, id text not null, nombre text not null, tipo text not null, bytes int not null, datos bytea not null, creado timestamptz default now(), primary key(org_id,id));
  create table if not exists correos_hechos(clave text primary key, creado timestamptz default now());
  create index if not exists usuarios_org on usuarios(org_id);
  create index if not exists sesiones_expira on sesiones(expira);
  create index if not exists enlaces_expira on enlaces(expira);
  create index if not exists avisos_no_leidos on avisos_sa(id) where not leido;`);
  // superadministrador propio de Patent-IA: se cambia el correo y se conserva la clave
  if (DUENOS.includes(SA_CORREO)) { const r = await q("update usuarios set email=$1 where email='superadmin@skynetgenesis.com' and org_id='plataforma' and not exists(select 1 from usuarios where email=$1) returning id", [SA_CORREO]); if (r.rowCount) log('Superadministrador cambiado a', SA_CORREO); }
  await q("delete from usuarios where email='superadmin@skynetgenesis.com' and org_id='plataforma' and exists(select 1 from usuarios where email=$1)", [SA_CORREO]);
  // Empresa SkyNet Genesis con los datos de la versión anterior y su mismo usuario y clave
  const ya = await q("select 1 from orgs where id='skynet'");
  if (!ya.rows.length) {
    const info = { nombre: "SkyNet Genesis", pais: "CO", interna: true, pagadoHasta: "2099-12-31", valor: VALOR_MENSUAL, modulos: Object.fromEntries(Object.keys(MODULOS).map(m => [m, true])), compras: [], pagos: [], creado: Date.now() };
    await q("insert into orgs(id,info) values('skynet',$1)", [info]);
    const t = await q("select to_regclass('docs_v1') r, to_regclass('usuario') u");
    if (t.rows[0].r) { const n = await q("insert into docs(org_id,col,id,data,actualizado) select 'skynet',col,id,data,actualizado from docs_v1 on conflict do nothing"); log("Migrados", n.rowCount, "documentos a SkyNet Genesis"); }
    let email = ADMIN_SKYNET, hash = null;
    if (t.rows[0].u) { const u = await q("select email,hash from usuario limit 1"); if (u.rows.length) { email = u.rows[0].email.toLowerCase(); hash = u.rows[0].hash; } }
    if (email) await q("insert into usuarios(id,org_id,email,nombre,rol,clave_hash) values($1,'skynet',$2,$3,'admin',$4) on conflict(email) do nothing", ["u-" + crypto.randomBytes(5).toString("hex"), email, ENV.ADMIN_SKYNET_NOMBRE || "Administrador SkyNet Genesis", hash]);
    log("Empresa SkyNet Genesis lista; administrador", email);
  }
  // El dueño pidió no recibir correos de plazos de su propia empresa (los ve en pantalla); se puede encender en Mi empresa
  await q("insert into docs(org_id,col,id,data) select 'skynet','config','avisos',$1 where exists(select 1 from orgs where id='skynet') on conflict do nothing", [{ correo: false, nota: "Apagado por pedido del dueño" }]);
  // Superadministrador: espacio aparte, sin empresa ni datos de trabajo
  const pl = await q("select 1 from orgs where id='plataforma'");
  if (!pl.rows.length) await q("insert into orgs(id,info) values('plataforma',$1)", [{ nombre: "Administración Patent-IA", plataforma: true, interna: true, pagadoHasta: "2099-12-31", modulos: {} }]);
  const viejos = await q("select id, info from orgs where (info->'ia'->>'creditos')::int > 0 and not (info->'ia' ? 'lotes') and not (info->'ia' ? 'vence')");
  for (const r of viejos.rows) { const info = r.info; info.ia.lotes = [{ c: +info.ia.creditos, vence: sumarDias(hoyCO(), IA_DIAS - 1) }]; info.ia.vence = info.ia.lotes[0].vence; await q("update orgs set info=$1 where id=$2", [info, r.id]); log("Créditos de IA sin vencimiento pasados a lote de 30 días:", r.id); }
  for (const email of DUENOS) await q("insert into usuarios(id,org_id,email,nombre,rol) values($1,'plataforma',$2,'Superadministrador','super') on conflict(email) do nothing", ["u-sa-" + crypto.randomBytes(4).toString("hex"), email]);
}

/* ---------- empresas en memoria ---------- */
const cache = new Map(); // orgId -> {info, cols:{col:Map}, version, usado}
const cargando = new Map();
async function cargar(orgId) {
  const c = cache.get(orgId); if (c) { c.usado = Date.now(); return c; }
  if (cargando.has(orgId)) return cargando.get(orgId);
  const pr = cargarDeBase(orgId).finally(() => cargando.delete(orgId)); cargando.set(orgId, pr); return pr;
}
async function cargarDeBase(orgId) {
  const o = await q("select info from orgs where id=$1", [orgId]); if (!o.rows.length) return null;
  const cols = {}; for (const k of COLECCIONES) cols[k] = new Map();
  const r = await q("select col,id,data from docs where org_id=$1", [orgId]);
  for (const f of r.rows) if (cols[f.col]) cols[f.col].set(f.id, f.data);
  const e = { info: o.rows[0].info, cols, version: Date.now(), usado: Date.now() }; cache.set(orgId, e); return e;
}
const colas = new Map();
function enCola(id, fn) { const prev = colas.get(id) || Promise.resolve(); const sig = prev.then(fn, fn); colas.set(id, sig.catch(() => {})); return sig; }
async function cambiarInfo(orgId, fn) {
  return enCola("info:" + orgId, async () => {
    const e = await cargar(orgId); if (!e) throw Object.assign(new Error("Empresa no encontrada"), { status: 404 });
    const copia = JSON.parse(JSON.stringify(e.info)); const r = await fn(copia);
    await q("update orgs set info=$1, actualizado=now() where id=$2", [copia, orgId]); e.info = copia; e.version = Date.now(); return r;
  });
}

/* ---------- correo (Brevo): solo para crear o recuperar la clave ---------- */
async function cuposUsados() { const { rows } = await q("select n from contador_correos where dia=$1", [hoyCO()]); return rows.length ? rows[0].n : 0; }
async function usarCupo() { const { rows } = await q("insert into contador_correos(dia,n) values($1,1) on conflict(dia) do update set n=contador_correos.n+1 where contador_correos.n < $2 returning n", [hoyCO(), LIMITE_CORREOS_DIA]); return rows.length > 0; }
const escH = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function plantillaCorreo(titulo, cuerpo, boton) {
  return `<!doctype html><html><body style="margin:0;background:#F4F8FB;font-family:Arial,Helvetica,sans-serif;color:#1C2B39"><table width="100%" cellpadding="0" cellspacing="0" style="background:#F4F8FB;padding:24px 12px"><tr><td align="center">
  <table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border:1px solid #DCE5EE;border-radius:12px;overflow:hidden">
  <tr><td style="background:#0B508B;padding:18px 22px;color:#fff;font-size:22px;font-weight:bold">Patent-IA <span style="font-size:12px;font-weight:normal;opacity:.85">· SkyNet Genesis</span></td></tr>
  <tr><td style="padding:22px"><h2 style="margin:0 0 12px;font-size:20px;color:#0B508B">${escH(titulo)}</h2>${cuerpo}
  ${boton ? `<p style="margin:22px 0 6px"><a href="${escH(boton.url)}" style="background:#1866B0;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:bold;display:inline-block">${escH(boton.texto)}</a></p>` : ""}</td></tr>
  <tr><td style="padding:14px 22px;border-top:1px solid #DCE5EE;font-size:12px;color:#5D6B78">Patent-IA es un producto de SkyNet Genesis · soporte@skynetgenesis.com · WhatsApp 304 437 5758</td></tr></table></td></tr></table></body></html>`;
}
async function enviarCorreo(para, nombre, asunto, html) {
  if (!BREVO_KEY) { log("[correo simulado]", para, asunto); return false; }
  if (!await usarCupo()) { log("Cupo diario de correos agotado:", para); return false; }
  try {
    const r = await fetch("https://api.brevo.com/v3/smtp/email", { method: "POST", signal: AbortSignal.timeout(15000), headers: { "api-key": BREVO_KEY, "Content-Type": "application/json", accept: "application/json" },
      body: JSON.stringify({ sender: { name: "Patent-IA · SkyNet Genesis", email: REMITENTE }, to: [{ email: para, name: nombre || para }], subject: asunto, htmlContent: html }) });
    if (!r.ok) { log("Brevo respondió", r.status, await r.text()); return false; }
    return true;
  } catch (e) { log("Error enviando correo", e.message); return false; }
}
async function enviarEnlace(email, tipo, propio) {
  const { rows } = await q("select u.*, o.info from usuarios u join orgs o on o.id=u.org_id where u.email=$1", [email]);
  if (!rows.length || !rows[0].activo) return null;
  const u = rows[0]; const tk = nuevoToken(); const horas = tipo === "invitacion" ? 72 : 1;
  await q("insert into enlaces(token_hash,email,tipo,expira) values($1,$2,$3,now()+($4||' hours')::interval)", [sha(tk), email, tipo, String(horas)]);
  const url = `${APP_URL}/#clave=${tk}&tipo=${tipo}`;
  const destino = aDueno(email) ? DUENO_CORREO : email; // cuentas del dueño: el enlace llega a su Gmail
  const titulo = tipo === "invitacion" ? `Bienvenido a Patent-IA, ${u.nombre.split(" ")[0]}` : "Crear una clave nueva";
  const cuerpo = tipo === "invitacion" ? (propio ? `<p style="margin:0 0 10px">La cuenta de <b>${escH(u.info.nombre)}</b> en Patent-IA quedó creada, con 15 días de prueba gratis. Cree su clave con el botón (el enlace vence en 3 días) y empiece por «Nuevo proyecto»: Patent-IA lo guía paso a paso, busca lo que ya existe en la base mundial de patentes y le arma la solicitud para la SIC.</p>` : "") + (propio ? "" : `<p style="margin:0 0 10px">Lo invitaron a trabajar en <b>${escH(u.info.nombre)}</b> con Patent-IA, la fábrica de patentes de SkyNet Genesis. Cree su clave con el botón (el enlace vence en 3 días).</p><p style="margin:0;font-size:14px;color:#5D6B78">Su usuario es: ${escH(email)}</p>`)
    : `<p style="margin:0 0 10px">Recibimos una solicitud para cambiar su clave de Patent-IA. El enlace vence en una hora.</p><p style="margin:0;font-size:14px;color:#5D6B78">Si usted no lo pidió, ignore este correo: su clave sigue igual.</p>`;
  const nota = destino !== email ? `<p style="margin:0 0 12px;padding:10px 12px;background:#E8F1FA;border-radius:8px">Este enlace es para la cuenta <b>${escH(email)}</b> (${escH(u.org_id === "plataforma" ? "Superadministrador de Patent-IA" : u.info.nombre)}).</p>` : "";
  const salio = await enviarCorreo(destino, u.nombre, titulo + (destino !== email ? ` · ${email}` : ""), plantillaCorreo(titulo, nota + cuerpo, { url, texto: tipo === "invitacion" ? "Crear mi clave" : "Crear clave nueva" }));
  if (MODO_PRUEBA) return url;
  if (!salio) { log("enlace sin enviar", tipo, email); avisarSA(`No salió el correo de ${tipo === "invitacion" ? "bienvenida/invitación" : "cambio de clave"} para ${email}: reenvíelo desde Cuentas y accesos.`); return false; } // ECC: antes se daba por enviado
  return true;
}
async function avisarSA(texto) { await q("insert into avisos_sa(texto) values($1)", [String(texto).slice(0, 400)]).catch(e => log("avisarSA falló", e.message, String(texto).slice(0, 200))); }

/* ---------- aplicación ---------- */
const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use((req, res, next) => {
  const o = req.headers.origin;
  if (o && (ORIGENES.includes(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o))) { res.setHeader("Access-Control-Allow-Origin", o); res.setHeader("Vary", "Origin"); }
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Nombre");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Cache-Control", "no-store"); res.setHeader("Referrer-Policy", "no-referrer");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});
app.post("/api/bold/aplicar", express.raw({ type: "*/*", limit: "50kb" }), (req, res) => aplicarBold(req, res));
app.use("/api/super/manuales", express.json({ limit: "14mb" })); // los manuales en PDF con capturas pesan más
app.use("/api/importar", express.json({ limit: "6mb" })); // ECC: solo el respaldo necesita cuerpos grandes
app.use(express.json({ limit: "400kb" }));

// IP del visitante (ECC): desde dic 2026 el servidor está en Azure detrás de Caddy, que pone la IP real como ÚLTIMO valor de X-Forwarded-For.
// No se confía en CF-Connecting-IP ni en valores que mande el visitante (se podían falsificar para saltar los límites).
const ipDe = req => String(req.ip || (req.socket && req.socket.remoteAddress) || "");
const intentos = new Map();
const bloqueos = new Map(); // ingreso: { n, ultimo, hasta }
setInterval(() => { const lim = Date.now() - 3600e3; for (const [k, v] of bloqueos) if (v.ultimo < lim && (!v.hasta || v.hasta < Date.now())) bloqueos.delete(k); }, 600e3).unref();
function limitar(clave, max, minutos) { const ahora = Date.now(), v = (intentos.get(clave) || []).filter(t => t > ahora - minutos * 60e3); if (v.length >= max) return false; v.push(ahora); intentos.set(clave, v); return true; }
function cuenta(clave, minutos) { const ahora = Date.now(); return (intentos.get(clave) || []).filter(t => t > ahora - minutos * 60e3).length; }
function anotar(clave) { const v = intentos.get(clave) || []; v.push(Date.now()); intentos.set(clave, v); }
setInterval(() => { const lim = Date.now() - 3600e3; for (const [k, v] of intentos) if (!v.some(t => t > lim)) intentos.delete(k); }, 600e3).unref();
const err = (res, status, error, extra) => res.status(status).json({ error, ...(extra || {}) });
const envolver = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(e => { if (e.status) return err(res, e.status, e.message); log("ERROR", req.method, req.path, e.stack || e); err(res, 500, "Ocurrió un error en el servidor. Intente de nuevo."); });
const claveValida = c => typeof c === "string" && c.length >= 10 && c.length <= 100 && /[A-Za-z]/.test(c) && /\d/.test(c);
const MSG_CLAVE = "La clave debe tener mínimo 10 caracteres, con letras y números.";
const ocultarCorreo = e => { const [a, d] = String(e || "").split("@"); return d ? a.slice(0, 2) + "••••••@" + d : ""; };
const emailValido = e => typeof e === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 120;

async function sesion(req, res, next) {
  try {
    const h = req.headers.authorization || ""; const tk = h.startsWith("Bearer ") ? h.slice(7) : "";
    if (!tk) return err(res, 401, "Debe iniciar sesión.");
    const { rows } = await q("select u.*, s.control from sesiones s join usuarios u on u.id=s.usuario_id where s.token_hash=$1 and s.expira>now()", [sha(tk)]);
    if (!rows.length) return err(res, 401, "Su sesión terminó. Vuelva a entrar.");
    const u = rows[0]; if (!u.activo) return err(res, 401, "Su usuario está desactivado.");
    if (u.bloqueo_motivo) return err(res, 401, "Su usuario está bloqueado por SkyNet Genesis. Escríbanos a soporte@skynetgenesis.com.");
    req.tk = sha(tk);
    if (u.control) { // Superadministrador dentro de una empresa, con funciones de administrador (la sesión, no el usuario, lleva el modo)
      if (!(u.rol === "super" && u.org_id === "plataforma")) return err(res, 401, "Sesión no válida.");
      req.u = { ...u, org_id: u.control, rol: "admin", nombre: "Superadministrador (SkyNet Genesis)" }; req.control = true; req.super = false; return next();
    }
    req.u = u; req.super = u.rol === "super" && u.org_id === "plataforma";
    if (limitar("acceso:" + u.id, 1, 10)) {
      q("insert into accesos(usuario_id,ultimo) values($1,now()) on conflict(usuario_id) do update set ultimo=now()", [u.id]).catch(() => {});
      q("update sesiones set expira=now()+interval '30 days' where token_hash=$1", [req.tk]).catch(() => {});
    }
    next();
  } catch (e) { log("ERROR sesion", e); err(res, 500, "Error de sesión."); }
}
const soloSuper = (req, res, next) => req.super ? next() : err(res, 403, "Solo para el superadministrador.");
const soloAdmin = (req, res, next) => req.u.rol === "admin" ? next() : err(res, 403, "Solo el administrador de la empresa puede hacer esto.");
const sinControl = (req, res, next) => req.control ? err(res, 403, "En modo Superadministrador no se paga, no se invitan usuarios, no se cambian claves ni se gasta IA de la empresa.") : next();
// Acceso a los datos de la empresa: lo bloquea el servidor si la empresa está suspendida o en mora desde el día 10
async function empresaActiva(req, res, next) {
  if (req.super) return err(res, 403, "El superadministrador no trabaja dentro de las empresas.");
  const e = await cargar(req.u.org_id); if (!e) return err(res, 404, "Empresa no encontrada.");
  req.org = e;
  if (e.info.suspendida) return err(res, 423, req.u.rol === "admin" ? `Su empresa está suspendida: ${e.info.suspendida.motivo || "comuníquese con SkyNet Genesis"}.` : "El acceso está suspendido. Comuníquese con la administración de su empresa.", { bloqueo: "suspendida" });
  const p = estadoPago(e.info, hoyCO());
  if (p.estado === "bloqueada") return err(res, 402, req.u.rol !== "admin" ? "El acceso está cerrado temporalmente. Comuníquese con la administración de su empresa."
    : p.motivo === "prueba" ? "Terminaron sus 15 días de prueba gratis y los 5 días para pagar. Pague la mensualidad para seguir trabajando: sus datos están guardados." : "El acceso se cerró porque la mensualidad no se pagó a tiempo (se cierra al terminar el día 5). Pague para seguir trabajando: sus datos están guardados.", { bloqueo: "pago", motivo: p.motivo });
  next();
}
const tieneModulo = info => Object.values(info.modulos || {}).some(Boolean);
function vistaOrg(e, u) {
  const i = e.info; const p = estadoPago(i, hoyCO()); const ia = i.ia || {};
  return { id: u.org_id, nombre: i.nombre, modulos: i.modulos || {}, pago: u.rol === "admin" ? p : { estado: p.estado, dias: p.dias, cierre: p.cierre, motivo: p.motivo }, valor: i.valor || VALOR_MENSUAL, interna: !!i.interna,
    pagadoHasta: u.rol === "admin" ? i.pagadoHasta : undefined, suspendida: i.suspendida ? true : false, compras: u.rol === "admin" ? (i.compras || []).slice(-30) : undefined,
    ia: { creditos: iaVigentes(i, hoyCO()), vence: lotesIA(i, hoyCO()).map(l => l.vence).pop() || null, lotes: lotesIA(i, hoyCO()), plan: ia.plan || null, usados: ia.usados || 0, servicio: !!ANTHROPIC_KEY, puedeComprar: tieneModulo(i) },
    quedaHasta: u.rol === "admin" && !i.interna ? phTrasPago(i, hoyCO(), 1) : undefined };
}

if (ENV.MODO_PRUEBA === "1") app.post("/api/prueba/reloj", (req, res) => { RELOJ_PRUEBA = (+req.body.dias || 0) * 864e5; res.json({ hoy: hoyCO() }); });
app.get("/health", (req, res) => { res.setHeader("Access-Control-Allow-Origin", "*"); res.json({ ok: true, app: "Patent-IA" }); }); // pantalla de espera abrir.html
app.get("/api/ping", (req, res) => res.json({ ok: true, app: "Patent-IA", hora: new Date().toISOString() }));
app.get("/api/precios", (req, res) => res.json({ mensual: VALOR_MENSUAL, modulos: MODULOS, ia: IA_PAQUETES, diasPrueba: DIAS_PRUEBA }));

app.post("/api/login", envolver(async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase(), clave = String(req.body.clave || "");
  const ip = ipDe(req), kEm = "ei|" + email + "|" + ip, ahora = Date.now();
  const bl = bloqueos.get(kEm) || { n: 0, ultimo: 0, hasta: 0 };
  const glob = k => { const b = bloqueos.get(k) || { n: 0, ultimo: 0 }; return ahora - b.ultimo > 15 * 60e3 ? 0 : b.n; };
  if (bl.hasta > ahora || glob("ip|" + ip) >= 30 || glob("em|" + email) >= 20) return err(res, 429, 'Por seguridad el ingreso quedó bloqueado 15 minutos. Espere o use "¿Olvidó su clave?".');
  for (const k of ["ip|" + ip, "em|" + email]) { const b = bloqueos.get(k) || { n: 0, ultimo: 0 }; if (ahora - b.ultimo > 15 * 60e3) b.n = 0; b.n++; b.ultimo = ahora; bloqueos.set(k, b); }
  if ((bl.hasta && bl.hasta <= ahora) || ahora - bl.ultimo > 15 * 60e3) { bl.n = 0; bl.hasta = 0; }
  // se cuenta el intento ANTES de comparar la clave (así varias peticiones a la vez no prueban más de 5)
  bl.n++; bl.ultimo = ahora; if (bl.n >= 5) bl.hasta = ahora + 15 * 60e3; bloqueos.set(kEm, bl);
  const { rows } = await q("select * from usuarios where email=$1", [email]);
  const ok = rows.length && rows[0].clave_hash && await bcrypt.compare(clave, rows[0].clave_hash);
  if (!ok) {
    await new Promise(r => setTimeout(r, 400)); const quedan = 5 - bl.n;
    return err(res, quedan > 0 ? 400 : 429, quedan > 0 ? `Correo o clave incorrectos. Le quedan ${quedan} intento(s). Si aún no ha creado su clave, use "¿Olvidó su clave?".` : 'Correo o clave incorrectos. Por seguridad el ingreso quedó bloqueado 15 minutos. Use "¿Olvidó su clave?" si no la recuerda.'); }
  bloqueos.delete(kEm); for (const k of ["ip|" + ip, "em|" + email]) { const b = bloqueos.get(k); if (b) b.n = Math.max(0, b.n - 1); } // un ingreso correcto no cuenta como intento
  if (!rows[0].activo) return err(res, 400, "Este usuario está desactivado. Hable con el administrador de su empresa.");
  if (rows[0].bloqueo_motivo) return err(res, 403, "Este usuario está bloqueado por SkyNet Genesis. Escríbanos a soporte@skynetgenesis.com o al WhatsApp 304 437 5758.");
  const tk = nuevoToken(); await q("insert into sesiones(token_hash,usuario_id,expira) values($1,$2,now()+interval '30 days')", [sha(tk), rows[0].id]);
  await q("delete from sesiones where usuario_id=$1 and token_hash not in (select token_hash from sesiones where usuario_id=$1 order by expira desc limit 10)", [rows[0].id]);
  res.json({ token: tk });
}));
app.post("/api/salir", sesion, envolver(async (req, res) => { await q("delete from sesiones where token_hash=$1", [req.tk]); res.json({ ok: true }); }));
app.post("/api/olvide", envolver(async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  if (!limitar("olvide:" + ipDe(req), 10, 60) || !limitar("olvide:" + email, 3, 60)) return err(res, 429, "Ya enviamos varios enlaces. Espere una hora o revise su correo (y la carpeta de spam).");
  let enlace = null;
  if (emailValido(email)) { const { rows } = await q("select clave_hash from usuarios where email=$1", [email]); if (rows.length) enlace = await enviarEnlace(email, rows[0].clave_hash ? "recuperar" : "invitacion").catch(e => log("enlace", e.message)); }
  res.json({ ok: true, oculto: ocultarCorreo(email), ...(MODO_PRUEBA && typeof enlace === "string" ? { enlace } : {}) });
}));
app.post("/api/restablecer", envolver(async (req, res) => {
  const tk = String(req.body.token || ""), clave = req.body.clave;
  if (!limitar("rest:" + ipDe(req), 10, 15)) return err(res, 429, "Demasiados intentos. Espere unos minutos.");
  if (!claveValida(clave)) return err(res, 400, MSG_CLAVE);
  const { rows } = await q("update enlaces set usado=true where token_hash=$1 and usado=false and expira>now() returning email", [sha(tk)]);
  if (!rows.length) return err(res, 400, 'El enlace venció o ya se usó. Pida uno nuevo con "¿Olvidó su clave?".');
  const u = await q("update usuarios set clave_hash=$1 where email=$2 returning id", [await bcrypt.hash(clave, 10), rows[0].email]);
  if (u.rows.length) await q("delete from sesiones where usuario_id=$1", [u.rows[0].id]);
  res.json({ ok: true, email: rows[0].email });
}));
app.post("/api/clave", sesion, sinControl, envolver(async (req, res) => {
  const { actual, nueva } = req.body;
  if (!limitar("clave:" + req.u.id, 6, 15)) return err(res, 429, "Demasiados intentos. Espere unos minutos.");
  if (!claveValida(nueva)) return err(res, 400, MSG_CLAVE);
  if (!req.u.clave_hash || !await bcrypt.compare(String(actual || ""), req.u.clave_hash)) return err(res, 400, "La clave actual no es correcta.");
  await q("update usuarios set clave_hash=$1 where id=$2", [await bcrypt.hash(nueva, 10), req.u.id]);
  await q("delete from sesiones where usuario_id=$1 and token_hash<>$2", [req.u.id, req.tk]);
  res.json({ ok: true });
}));
// Registro de una empresa nueva: prueba gratis de 15 días, sin renovación; el administrador recibe un correo para crear su clave
const normEmpresa = s => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\b(s\.?\s?a\.?\s?s|s\.?\s?a|ltda|sas|e\.?\s?u)\.?$/g, "").replace(/[^a-z0-9]/g, "");
const REGISTRO_PAUSA = ENV.REGISTRO_PAUSA === "1"; // abierto; poner REGISTRO_PAUSA=1 en Render para pausar
app.post("/api/registro", envolver(async (req, res) => {
  if (REGISTRO_PAUSA) return err(res, 503, "Patent-IA está en actualización: la creación de cuentas nuevas abre de nuevo en pocos días. Escríbanos al WhatsApp 304 437 5758.");
  if (!limitar("registro:" + ipDe(req), 3, 60)) return err(res, 429, "Ya se crearon cuentas desde esta conexión. Intente más tarde o escríbanos.");
  const empresa = String(req.body.empresa || "").trim().slice(0, 100), nombre = String(req.body.nombre || "").trim().slice(0, 80), email = String(req.body.email || "").trim().toLowerCase();
  if (empresa.length < 3 || nombre.length < 3 || !emailValido(email)) return err(res, 400, "Revise los datos: empresa, nombre y correo.");
  const { rows } = await q("select 1 from usuarios where email=$1", [email]);
  if (rows.length) return err(res, 400, 'Ese correo ya tiene cuenta en Patent-IA. Use "¿Olvidó su clave?" si no la recuerda.');
  const n = normEmpresa(empresa);
  if (n.length >= 3) { const ya = await q("select info->>'nombre' nombre from orgs where id not in ('plataforma','skynet')"); if (ya.rows.some(r => normEmpresa(r.nombre) === n)) return err(res, 400, "Esa empresa ya tiene (o tuvo) una cuenta en Patent-IA. La prueba gratis es una sola por empresa y no se renueva: entre con la cuenta existente o escríbanos por WhatsApp."); }
  const orgId = "org-" + crypto.randomBytes(6).toString("hex"), uId = "u-" + crypto.randomBytes(5).toString("hex");
  const hoy = hoyCO(), hasta = sumarDias(hoy, DIAS_PRUEBA - 1);
  const info = { nombre: empresa, pais: "CO", prueba: { desde: hoy, hasta }, pagadoHasta: hasta, valor: VALOR_MENSUAL, modulos: {}, compras: [], pagos: [], ia: { creditos: 0, usados: 0 }, creado: Date.now() };
  const cli = await pool.connect(); // ECC: empresa y administrador juntos (antes un doble envío dejaba la empresa sin usuario)
  try { await cli.query("begin"); await cli.query("insert into orgs(id,info) values($1,$2)", [orgId, info]); await cli.query("insert into usuarios(id,org_id,email,nombre,rol) values($1,$2,$3,$4,'admin')", [uId, orgId, email, nombre]); await cli.query("commit"); }
  catch (e) { await cli.query("rollback").catch(() => {}); if (e.code === "23505") return err(res, 400, 'Ese correo ya tiene cuenta en Patent-IA. Use "¿Olvidó su clave?" si no la recuerda.'); throw e; }
  finally { cli.release(); }
  const enlace = await enviarEnlace(email, "invitacion", true);
  avisarSA(`Nueva empresa en Patent-IA: ${empresa} · ${nombre} · ${email}`);
  res.json({ ok: true, correoEnviado: enlace !== false, ...(MODO_PRUEBA && typeof enlace === "string" ? { enlace } : {}) });
}));

app.get("/api/yo", sesion, envolver(async (req, res) => {
  const base = { usuario: { id: req.u.id, nombre: req.u.nombre, email: req.u.email, rol: req.u.rol, ...(req.u.rol === "cliente" ? { titulares: titularesDe(req.u) } : {}) }, ...(req.control ? { control: true } : {}) };
  if (req.super) { const n = await q("select count(*)::int n from avisos_sa where not leido"); return res.json({ ...base, super: true, avisos: n.rows[0].n, precios: { mensual: VALOR_MENSUAL, modulos: MODULOS, ia: IA_PAQUETES } }); }
  const e = await cargar(req.u.org_id); if (!e) return err(res, 404, "Empresa no encontrada.");
  res.json({ ...base, org: vistaOrg(e, req.u), precios: { mensual: VALOR_MENSUAL, modulos: MODULOS, ia: IA_PAQUETES } });
}));

// Datos de la empresa (desde memoria). Si la versión no cambió, responde corto.
app.get("/api/datos", sesion, envolver(empresaActiva), envolver(async (req, res) => {
  const e = req.org;
  if (String(req.query.v) === String(e.version)) return res.json({ version: e.version, sinCambios: true });
  const datos = {}; for (const c of COLECCIONES) datos[c] = [...e.cols[c]].map(([id, d]) => ({ id, ...d }));
  if (req.u.rol === "cliente") { const ok = proyectosCliente(e, req.u); for (const c of COLECCIONES) datos[c] = c === "proyectos" ? datos[c].filter(p => ok.has(p.id)) : c === "config" ? datos[c].filter(d => d.id === "titulares") : datos[c].filter(d => d.proyectoId && ok.has(d.proyectoId)); }
  res.json({ version: e.version, datos, org: vistaOrg(e, req.u) });
}));
// Titulares de un usuario "cliente" (empresas cliente de un despacho): solo ve los proyectos de esos titulares
const titularesDe = u => Array.isArray(u.titulares) ? u.titulares.map(t => String(t).toLowerCase().trim()).filter(Boolean) : [];
function proyectosCliente(e, u) { const T = new Set(titularesDe(u)); return new Set([...e.cols.proyectos].filter(([, p]) => p.titular && T.has(String(p.titular).toLowerCase().trim())).map(([id]) => id)); }
const FIRMA_OK = /^data:image\/png;base64,[A-Za-z0-9+/=]{100,160000}$/;
function validarDoc(col, data) { // formas que el servidor exige antes de guardar
  if (col === "documentos" && data.firmas !== undefined) {
    if (!Array.isArray(data.firmas) || data.firmas.length > 12) throw Object.assign(new Error("Firmas no válidas."), { status: 400 });
    data.firmas = data.firmas.map(f => { if (!f || !FIRMA_OK.test(String(f.img || ""))) throw Object.assign(new Error("La firma debe ser un dibujo de la pantalla (imagen PNG)."), { status: 400 });
      return { nombre: String(f.nombre || "").slice(0, 80), cargo: String(f.cargo || "").slice(0, 80), doc: String(f.doc || "").slice(0, 30), fecha: String(f.fecha || "").slice(0, 30), img: f.img }; });
  }
  if (col === "dibujos" && data.img !== undefined) { if (!/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]{100,200000}$/.test(String(data.img))) throw Object.assign(new Error("La figura debe ser una imagen JPG o PNG de menos de 150 KB."), { status: 400 }); if (data.numeros !== undefined) data.numeros = (Array.isArray(data.numeros) ? data.numeros : []).map(x => String(x).slice(0, 4)).slice(0, 60); }
  if (col === "proyectos" && data.titular !== undefined) data.titular = String(data.titular || "").slice(0, 120);
  // ECC: los identificadores (también los anidados: grupos, líneas, pendientes) y las figuras se pintan en atributos de la pantalla
  revisarIds(data, 0);
  if (col === "proyectos" && Array.isArray(data.dibujos)) for (const d of data.dibujos) if (d && d.img !== undefined && d.img !== "" && !IMG_OK.test(String(d.img))) throw Object.assign(new Error("La figura debe ser una imagen JPG o PNG."), { status: 400 });
  if (col === "archivos" && data.url !== undefined && data.url !== "" && !/^https:\/\/[^\s"'<>]+$/i.test(String(data.url))) throw Object.assign(new Error("El enlace debe empezar por https://"), { status: 400 });
}
const IMG_OK = /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/;
const ID_ANIDADO = /^[A-Za-z0-9_\-.~:@+]{0,200}$/;
function revisarIds(o, n) {
  if (n > 6 || !o || typeof o !== "object") return;
  if (Array.isArray(o)) { for (const x of o) revisarIds(x, n + 1); return; }
  for (const [k, v] of Object.entries(o)) {
    if ((k === "id" || /Id$/.test(k)) && typeof v === "string" && !ID_ANIDADO.test(v)) throw Object.assign(new Error("Identificador no válido."), { status: 400 });
    if (v && typeof v === "object") revisarIds(v, n + 1);
  }
}
function puedeEscribir(req, res) {
  const { col, id } = req.params;
  if (!COLECCIONES.has(col) || !ID_OK.test(id)) { err(res, 400, "Ruta no válida."); return false; }
  if (req.u.rol === "consulta" || req.u.rol === "cliente") { err(res, 403, "Su usuario es solo de consulta: no puede hacer cambios."); return false; }
  if (col === "bitacora") { // la bitácora del inventor es prueba legal: no se borra ni se reescribe; solo se anula con motivo
    if (req.control) { err(res, 403, "En modo Superadministrador no se escribe en la bitácora del inventor de la empresa."); return false; }
    const existe = req.org.cols.bitacora.has(id);
    if (req.method === "DELETE") { err(res, 403, "La bitácora del inventor es prueba legal: no se borra. Use «Anular» con un motivo."); return false; }
    if (req.method === "PUT" && existe) { err(res, 403, "Una entrada de la bitácora ya guardada no se puede cambiar. Puede anularla con un motivo y escribir una nueva."); return false; }
    if (req.method === "PATCH") { const b = req.body || {}; const ks = Object.keys(b); const mot = String(b.motivo || "").trim();
      if (ks.some(k => !["anulada", "motivo"].includes(k)) || b.anulada !== true || mot.length < 5) { err(res, 400, "Para anular una entrada escriba el motivo (mínimo 5 letras)."); return false; }
      const prev = req.org.cols.bitacora.get(id); if (prev && prev.anulada) { err(res, 400, "Esa entrada ya está anulada."); return false; }
      req.body = { anulada: true, motivoAnulacion: mot.slice(0, 300), anuladaEl: new Date().toISOString(), anuladaPor: req.u.nombre }; }
  }
  const m = req.org.info.modulos || {};
  const necesita = col === "licencias" ? "licencias" : col === "movimientos" ? "costos" : col === "config" && id === "grupos" ? "grupos" : col === "vigilancia" ? "vigilancia" : col === "valoraciones" ? "valoracion" : null;
  if (col === "config" && ["facturacion", "avisos", "titulares"].includes(id) && req.u.rol !== "admin") { err(res, 403, "Solo el administrador de la empresa cambia esta configuración."); return false; }
  if (necesita && !m[necesita]) { err(res, 403, "Esta función es de un módulo que su empresa no ha activado. Actívelo en el Market.", { modulo: necesita }); return false; }
  return true;
}
async function escribir(e, orgId, col, id, data) {
  validarDoc(col, data);
  if (Buffer.byteLength(JSON.stringify(data)) > MAXDOC) throw Object.assign(new Error("El registro pasa del tamaño máximo (250 KB)."), { status: 413 });
  await q("insert into docs(org_id,col,id,data,actualizado) values($1,$2,$3,$4,now()) on conflict(org_id,col,id) do update set data=excluded.data, actualizado=now()", [orgId, col, id, data]);
  e.cols[col].set(id, data); e.version = Date.now();
}
function fusionar(a, b) { const o = { ...a }; for (const k in b) { const v = b[k]; o[k] = v && typeof v === "object" && !Array.isArray(v) && a[k] && typeof a[k] === "object" && !Array.isArray(a[k]) ? fusionar(a[k], v) : v; } return o; }
app.put("/api/doc/:col/:id", sesion, envolver(empresaActiva), envolver(async (req, res) => {
  if (!puedeEscribir(req, res)) return;
  const data = req.body; if (!data || typeof data !== "object" || Array.isArray(data)) return err(res, 400, "Documento no válido.");
  delete data.id;
  if (req.params.col === "bitacora") { // el servidor pone la fecha y el autor reales del registro
    for (const k of ["registradoEl", "registradoPor", "anulada", "motivoAnulacion", "anuladaEl", "anuladaPor"]) delete data[k];
    data.registradoEl = new Date().toISOString(); data.registradoPor = req.u.nombre;
  }
  await enCola("docs:" + req.u.org_id, () => { if (req.params.col === "bitacora" && req.org.cols.bitacora.has(req.params.id)) throw Object.assign(new Error("Esa entrada de la bitácora ya existe y no se puede cambiar."), { status: 403 }); return escribir(req.org, req.u.org_id, req.params.col, req.params.id, data); });
  res.json({ ok: true, version: req.org.version });
}));
app.patch("/api/doc/:col/:id", sesion, envolver(empresaActiva), envolver(async (req, res) => {
  if (!puedeEscribir(req, res)) return;
  const data = req.body; if (!data || typeof data !== "object" || Array.isArray(data)) return err(res, 400, "Cambio no válido.");
  delete data.id;
  await enCola("docs:" + req.u.org_id, async () => {
    const prev = req.org.cols[req.params.col].get(req.params.id);
    if (!prev) throw Object.assign(new Error("El registro ya no existe."), { status: 404 });
    if (req.params.col === "bitacora" && prev.anulada) throw Object.assign(new Error("Esa entrada ya está anulada."), { status: 400 });
    await escribir(req.org, req.u.org_id, req.params.col, req.params.id, fusionar(prev, data));
  });
  res.json({ ok: true, version: req.org.version });
}));
app.delete("/api/doc/:col/:id", sesion, envolver(empresaActiva), envolver(async (req, res) => {
  if (!puedeEscribir(req, res)) return;
  await enCola("docs:" + req.u.org_id, async () => { const prev = req.org.cols[req.params.col].get(req.params.id);
    if (req.params.col === "archivos" && prev && prev.assetId) await q("delete from archivos_bin where org_id=$1 and id=$2", [req.u.org_id, String(prev.assetId)]);
    await q("delete from docs where org_id=$1 and col=$2 and id=$3", [req.u.org_id, req.params.col, req.params.id]); req.org.cols[req.params.col].delete(req.params.id); req.org.version = Date.now(); });
  res.json({ ok: true, version: req.org.version });
}));
// Restaurar un respaldo de la empresa (reemplaza todos sus datos). Solo el administrador.
app.post("/api/importar", sesion, sinControl, envolver(empresaActiva), soloAdmin, envolver(async (req, res) => {
  const b = req.body || {}; const filas = [], omitidos = [];
  // ECC: los archivos subidos dentro de la app se conservan si su contenido sigue guardado; lo que no se pueda restaurar se informa
  const binarios = new Set((await q("select id from archivos_bin where org_id=$1", [req.u.org_id])).rows.map(r => r.id));
  for (const c of COLECCIONES) for (const d of Array.isArray(b[c]) ? b[c] : []) {
    if (!d || typeof d !== "object" || !ID_OK.test(String(d.id || ""))) { omitidos.push({ col: c, id: String(d && d.id || "").slice(0, 40), motivo: "identificador no válido" }); continue; }
    const { id, ...data } = d;
    if (c === "archivos" && data.assetId && !data.url && !binarios.has(String(data.assetId))) { omitidos.push({ col: c, id, motivo: "el archivo ya no está guardado" }); continue; }
    const mods = req.org.info.modulos || {};
    if (c === "bitacora" && !req.org.cols.bitacora.has(String(id))) data.importadoEl = new Date().toISOString(); // lo restaurado queda marcado
    if ((c === "licencias" && !mods.licencias) || (c === "movimientos" && !mods.costos) || (c === "config" && String(id) === "grupos" && !mods.grupos) || (c === "vigilancia" && !mods.vigilancia) || (c === "valoraciones" && !mods.valoracion)) continue;
    try { validarDoc(c, data); } catch (er) { omitidos.push({ col: c, id, motivo: er.message }); continue; }
    if (Buffer.byteLength(JSON.stringify(data)) > MAXDOC) return err(res, 413, `El registro ${c}/${id} pasa de 250 KB.`);
    filas.push([c, String(id), data]);
  }
  const orgId = req.u.org_id;
  await enCola("docs:" + orgId, async () => {
    const cli = await pool.connect();
    try {
      // la bitácora del inventor no se borra al restaurar: se conservan sus entradas y se agregan las del respaldo que falten
      await cli.query("begin"); await cli.query("delete from docs where org_id=$1 and col<>'bitacora'", [orgId]);
      for (const [c, id, data] of filas) await cli.query("insert into docs(org_id,col,id,data) values($1,$2,$3,$4)" + (c === "bitacora" ? " on conflict do nothing" : ""), [orgId, c, id, data]);
      await cli.query("commit");
    } catch (e) { await cli.query("rollback").catch(() => {}); throw e; } finally { cli.release(); }
    cache.delete(orgId);
  });
  if (omitidos.length) log("importar omitidos", orgId, JSON.stringify(omitidos.slice(0, 20)));
  res.json({ ok: true, importados: filas.length, omitidos: omitidos.slice(0, 50), nOmitidos: omitidos.length });
}));

/* ---------- archivos subidos dentro de la app (se guardan en la base con topes por archivo y por empresa) ---------- */
const nombreArchivo = s => String(s || "archivo").replace(/[\u0000-\u001f"\\/]/g, "").slice(0, 120) || "archivo";
app.get("/api/archivos/uso", sesion, envolver(empresaActiva), envolver(async (req, res) => {
  const { rows } = await q("select coalesce(sum(bytes),0)::bigint b, count(*)::int n from archivos_bin where org_id=$1", [req.u.org_id]);
  res.json({ bytes: +rows[0].b, archivos: rows[0].n, tope: ARCH_TOPE, maximo: ARCH_MAX });
}));
app.post("/api/archivo", sesion, sinControl, envolver(empresaActiva), express.raw({ type: () => true, limit: ARCH_MAX + 1024 }), envolver(async (req, res) => {
  if (req.u.rol === "consulta" || req.u.rol === "cliente") return err(res, 403, "Su usuario es solo de consulta: no puede subir archivos.");
  const tipo = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  if (!ARCH_TIPOS.has(tipo)) return err(res, 415, "Ese tipo de archivo no se admite. Súbalo como PDF o imagen.", { code: "unsupported_type" });
  const b = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!b.length) return err(res, 400, "El archivo llegó vacío.");
  if (b.length > ARCH_MAX) return err(res, 413, `El archivo pasa de ${Math.round(ARCH_MAX / 1048576)} MB.`, { code: "too_large" });
  const firmas = { "application/pdf": "%PDF", "image/png": "\x89PNG", "image/jpeg": "\xff\xd8", "image/gif": "GIF8" }; const f = firmas[tipo];
  if (f && b.subarray(0, f.length).toString("latin1") !== f) return err(res, 415, "El contenido del archivo no coincide con su tipo.", { code: "unsupported_type" });
  if (tipo === "image/webp" && b.subarray(8, 12).toString("latin1") !== "WEBP") return err(res, 415, "El contenido del archivo no coincide con su tipo.", { code: "unsupported_type" });
  let nombre = "archivo"; try { nombre = nombreArchivo(decodeURIComponent(String(req.headers["x-nombre"] || "archivo"))); } catch (e) {}
  const id = "f-" + crypto.randomBytes(9).toString("hex");
  const ok = await enCola("arch:" + req.u.org_id, async () => {
    const { rows } = await q("select coalesce(sum(bytes),0)::bigint b from archivos_bin where org_id=$1", [req.u.org_id]);
    if (+rows[0].b + b.length > ARCH_TOPE) return false;
    await q("insert into archivos_bin(org_id,id,nombre,tipo,bytes,datos) values($1,$2,$3,$4,$5,$6)", [req.u.org_id, id, nombre, tipo, b.length, b]); return true;
  });
  if (!ok) return err(res, 413, `Su empresa llegó al espacio de archivos (${Math.round(ARCH_TOPE / 1048576)} MB). Quite archivos viejos o guarde los grandes en Google Drive y pegue el enlace.`, { code: "quota_exceeded" });
  res.json({ id, contentType: tipo, sizeBytes: b.length });
}));
app.get("/api/archivo/:id", sesion, envolver(empresaActiva), envolver(async (req, res) => {
  const id = String(req.params.id);
  if (req.u.rol === "cliente") { const ok = proyectosCliente(req.org, req.u); const a = [...req.org.cols.archivos.values()].find(x => x.assetId === id); if (!a || !ok.has(a.proyectoId)) return err(res, 404, "Archivo no encontrado."); }
  const { rows } = await q("select nombre,tipo,datos from archivos_bin where org_id=$1 and id=$2", [req.u.org_id, id]);
  if (!rows.length) return err(res, 404, "Archivo no encontrado.");
  res.setHeader("Content-Type", rows[0].tipo); res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; img-src data:; media-src 'self'");
  res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(rows[0].nombre)}`); res.send(rows[0].datos);
}));
app.delete("/api/archivo/:id", sesion, envolver(empresaActiva), envolver(async (req, res) => {
  if (req.u.rol === "consulta" || req.u.rol === "cliente") return err(res, 403, "Su usuario es solo de consulta.");
  const usado = [...req.org.cols.archivos.values()].some(x => x.assetId === req.params.id);
  if (usado) return err(res, 409, "Primero quite el archivo de la lista del proyecto.");
  await q("delete from archivos_bin where org_id=$1 and id=$2", [req.u.org_id, String(req.params.id)]); res.json({ ok: true });
}));

/* ---------- usuarios de la empresa (el administrador los maneja; usuarios ilimitados) ---------- */
app.get("/api/usuarios", sesion, envolver(empresaActiva), soloAdmin, envolver(async (req, res) => {
  const { rows } = await q("select u.id,u.nombre,u.email,u.rol,u.activo,u.titulares,(u.clave_hash is not null) tiene_clave,a.ultimo from usuarios u left join accesos a on a.usuario_id=u.id where u.org_id=$1 order by u.creado", [req.u.org_id]);
  res.json({ usuarios: rows });
}));
const limpiarTitulares = t => [...new Set((Array.isArray(t) ? t : []).map(x => String(x || "").trim().slice(0, 120)).filter(Boolean))].slice(0, 30);
app.post("/api/usuarios", sesion, sinControl, envolver(empresaActiva), soloAdmin, envolver(async (req, res) => {
  const nombre = String(req.body.nombre || "").trim().slice(0, 80), email = String(req.body.email || "").trim().toLowerCase(), rol = ROLES.includes(req.body.rol) ? req.body.rol : "investigador";
  if (nombre.length < 3 || !emailValido(email)) return err(res, 400, "Escriba el nombre y un correo válido.");
  if (!limitar("invitar:" + req.u.org_id, 30, 60)) return err(res, 429, "Ya invitó a muchas personas seguidas. Espere un momento.");
  const ya = await q("select 1 from usuarios where email=$1", [email]); if (ya.rows.length) return err(res, 400, "Ese correo ya tiene cuenta en Patent-IA (quizás en otra empresa).");
  const id = "u-" + crypto.randomBytes(5).toString("hex");
  const tit = rol === "cliente" ? limpiarTitulares(req.body.titulares) : null;
  if (rol === "cliente" && !tit.length) return err(res, 400, "Elija el titular (empresa cliente) cuyos proyectos verá esta persona.");
  await q("insert into usuarios(id,org_id,email,nombre,rol,titulares) values($1,$2,$3,$4,$5,$6)", [id, req.u.org_id, email, nombre, rol, tit ? JSON.stringify(tit) : null]);
  const enlace = await enviarEnlace(email, "invitacion");
  res.json({ ok: true, id, correoEnviado: enlace !== false, ...(MODO_PRUEBA && typeof enlace === "string" ? { enlace } : {}) });
}));
app.patch("/api/usuarios/:id", sesion, sinControl, envolver(empresaActiva), soloAdmin, envolver(async (req, res) => {
  const { rows } = await q("select * from usuarios where id=$1 and org_id=$2", [req.params.id, req.u.org_id]); if (!rows.length) return err(res, 404, "Usuario no encontrado.");
  const u = rows[0]; const rol = req.body.rol !== undefined ? (ROLES.includes(req.body.rol) ? req.body.rol : u.rol) : u.rol;
  const activo = req.body.activo !== undefined ? !!req.body.activo : u.activo; const nombre = req.body.nombre ? String(req.body.nombre).trim().slice(0, 80) : u.nombre;
  if (u.rol === "admin" && (rol !== "admin" || !activo)) { const n = await q("select count(*)::int n from usuarios where org_id=$1 and rol='admin' and activo and id<>$2", [req.u.org_id, u.id]); if (!n.rows[0].n) return err(res, 400, "La empresa debe tener al menos un administrador activo."); }
  const tit = rol === "cliente" ? (req.body.titulares !== undefined ? limpiarTitulares(req.body.titulares) : titularesDe(u)) : null;
  if (rol === "cliente" && !tit.length) return err(res, 400, "Elija el titular (empresa cliente) cuyos proyectos verá esta persona.");
  if (u.id === req.u.id && rol !== u.rol) return err(res, 400, "No puede cambiar su propio perfil.");
  await q("update usuarios set rol=$1, activo=$2, nombre=$3, titulares=$4 where id=$5", [rol, activo, nombre, tit ? JSON.stringify(tit) : null, u.id]);
  if (!activo || rol !== u.rol || req.body.titulares !== undefined) await q("delete from sesiones where usuario_id=$1", [u.id]);
  res.json({ ok: true });
}));
app.post("/api/usuarios/:id/reenviar", sesion, sinControl, envolver(empresaActiva), soloAdmin, envolver(async (req, res) => {
  const { rows } = await q("select email,clave_hash from usuarios where id=$1 and org_id=$2", [req.params.id, req.u.org_id]); if (!rows.length) return err(res, 404, "Usuario no encontrado.");
  if (!limitar("reenviar:" + req.params.id, 3, 60)) return err(res, 429, "Ya se reenvió varias veces. Espere una hora.");
  const enlace = await enviarEnlace(rows[0].email, rows[0].clave_hash ? "recuperar" : "invitacion");
  res.json({ ok: true, correoEnviado: enlace !== false, ...(MODO_PRUEBA && typeof enlace === "string" ? { enlace } : {}) });
}));

/* ---------- pagos con el Bold de SkyNet Genesis ---------- */
function interpretarPlan(plan) {
  const p = String(plan || "");
  if (p === `${APP_ID}:mensual`) return { mensual: true, modulos: [] };
  const ia = /^patent-ia:(ia\d+)$/.exec(p); if (ia && IA_PAQUETES[ia[1]]) return { mensual: false, modulos: [], ia: ia[1] };
  let m = /^patent-ia:mod-([a-z]+)$/.exec(p); if (m && MODULOS[m[1]]) return { mensual: false, modulos: [m[1]] };
  m = /^patent-ia:paq((?:_[a-z0-9-]+){1,12})$/.exec(p);
  if (m) { const partes = [...new Set(m[1].split("_").filter(Boolean))]; if (partes.some(x => x !== "mensual" && !IA_PAQUETES[x] && !(x.startsWith("mod-") && MODULOS[x.slice(4)]))) return null;
    const ias = partes.filter(x => IA_PAQUETES[x]); if (ias.length > 1) return null;
    return { mensual: partes.includes("mensual"), modulos: partes.filter(x => x.startsWith("mod-")).map(x => x.slice(4)), ia: ias[0] || null }; }
  return null;
}
async function reservarClaves(claves, pagoId) {
  const cli = await pool.connect();
  try { await cli.query("begin"); for (const k of claves) { const r = await cli.query("insert into pagos_claves(clave,pago_id) values($1,$2) on conflict do nothing returning clave", [k, pagoId]); if (!r.rows.length) { await cli.query("rollback"); return false; } } await cli.query("commit"); return true; }
  catch (e) { await cli.query("rollback").catch(() => {}); throw e; } finally { cli.release(); }
}
async function aplicarPago(d, forzar) {
  const plan = String(d.plan || ""), pagoId = String(d.pago_id || d.pagoId || "").slice(0, 80), ref = String(d.referencia || "").slice(0, 100), orgId = String(d.empresa || "").split("~")[0];
  if (!pagoId && !ref) return { ok: false, error: "pago" };
  const claves = [...new Set([pagoId && "pago:" + pagoId, ref && "ref:" + ref].filter(Boolean))];
  if (plan === `${APP_ID}:prueba`) { if (await reservarClaves(claves, pagoId || ref)) { await q("insert into pagos_bold(pago_id,org_id,plan,valor,resultado) values($1,$2,$3,$4,$5) on conflict do nothing", [pagoId || ref, orgId, plan, +d.valor || 0, { prueba: true }]); avisarSA(`Pago de prueba con Bold recibido: $${Number(d.valor || 0).toLocaleString("es-CO")} (pago ${pagoId || ref}). La conexión con Bold funciona.`); } return { ok: true }; }
  const pq = interpretarPlan(plan); if (!pq) return { ok: false, error: "plan" };
  if (!orgId || orgId === "plataforma") return { ok: false, error: "empresa" };
  const e = await cargar(orgId); if (!e) return { ok: false, error: "empresa" };
  // ECC: las claves del pago, el cambio de la empresa y el registro del pago van en UNA sola transacción:
  // un mismo pago nunca se aplica dos veces y, si algo falla a mitad, no queda «visto» sin aplicar
  const meses = 1, valor = +d.valor || 0; // solo pago mes a mes (sin pagos anuales ni de varios meses)
  const esperado = (pq.mensual ? (e.info.valor || VALOR_MENSUAL) : 0) + pq.modulos.reduce((s, m) => s + MODULOS[m], 0) + (pq.ia ? IA_PAQUETES[pq.ia].valor : 0);
  let resultado, repetido = false;
  await enCola("info:" + orgId, async () => {
    const cli = await pool.connect();
    try {
      await cli.query("begin");
      for (const k of claves) { const r = await cli.query("insert into pagos_claves(clave,pago_id) values($1,$2) on conflict do nothing returning clave", [k, pagoId || ref]); if (!r.rows.length) { repetido = true; await cli.query("rollback"); return; } }
      const o = await cli.query("select info from orgs where id=$1 for update", [orgId]); if (!o.rows.length) throw Object.assign(new Error("Empresa no encontrada"), { status: 404 });
      const info = o.rows[0].info;
      const reg = { pagoId: pagoId || ref, plan, valor, meses, fecha: new Date().toISOString(), referencia: ref, medio: "Bold" };
      if (!forzar && valor + 1 < esperado) { reg.paraRevisar = true; (info.pagos = info.pagos || []).push(reg); resultado = { paraRevisar: true }; }
      const hoyP = hoyCO();
      if (!resultado && pq.mensual) {
        info.pagadoHasta = phTrasPago(info, hoyP, 1);
        if (info.prueba && !info.prueba.terminada) { info.prueba.terminada = true; info.prueba.pagada = hoyP; }
        reg.pagadoHasta = info.pagadoHasta;
      }
      if (!resultado && pq.ia) { const pk = IA_PAQUETES[pq.ia]; info.ia = info.ia || { creditos: 0, usados: 0 };
        const L = lotesIA(info, hoyP); L.push({ c: pk.creditos, vence: sumarDias(hoyP, IA_DIAS - 1) }); guardarLotes(info, L); info.ia.plan = pq.ia; reg.iaVence = sumarDias(hoyP, IA_DIAS - 1); (info.ia.compras = info.ia.compras || []).push({ paquete: pq.ia, creditos: pk.creditos, pagoId: reg.pagoId, fecha: reg.fecha }); if (!tieneModulo(info)) reg.iaSinModulo = true; reg.creditosIA = pk.creditos; }
      if (!resultado) for (const m of pq.modulos) { info.modulos = info.modulos || {}; if (info.modulos[m]) reg.yaActivo = (reg.yaActivo || []).concat(m); info.modulos[m] = true; (info.compras = info.compras || []).push({ modulo: m, pagoId: reg.pagoId, fecha: reg.fecha, valor: MODULOS[m] }); }
      if (!resultado) {
        reg.factura = { estado: "pendiente", desde: new Date().toISOString() }; // la factura electrónica queda pendiente en la misma transacción
        (info.pagos = info.pagos || []).push(reg); if (info.pagos.length > 200) info.pagos = info.pagos.slice(-200);
        resultado = { aplicado: true, pagadoHasta: info.pagadoHasta, modulos: pq.modulos, ...(pq.ia ? { creditosIA: IA_PAQUETES[pq.ia].creditos, iaVence: reg.iaVence } : {}) };
      }
      await cli.query("update orgs set info=$1, actualizado=now() where id=$2", [info, orgId]);
      await cli.query("insert into pagos_bold(pago_id,org_id,plan,valor,resultado) values($1,$2,$3,$4,$5) on conflict do nothing", [pagoId || ref, orgId, plan, valor, resultado]);
      await cli.query("commit");
      const ce = cache.get(orgId); if (ce) { ce.info = info; ce.version = Date.now(); }
    } catch (er) { await cli.query("rollback").catch(() => {}); resultado = null; throw er; } finally { cli.release(); }
  });
  if (repetido) return { ok: true, repetido: true };
  if (resultado.aplicado) enviarRecibo(orgId, { pagoId: pagoId || ref, plan, valor, pq, resultado }).catch(er => log("recibo", er.message));
  avisarSA(resultado.paraRevisar ? `Pago Bold para revisar en ${e.info.nombre}: $${valor.toLocaleString("es-CO")} no cubre ${plan}.` : `Pago Bold de ${e.info.nombre}: ${plan} por $${valor.toLocaleString("es-CO")}.`);
  log("Pago Bold", orgId, pagoId || ref, JSON.stringify(resultado));
  return { ok: true, ...resultado };
}
// Recibo por correo al administrador y factura electrónica pendiente para el superadministrador
const NOMBRES_MOD = { grupos: "Grupos de investigación", licencias: "Licencias y ventas", plantillas: "Plantillas de redacción", costos: "Costos e ingresos", importar: "Importar desde Excel", vigilancia: "Vigilancia tecnológica", valoracion: "Valoración de patentes" };
const pesos = n => "$" + Number(n || 0).toLocaleString("es-CO");
function conceptosPago(info, pq) { const L = [];
  if (pq.mensual) L.push(["Mensualidad de Patent-IA (usuarios ilimitados)", info.valor || VALOR_MENSUAL]);
  for (const m of pq.modulos) L.push([`Módulo ${NOMBRES_MOD[m] || m} (pago único)`, MODULOS[m]]);
  if (pq.ia) L.push([`Plan mensual de ${IA_PAQUETES[pq.ia].creditos} créditos de IA (vencen a los 30 días)`, IA_PAQUETES[pq.ia].valor]); return L; }
async function enviarRecibo(orgId, { pagoId, valor, pq, resultado }) {
  const e = await cargar(orgId); if (!e) return;
  const fac = e.cols.config.get("facturacion") || null; const L = conceptosPago(e.info, pq);
  avisarSA(`Factura electrónica por emitir: ${e.info.nombre}${fac && fac.nit ? ` (NIT ${fac.nit})` : " (sin datos de facturación)"} · ${pesos(valor)} · pago ${pagoId}.`);
  const ad = await q("select email,nombre from usuarios where org_id=$1 and rol='admin' and activo and bloqueo_motivo is null", [orgId]);
  const filas = L.map(([c, v]) => `<tr><td style="padding:6px 0;border-bottom:1px solid #DCE5EE">${escH(c)}</td><td style="padding:6px 0;border-bottom:1px solid #DCE5EE;text-align:right">${pesos(v)}</td></tr>`).join("");
  const cuerpo = `<p style="margin:0 0 10px">Recibimos el pago de <b>${escH(e.info.nombre)}</b>. Gracias.</p>
  <table width="100%" cellpadding="0" cellspacing="0" style="font-size:14px">${filas}<tr><td style="padding:8px 0;font-weight:bold">Total pagado</td><td style="padding:8px 0;text-align:right;font-weight:bold">${pesos(valor)}</td></tr></table>
  <p style="margin:12px 0 0;font-size:14px">Fecha: ${escH(fechaLarga(hoyCO()))} · Medio: Bold · Pago: ${escH(pagoId)}${resultado.pagadoHasta ? `<br>Su empresa queda al día hasta el <b>${escH(fechaLarga(resultado.pagadoHasta))}</b>.` : ""}${resultado.iaVence ? `<br>Créditos de IA disponibles hasta el ${escH(fechaLarga(resultado.iaVence))}.` : ""}</p>
  <p style="margin:12px 0 0;font-size:13px;color:#5D6B78">${fac && fac.nit ? "La factura electrónica le llegará al correo de facturación que registró." : "Para recibir la factura electrónica, el administrador debe llenar los datos de facturación en Mi empresa."}</p>`;
  for (const a of ad.rows) await enviarCorreo(a.email, a.nombre, `Recibo de pago · ${e.info.nombre}`, plantillaCorreo("Recibo de pago", cuerpo, { url: APP_URL, texto: "Entrar a Patent-IA" }));
}
// Consulta al verificador central de skynetgenesis.com (no necesita secretos): solo aplica lo que el central confirma
async function verificarCentral(params) {
  const u = `${VERIFICADOR}?${new URLSearchParams({ ...params, app: APP_ID })}`;
  const r = await fetch(u, { headers: { "User-Agent": "SkyNetGenesis-PatentIA/1.0", Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
  const j = await r.json().catch(() => ({}));
  if (!j || !j.ok) return null;
  const o = j.orden || j.pedido || j.pago || j;
  const v = { plan: o.plan, empresa: o.empresa, meses: o.meses, valor: o.valor ?? o.monto ?? o.amount, pago_id: o.pago_id || o.pagoId || "", referencia: o.referencia || o.orderId || o.order_id || params.ref || "" };
  if (!v.plan || !v.empresa || v.valor == null || (!v.pago_id && !v.referencia)) return null;
  return v;
}
async function aplicarBold(req, res) {
  try {
    const cuerpo = req.body instanceof Buffer ? req.body : Buffer.from("");
    let d; try { d = JSON.parse(cuerpo.toString("utf8")); } catch { return res.status(400).json({ ok: false }); }
    const firma = String(req.headers["x-skynet-firma"] || "");
    if (BOLD_SECRETO) { // con secreto configurado, la firma es obligatoria
      const esperada = crypto.createHmac("sha256", BOLD_SECRETO).update(cuerpo).digest("hex");
      if (firma.length !== esperada.length || !crypto.timingSafeEqual(Buffer.from(firma), Buffer.from(esperada))) { log("Pago Bold con firma inválida"); return res.status(401).json({ ok: false }); }
    } else { // sin secreto: solo se aplica lo que confirma el verificador central, con sus propios datos
      if (!limitar("bold:" + ipDe(req), 30, 10)) return res.status(429).json({ ok: false });
      const v = await verificarCentral({ pago: String(d.pago_id || d.pagoId || "") }).catch(() => null);
      if (!v) { log("Pago Bold no confirmado por el verificador", d.pago_id); return res.status(401).json({ ok: false }); }
      d = v;
    }
    if (!String(d.plan || "").startsWith(APP_ID + ":")) return res.status(400).json({ ok: false, error: "plan" });
    const r = await aplicarPago(d);
    res.status(r.ok ? 200 : 400).json(r.ok ? { ok: true } : r);
  } catch (e) { log("pago Bold", e.message); res.status(500).json({ ok: false }); }
}
// Al volver de Bold: respaldo por si el aviso de Bold tarda o no llega
app.post("/api/bold/volver", sesion, sinControl, envolver(async (req, res) => {
  const ref = String(req.body.ref || "").slice(0, 100); if (!ref) return err(res, 400, "Falta la referencia.");
  if (!limitar("volver:" + req.u.org_id, 10, 10)) return res.json({ ok: false });
  const v = await verificarCentral({ ref }).catch(() => null);
  if (!v) return res.json({ ok: false, pendiente: true });
  if (String(v.empresa || "").split("~")[0] !== req.u.org_id) return res.json({ ok: false });
  const r = await aplicarPago(v); res.json(r);
}));

/* ---------- IA para empresas (créditos prepagados; el costo real nunca supera lo cobrado) ---------- */
const mesCO = () => hoyCO().slice(0, 7);
const sinTilde = t => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const RAICES_TEMA = ["protej", "patent", "invent", "invenc", "modelo de utilidad", "diseno", "marca", "software", "registr", "dnda", "derecho de autor", "licenc", "regalia", "contrat", "cesion", "confidencial", "secreto", "producto", "prototip", "innova", "reivindic", "solicitud", "radic", "novedad", "estado del arte", "antecedent", "nivel inventivo", "aplicacion industrial", "fabric", "material", "pieza", "mecanism", "funcion", "mercado", "vender", "venta", "precio", "costo", "tasa", "comprador", "empresa", "inversion", "grupo", "minciencias", "gruplac", "cvlac", "articulo", "investig", "proyecto", "dibujo", "plano", "figura", "protec", "propiedad", "tecnolog", "tecnic", "ingenier", "prueba", "ensayo", "proceso", "metodo", "dispositivo", "sistema", "aparato", "aplicacion", "plazo", "examen", "oposicion", "anualidad", "pct", "internacional", "decision 486", "ompi", "wipo", "cpc", "claim"];
// Pregunta del tema: contiene una raíz de propiedad intelectual o comparte una palabra (5+ letras) con los datos del proyecto
function temaPatentes(pregunta, contexto) {
  const p = sinTilde(pregunta); const pal = p.match(/[a-z0-9]+/g) || [];
  // raíces al comienzo de una palabra (así "pieza" no coincide con "empieza" ni "venta" con "ventana")
  if (RAICES_TEMA.some(r => r.includes(" ") ? p.includes(r) : pal.some(w => w.startsWith(r) && !(r === "venta" && w.startsWith("ventan")))) || /\b(sic|nda|app|idea|ideas|pi)\b/.test(p)) return true;
  const resto = new Set(sinTilde(contexto).match(/[a-z0-9]{5,}/g) || []); // solo los datos del proyecto (sin las instrucciones fijas)
  return (p.match(/[a-z0-9]{5,}/g) || []).some(w => resto.has(w));
}
const SISTEMA_IA = "Trabajas dentro de Patent-IA (SkyNet Genesis), una aplicación para crear, proteger y licenciar inventos, diseños, software y otras creaciones en Colombia. Responde solo sobre propiedad intelectual, innovación, investigación y el proyecto que te muestran; si piden otra cosa, dilo con amabilidad y vuelve al tema. Español latinoamericano neutro.";

/* ===== v5: búsqueda de antecedentes en la base mundial de patentes (EPO Open Patent Services, servicio oficial y gratuito) ===== */
const OPS_KEY = ENV.EPO_OPS_KEY || "", OPS_SECRETO = ENV.EPO_OPS_SECRET || "";
const OPS_URL = (ENV.OPS_URL || "https://ops.epo.org/3.2").replace(/\/$/, "");
let opsTok = { t: "", hasta: 0 };
async function tokenOPS(forzar) {
  if (!forzar && opsTok.t && Date.now() < opsTok.hasta - 60000) return opsTok.t;
  const r = await fetch(OPS_URL + "/auth/accesstoken", { method: "POST", signal: AbortSignal.timeout(20000),
    headers: { Authorization: "Basic " + Buffer.from(OPS_KEY + ":" + OPS_SECRETO).toString("base64"), "Content-Type": "application/x-www-form-urlencoded" }, body: "grant_type=client_credentials" });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw Object.assign(new Error("ops auth " + r.status), { ops: r.status });
  opsTok = { t: j.access_token, hasta: Date.now() + (parseInt(j.expires_in, 10) || 1200) * 1000 }; return opsTok.t;
}
const listaOPS = v => v == null ? [] : Array.isArray(v) ? v : [v];
const txtOPS = v => v == null ? "" : typeof v === "string" || typeof v === "number" ? String(v) : Array.isArray(v) ? v.map(txtOPS).join(" ") : typeof v === "object" ? (v.$ != null ? String(v.$) : Object.entries(v).filter(([k]) => !k.startsWith("@")).map(([, x]) => txtOPS(x)).join(" ")) : "";
const porIdiomaOPS = (L, pref) => { L = listaOPS(L); return L.find(x => x && x["@lang"] === pref) || L[0]; };
function parsearOPS(j) {
  let total = 0; const docs = [];
  (function walk(o) { if (!o || typeof o !== "object") return; if (Array.isArray(o)) return o.forEach(walk);
    if (o["@total-result-count"] != null) total = +o["@total-result-count"] || total;
    for (const [k, v] of Object.entries(o)) { if (k === "exchange-document") listaOPS(v).forEach(d => docs.push(d)); else walk(v); } })(j);
  const vistos = new Set();
  return { total, docs: docs.map(d => { const b = d["bibliographic-data"] || {};
    const numero = `${d["@country"] || ""}${d["@doc-number"] || ""}${d["@kind"] || ""}`;
    const ids = listaOPS((b["publication-reference"] || {})["document-id"]); const f = txtOPS((ids.find(x => x && x.date) || {}).date).trim();
    const titulos = listaOPS(b["invention-title"]);
    const aps = listaOPS(((b.parties || {}).applicants || {}).applicant).filter(Boolean); const apsO = aps.filter(a => a["@data-format"] === "original");
    const latino = a => /^[\x00-\x7F\u00C0-\u024F\s.,;&()'’-]+$/.test(txtOPS((a["applicant-name"] || {}).name)); const apsL = apsO.filter(latino);
    const solic = [...new Set((apsL.length ? apsL : aps.filter(a => a["@data-format"] !== "original" && latino(a)).length ? aps.filter(a => a["@data-format"] !== "original" && latino(a)) : apsO.length ? apsO : aps).map(a => txtOPS((a["applicant-name"] || {}).name).replace(/\s*\[[A-Z]{2}\]\s*$/, "").replace(/\s+/g, " ").trim()).filter(Boolean))].slice(0, 3);
    const cpc = [...new Set(listaOPS((b["patent-classifications"] || {})["patent-classification"]).map(c => { const x = k => txtOPS(c && c[k]).trim(); const base = x("section") + x("class") + x("subclass"); return base.length >= 4 ? base + (x("main-group") ? x("main-group") + "/" + x("subgroup") : "") : ""; }).filter(Boolean))].slice(0, 3);
    return { numero, titulo: txtOPS(porIdiomaOPS(titulos, "en")).replace(/\s+/g, " ").trim().slice(0, 300), tituloEs: txtOPS(titulos.find(x => x && x["@lang"] === "es")).trim().slice(0, 300),
      solicitante: solic.join("; ").slice(0, 200), fecha: /^\d{8}$/.test(f) ? `${f.slice(0, 4)}-${f.slice(4, 6)}-${f.slice(6)}` : "",
      resumen: txtOPS(porIdiomaOPS(d.abstract, "en")).replace(/\s+/g, " ").trim().slice(0, 1500), cpc,
      enlace: "https://worldwide.espacenet.com/patent/search?q=pn%3D" + encodeURIComponent(numero) };
  }).filter(x => x.numero && !vistos.has(x.numero) && vistos.add(x.numero)) };
}
const terminoOPS = t => String(t || "").toLowerCase().replace(/[^a-z0-9 \-*]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
function consultaOPS(grupos, cpc) {
  const G = listaOPS(grupos).slice(0, 5).map(g => String(Array.isArray(g) ? g.join(",") : g || "").split(/[,;]/).map(terminoOPS).filter(t => t.length > 1).slice(0, 4)).filter(g => g.length);
  if (!G.length) return "";
  return G.map(g => "(" + g.map(t => t.includes(" ") ? `ta all "${t}"` : `ta=${t}`).join(" OR ") + ")").join(" AND ") + (cpc ? ` AND cpc=${cpc}` : "");
}
app.post("/api/antecedentes/buscar", sesion, envolver(empresaActiva), envolver(async (req, res) => {
  if (!OPS_KEY || !OPS_SECRETO) return err(res, 503, "La búsqueda automática aún no está activada en el servidor. Mientras tanto use «Abrir en Espacenet»: la búsqueda ya va armada.", { code: "sin_ops" });
  if (!limitar("ops:" + req.u.org_id, 40, 60) || !limitar("opsd:" + req.u.org_id, 300, 60 * 24)) return err(res, 429, "Muchas búsquedas seguidas. Espere unos minutos.", { code: "rate_limited" });
  const cpc = String(req.body.cpc || "").toUpperCase().replace(/\s+/g, ""); if (cpc && !/^[A-H]\d{2}[A-Z]?(\d{1,4}\/\d{1,6})?$/.test(cpc)) return err(res, 400, "La clasificación CPC no es válida.");
  const consulta = consultaOPS(req.body.conceptos, cpc); if (!consulta) return err(res, 400, "Escriba las palabras en inglés de al menos un concepto.");
  const desde = Math.max(1, Math.min(76, parseInt(req.body.desde, 10) || 1));
  const pedir = async cq => {
    const url = `${OPS_URL}/rest-services/published-data/search/biblio?q=${encodeURIComponent(cq)}&Range=${desde}-${desde + 24}`;
    let r;
    for (let intento = 0; intento < 2; intento++) {
      const tok = await tokenOPS(intento > 0).catch(e => { log("OPS token", e.message); return null; });
      if (!tok) return { error: [502, "El servicio de patentes no respondió. Intente en un momento."] };
      r = await fetch(url, { headers: { Authorization: "Bearer " + tok, Accept: "application/json" }, signal: AbortSignal.timeout(30000) }).catch(e => { log("OPS", e.message); return null; });
      if (!r) return { error: [502, "El servicio de patentes no respondió. Intente en un momento."] };
      if (r.status !== 401) break;
    }
    if (r.status === 404) return { total: 0, docs: [] };
    if (r.status === 403 || r.status === 429) return { error: [429, "El servicio de patentes está ocupado. Intente en unos minutos."], code: "rate_limited" };
    if (!r.ok) { log("OPS respondió", r.status, (await r.text().catch(() => "")).slice(0, 200)); return { error: [502, "El servicio de patentes no pudo hacer esa búsqueda. Simplifique las palabras."] }; }
    const j = await r.json().catch(() => null); if (!j) return { error: [502, "Respuesta inesperada del servicio de patentes."] };
    return parsearOPS(j);
  };
  let usada = consulta, out = await pedir(consulta), aviso = "";
  // Si no hay nada, amplía sola: quita los conceptos del final (deja al menos 2) y luego la clasificación CPC
  const grupos = listaOPS(req.body.conceptos);
  if (!out.error && !out.total && desde === 1) {
    const intentos = [];
    for (let n = Math.min(grupos.length, 5) - 1; n >= 2; n--) intentos.push([grupos.slice(0, n), cpc]);
    if (cpc) intentos.push([grupos.slice(0, Math.max(2, Math.min(grupos.length, 3))), ""]);
    for (const [g, c] of intentos) {
      const cq = consultaOPS(g, c); if (!cq || cq === usada) continue;
      const o = await pedir(cq); if (o.error) { out = { ...out, error: o.error, code: o.code }; break; } // ECC: una falla no se muestra como «0 documentos»
      if (o.total) { out = o; usada = cq; aviso = `Con todos los conceptos juntos no apareció nada; Patent-IA amplió la búsqueda usando ${g.length === 1 ? "el primer concepto" : `los ${g.length} primeros conceptos`}${cpc && !c ? " y sin la clasificación CPC" : ""}. Revise con cuidado: puede haber documentos menos parecidos.`; break; }
    }
  }
  if (out.error) return err(res, out.error[0], out.error[1], out.code ? { code: out.code } : undefined);
  res.json({ consulta: usada, aviso, ...out });
}));
/* Lee la respuesta de la IA en líneas «CONCEPTO: es | en1, en2» y «CPC: A61H»; si llega JSON, también lo entiende */
function leerPalabrasIA(txt) {
  const s = String(txt || ""); const conceptos = []; let cpc = [];
  for (const linea of s.split(/\r?\n/)) {
    const m = linea.replace(/\*\*/g, "").match(/^\s*[-*\d.)\s]*CONCEPTO[^:|]*:\s*(.+?)\s*\|\s*(.+)$/i);
    if (m) conceptos.push({ es: m[1].replace(/["*]/g, "").trim(), en: m[2].replace(/["]/g, "").trim() });
    const c = linea.replace(/\*\*/g, "").match(/^\s*[-*\s]*CPC[^:]*:\s*(.+)$/i); if (c) cpc = c[1].match(/[A-H]\d{2}[A-Z]/gi) || [];
  }
  if (conceptos.length) return { conceptos, cpc: cpc.length ? cpc : (s.match(/\b[A-H]\d{2}[A-Z]\b/g) || []).slice(0, 2) };
  try { const a = s.indexOf("{"), b = s.lastIndexOf("}"); if (a >= 0 && b > a) return JSON.parse(s.slice(a, b + 1)); } catch (e) { log("palabras IA formato", e.message); }
  const pares = [...s.matchAll(/"es"\s*:\s*"([^"]{1,60})"\s*,\s*"en"\s*:\s*"([^"]{1,200})"/g)].map(x => ({ es: x[1], en: x[2] }));
  return pares.length ? { conceptos: pares, cpc: (s.match(/\b[A-H]\d{2}[A-Z]\b/g) || []).slice(0, 2) } : null;
}
/* Palabras en inglés y sinónimos para buscar (consulta corta a la IA, la paga la plataforma: no gasta créditos de la empresa) */
// ECC: la IA que paga la plataforma tiene su propio tope mensual (no se come el cupo de la IA que pagan los clientes),
// solo la usan administradores e investigadores, y las empresas en prueba gratis tienen menos usos al día.
const IA_TOPE_PLATAFORMA = +(ENV.IA_TOPE_PLATAFORMA_USD || 10);
const enPruebaGratis = info => !info.interna && !!(info.prueba && !info.prueba.terminada);
function puedeIAPlataforma(req, res) { if (["consulta", "cliente"].includes(req.u.rol)) { err(res, 403, "Su usuario es de solo consulta."); return false; } return true; }
async function reservarPlataforma(p) {
  const mes = mesCO(), mp = mes + "|plataforma";
  await q("insert into ia_gasto(mes) values($1),($2) on conflict do nothing", [mes, mp]);
  const a = await q("update ia_gasto set usd=usd+$2, llamadas=llamadas+1 where mes=$1 and usd+$2 <= $3 returning usd", [mp, p, IA_TOPE_PLATAFORMA]);
  if (!a.rows.length) return null;
  const b = await q("update ia_gasto set usd=usd+$2, llamadas=llamadas+1 where mes=$1 and usd+$2 <= $3 returning usd", [mes, p, IA_TOPE_USD_MES]);
  if (!b.rows.length) { await q("update ia_gasto set usd=greatest(0,usd-$2), llamadas=greatest(0,llamadas-1) where mes=$1", [mp, p]).catch(e => log("ia_gasto", e.message)); return null; }
  return real => q("update ia_gasto set usd=greatest(0,usd+$2) where mes = any($1)", [[mes, mp], real - p]).catch(e => log("ia_gasto ajuste", e.message));
}
app.post("/api/antecedentes/palabras", sesion, envolver(empresaActiva), envolver(async (req, res) => {
  if (!ANTHROPIC_KEY) return err(res, 503, "La sugerencia automática no está disponible. Escriba usted las palabras en inglés.");
  if (!puedeIAPlataforma(req, res)) return;
  if (!limitar("pal:" + req.u.org_id, enPruebaGratis(req.org.info) ? 8 : 25, 60 * 24) || !limitar("palm:" + req.u.org_id, 5, 1)) return err(res, 429, "Ya pidió muchas sugerencias hoy. Escriba usted las palabras en inglés.", { code: "rate_limited" });
  const t = k => String(req.body[k] || "").slice(0, 1200);
  if ((t("titulo") + t("problema") + t("solucion")).trim().length < 15) return err(res, 400, "Complete primero el título, el problema y la solución en la Ficha.");
  const presupuesto = 0.01, ajustar = await reservarPlataforma(presupuesto);
  if (!ajustar) return err(res, 503, "La sugerencia automática está en pausa este mes. Escriba usted las palabras en inglés.");
  const M = IA_MODELOS.default;
  const prompt = `Eres un buscador profesional de patentes. Para buscar antecedentes de este invento en bases de patentes (búsqueda en título y resumen, en inglés), propone 3 CONCEPTOS clave en este orden: 1) qué es el objeto (ej. chaleco), 2) el elemento técnico que lo hace funcionar (ej. cámaras de aire), 3) para qué sirve o el efecto (ej. presión, calmar). Para cada concepto da el nombre corto en español y de 3 a 4 términos en inglés que usan las patentes, PREFERIBLEMENTE DE UNA SOLA PALABRA (sinónimos amplios; usa * al final para variantes, ej. inflat*, garment*); evita frases largas y marcas. Propón también 1 o 2 códigos CPC probables (solo subclase, ej. A61H).
Título: ${t("titulo")}
Problema: ${t("problema")}
Solución: ${t("solucion")}
${listaOPS(req.body.conceptos).length ? "Conceptos que ya escribió el inventor: " + listaOPS(req.body.conceptos).map(x => String(x).slice(0, 60)).join(", ") : ""}
Da SIEMPRE los 3 conceptos y al menos 1 código CPC. Responde SOLO con estas líneas, sin comillas, sin JSON y sin nada más:
CONCEPTO: nombre en español | term1, term2, term3
CONCEPTO: nombre en español | term1, term2, term3
CONCEPTO: nombre en español | term1, term2, term3
CPC: A61H, A41D`;
  let costo = presupuesto, j = null;
  try {
    const r = await fetch(IA_URL, { method: "POST", signal: AbortSignal.timeout(40000), headers: { "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: M.id, max_tokens: 900, thinking: { type: "disabled" }, messages: [{ role: "user", content: prompt }] }) });
    const x = await r.json().catch(() => ({}));
    if (r.ok) { const u = x.usage || {}; costo = (u.input_tokens || 600) * M.entrada / 1e6 + (u.output_tokens || 500) * M.salida / 1e6;
      const txt = (x.content || []).filter(b => b.type === "text").map(b => b.text).join(""); j = leerPalabrasIA(txt); }
    else log("palabras IA", r.status);
  } catch (e) { log("palabras IA", e.message); }
  await ajustar(costo);
  const C = listaOPS(j && j.conceptos).slice(0, 5).map(c => ({ es: String((c && c.es) || "").slice(0, 60), en: String((c && c.en) || "").split(/[,;]/).map(terminoOPS).filter(Boolean).slice(0, 4).join(", ") })).filter(c => c.en);
  if (!C.length) return err(res, 502, "No se pudieron sugerir las palabras. Escríbalas usted.");
  res.json({ conceptos: C, cpc: listaOPS(j.cpc).map(x => String(x).toUpperCase().replace(/\s+/g, "")).filter(x => /^[A-H]\d{2}[A-Z]$/.test(x)).slice(0, 2) });
}));

/* Lectura en español de los documentos encontrados: título y qué hace en español, qué tan parecido es al invento y qué características del invento tiene cada uno.
   La paga la plataforma (Haiku, centavos de dólar por búsqueda) y entra en el tope mensual de IA. Es una ayuda: el inventor confirma. */
function leerAnalisisIA(txt, nums) {
  const out = {};
  for (const linea of String(txt || "").replace(/\*\*/g, "").split(/\r?\n/)) {
    const m = linea.match(/^\s*[-*#\s]*DOC(?:UMENTO)?\s*(\d+)[^|]*\|\s*(?:parecido\s*[:=]?\s*)?([0-3])[^|]*\|\s*([^|]*)\|\s*([^|]*)\|\s*([^|]*)\|?\s*(.*)$/i);
    if (!m) continue; const num = nums[+m[1] - 1]; if (!num) continue;
    const ras = (m[6] || "").replace(/^.*?:/, "").split(/[,;\s]+/).map(x => x.trim()).filter(x => /^[a-z0-9_]{1,12}$/i.test(x)).slice(0, 30);
    out[num] = { parecido: +m[2], es: m[3].trim().slice(0, 200), que: m[4].trim().slice(0, 260), motivo: m[5].trim().slice(0, 200), ras };
  }
  return out;
}
app.post("/api/antecedentes/analizar", sesion, envolver(empresaActiva), envolver(async (req, res) => {
  if (!ANTHROPIC_KEY) return err(res, 503, "La lectura en español no está disponible por ahora.");
  if (!puedeIAPlataforma(req, res)) return;
  if (!limitar("ana:" + req.u.org_id, enPruebaGratis(req.org.info) ? 6 : 40, 60 * 24) || !limitar("anam:" + req.u.org_id, 6, 1)) return err(res, 429, "Ya pidió muchas lecturas hoy. Revise los documentos uno por uno.", { code: "rate_limited" });
  const t = k => String(req.body[k] || "").slice(0, 1200);
  const docs = (Array.isArray(req.body.docs) ? req.body.docs : []).slice(0, 25).map(d => ({ numero: String(d && d.numero || "").slice(0, 30), titulo: String(d && d.titulo || "").slice(0, 300), resumen: String(d && d.resumen || "").slice(0, 900) })).filter(d => d.numero);
  if (!docs.length) return err(res, 400, "No hay documentos para leer.");
  const rasgos = (Array.isArray(req.body.rasgos) ? req.body.rasgos : []).slice(0, 20).map(r => ({ k: String(r && r.k || "").replace(/[^a-z0-9_]/gi, "").slice(0, 12), t: String(r && r.t || "").slice(0, 160) })).filter(r => r.k && r.t);
  const presupuesto = 0.03, ajustar = await reservarPlataforma(presupuesto);
  if (!ajustar) return err(res, 503, "La lectura en español está en pausa este mes. Revise los documentos uno por uno.");
  const M = IA_MODELOS.default;
  const prompt = `Eres un examinador de patentes que ayuda a un inventor colombiano que no lee inglés.
INVENTO
Título: ${t("titulo")}
Problema: ${t("problema")}
Solución: ${t("solucion")}
${rasgos.length ? "Características del invento (clave: texto):\n" + rasgos.map(r => `${r.k}: ${r.t}`).join("\n") : ""}

DOCUMENTOS ENCONTRADOS
${docs.map((d, i) => `DOC ${i + 1} (${d.numero}): ${d.titulo}\n${d.resumen}`).join("\n\n")}

Para CADA documento responde UNA línea, en este formato exacto y sin nada más:
DOC n | parecido | título en español | qué es y qué hace, en una frase sencilla en español que empiece por «Un» o «Una» (ej.: Una silla de ruedas con un freno que…) | por qué se parece o no, en una frase | claves de las características del invento que el documento también tiene, separadas por comas (vacío si ninguna)
parecido: 3 = resuelve el mismo problema casi de la misma forma; 2 = mismo problema o misma solución técnica; 1 = relacionado de lejos; 0 = nada que ver.
Juzga solo con lo que dice el título y el resumen; no inventes.`;
  let costo = presupuesto, out = {};
  try {
    const r = await fetch(IA_URL, { method: "POST", signal: AbortSignal.timeout(60000), headers: { "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: M.id, max_tokens: 6000, thinking: { type: "disabled" }, messages: [{ role: "user", content: prompt }] }) });
    const x = await r.json().catch(() => ({}));
    if (r.ok) { const u = x.usage || {}; costo = (u.input_tokens || 6000) * M.entrada / 1e6 + (u.output_tokens || 2500) * M.salida / 1e6;
      const txt = (x.content || []).filter(b => b.type === "text").map(b => b.text).join(""); out = leerAnalisisIA(txt, docs.map(d => d.numero)); if (!Object.keys(out).length) log("analizar IA formato", x.stop_reason, JSON.stringify((x.content || []).map(b => b.type)), JSON.stringify(x.usage || {}), txt.slice(0, 300).replace(/\s+/g, " ")); }
    else log("analizar IA", r.status);
  } catch (e) { log("analizar IA", e.message); }
  await ajustar(costo);
  const claves = new Set(rasgos.map(r => r.k)); for (const v of Object.values(out)) v.ras = v.ras.filter(k => claves.has(k));
  if (!Object.keys(out).length) return err(res, 502, "No se pudo leer los documentos en español. Revíselos uno por uno.");
  res.json({ analisis: out });
}));
app.post("/api/ia", sesion, sinControl, envolver(empresaActiva), envolver(async (req, res) => {
  if (req.u.rol === "consulta" || req.u.rol === "cliente") return err(res, 403, "Su usuario es solo de consulta: no puede usar la IA."); // ECC: el cliente del despacho no gasta créditos
  if (!ANTHROPIC_KEY) return err(res, 503, "La IA no está disponible en este momento.", { ia: "servicio" });
  const prompt = String(req.body.prompt || ""); const nivel = req.body.nivel === "complex" ? "complex" : "default"; const M = IA_MODELOS[nivel];
  if (prompt.length < 5) return err(res, 400, "Falta el pedido.");
  // filtro propio sin costo: una pregunta libre que no es del tema no se envía a la IA ni gasta créditos
  if (req.body.pregunta !== undefined ? !temaPatentes(String(req.body.pregunta), String(req.body.contexto || "")) : !temaPatentes(prompt.slice(0, 6000), "")) return err(res, 422, "Esa pregunta no parece de su proyecto ni de propiedad intelectual, así que no se envió a la IA ni se descontaron créditos. Pregunte sobre su invento, la protección, la solicitud ante la SIC, la venta o la licencia.", { code: "fuera_tema" });
  if (prompt.length > 40000) return err(res, 413, "El texto es demasiado largo para enviarlo de una vez. Acórtelo.", { code: "prompt_too_large" });
  if (!limitar("ia:" + req.u.org_id, 20, 1) || !limitar("iah:" + req.u.org_id, 300, 60)) return err(res, 429, "Muchas consultas seguidas. Espere un momento.", { code: "rate_limited" });
  // costo en US$ por token y tope de salida que cabe en los créditos reservados
  const pin = M.entrada / 1e6, pout = M.salida / 1e6, tokIn = Math.ceil((prompt.length + SISTEMA_IA.length) / 3) + 50;
  const reservaMax = nivel === "complex" ? 12 : 4;
  let reservados = 0;
  await cambiarInfo(req.u.org_id, info => { const c = iaVigentes(info, hoyCO()); reservados = Math.min(reservaMax, c); if (reservados >= 1) tomarIA(info, hoyCO(), reservados); else if (info.ia) guardarLotes(info, []); });
  if (reservados < 1) return err(res, 402, "Su empresa no tiene créditos de IA vigentes. El administrador puede tomar un plan de IA en Mi empresa → Market.", { ia: "sinCreditos" });
  const devolver = async n => { if (n > 0) await cambiarInfo(req.u.org_id, info => { devolverIA(info, hoyCO(), n); }).catch(e => log("devolver créditos", e.message)); };
  const presupuesto = reservados * IA_USD_CREDITO;
  const maxTokens = Math.min(M.maxSalida, Math.floor((presupuesto - tokIn * pin) / pout));
  if (maxTokens < 250) { await devolver(reservados); return err(res, 402, "Le quedan muy pocos créditos de IA para este pedido. Compre más en el Market.", { ia: "sinCreditos" }); }
  // el tope del mes se reserva antes de llamar (así varias consultas a la vez no lo pasan) y luego se ajusta al costo real
  const mes = mesCO(); await q("insert into ia_gasto(mes) values($1) on conflict do nothing", [mes]);
  const cupo = await q("update ia_gasto set usd=usd+$2, llamadas=llamadas+1 where mes=$1 and usd+$2 <= $3 returning usd", [mes, presupuesto, IA_TOPE_USD_MES]);
  if (!cupo.rows.length) { await devolver(reservados); if (limitar("tope-aviso:" + mes, 1, 60 * 24 * 31)) avisarSA(`Patent-IA llegó al tope de gasto de IA del mes (US$ ${IA_TOPE_USD_MES}). Las consultas de IA quedaron en pausa hasta el mes siguiente (o hasta subir IA_TOPE_USD_MES en Render).`); return err(res, 503, "La IA está en pausa este mes por alta demanda. Escríbanos por WhatsApp; no se descontaron créditos.", { ia: "tope" }); }
  const ajustarGasto = usd => q("update ia_gasto set usd=greatest(0,usd+$2) where mes=$1", [mes, usd]).catch(e => log("ia_gasto", e.message));
  let j;
  try {
    const r = await fetch(IA_URL, { method: "POST", signal: AbortSignal.timeout(110000),
      headers: { "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: M.id, max_tokens: maxTokens, thinking: { type: "disabled" }, system: SISTEMA_IA, messages: [{ role: "user", content: prompt }] }) });
    j = await r.json().catch(() => ({}));
    if (!r.ok) { log("Anthropic respondió", r.status, JSON.stringify(j).slice(0, 300)); await devolver(reservados); await ajustarGasto(-presupuesto); await q("update ia_gasto set llamadas=greatest(0,llamadas-1) where mes=$1", [mes]).catch(() => {}); if (r.status === 401 || r.status === 403 || r.status === 400 && /credit/i.test(JSON.stringify(j))) avisarSA("La llave o el saldo de la API de Anthropic de Patent-IA tiene un problema (" + r.status + ")."); return err(res, r.status === 429 || r.status === 529 ? 429 : 502, "La IA no respondió. Intente de nuevo en un momento; no se descontaron créditos.", { code: r.status === 429 || r.status === 529 ? "rate_limited" : "ia" }); }
  } catch (e) { // tiempo agotado o corte: Anthropic puede cobrar igual, así que se cobra lo reservado (nunca se pierde dinero)
    log("IA", e.message); await cambiarInfo(req.u.org_id, info => { info.ia.usados = (info.ia.usados || 0) + reservados; }).catch(() => {});
    return err(res, 504, `La IA tardó demasiado y se cortó (se descontaron ${reservados} crédito(s)). Pida algo más corto o intente de nuevo.`, { code: "ia" }); }
  if (!j || !j.usage || !(j.content || []).some(b => b.type === "text" && b.text)) { // ECC: respuesta vacía o ilegible: no se cobran los créditos reservados
    log("IA respuesta vacía", JSON.stringify(j || {}).slice(0, 200)); await devolver(reservados - 1); await cambiarInfo(req.u.org_id, info => { info.ia.usados = (info.ia.usados || 0) + 1; }).catch(e => log("ia usados", e.message));
    await ajustarGasto(IA_USD_CREDITO - presupuesto); return err(res, 502, "La IA respondió vacío. Se descontó solo 1 crédito; intente de nuevo.", { code: "ia" }); }
  const uso = j.usage || {}; const costo = (uso.input_tokens || tokIn) * pin + (uso.output_tokens || maxTokens) * pout;
  const cobrados = Math.min(reservados, Math.max(1, Math.ceil(costo / IA_USD_CREDITO - 1e-9)));
  await devolver(reservados - cobrados);
  await cambiarInfo(req.u.org_id, info => { info.ia.usados = (info.ia.usados || 0) + cobrados; });
  await ajustarGasto(costo - presupuesto);
  const text = (j.content || []).filter(b => b.type === "text").map(b => b.text).join("");
  res.json({ text, truncated: j.stop_reason === "max_tokens", cobrados, creditos: iaVigentes(req.org.info, hoyCO()) });
}));

/* ---------- superadministrador ---------- */
app.get("/api/super/empresas", sesion, soloSuper, envolver(async (req, res) => {
  const { rows } = await q("select id, info, creado from orgs where id<>'plataforma' order by creado");
  const us = await q("select org_id, count(*) filter (where activo)::int n, max(a.ultimo) ultimo, array_agg(email) filter (where rol='admin') admins from usuarios u left join accesos a on a.usuario_id=u.id group by org_id");
  const pr = await q("select org_id, count(*)::int n from docs where col='proyectos' group by org_id");
  const U = new Map(us.rows.map(r => [r.org_id, r])), P = new Map(pr.rows.map(r => [r.org_id, r.n])); const hoy = hoyCO();
  const g = await q("select usd, llamadas from ia_gasto where mes=$1", [mesCO()]);
  res.json({ ia: { servicio: !!ANTHROPIC_KEY, gastoMesUSD: g.rows.length ? +(+g.rows[0].usd).toFixed(2) : 0, llamadas: g.rows.length ? g.rows[0].llamadas : 0, topeUSD: IA_TOPE_USD_MES }, empresas: rows.map(r => ({ id: r.id, nombre: r.info.nombre, creado: r.creado, pago: estadoPago(r.info, hoy), pagadoHasta: r.info.pagadoHasta, valor: r.info.valor || VALOR_MENSUAL, interna: !!r.info.interna, modulos: r.info.modulos || {}, suspendida: r.info.suspendida || null, ia: { creditos: iaVigentes(r.info, hoy), vence: lotesIA(r.info, hoy).map(l => l.vence).pop() || null, usados: (r.info.ia || {}).usados || 0 },
    usuarios: (U.get(r.id) || {}).n || 0, admins: (U.get(r.id) || {}).admins || [], ultimo: (U.get(r.id) || {}).ultimo || null, proyectos: P.get(r.id) || 0, pagos: (r.info.pagos || []).slice(-10).reverse() })) });
}));
app.get("/api/super/empresa/:id", sesion, soloSuper, envolver(async (req, res) => {
  if (req.params.id === "plataforma") return err(res, 404, "No encontrado.");
  const e = await cargar(req.params.id); if (!e) return err(res, 404, "Empresa no encontrada.");
  const us = await q("select u.nombre,u.email,u.rol,u.activo,(u.clave_hash is not null) tiene_clave,a.ultimo from usuarios u left join accesos a on a.usuario_id=u.id where u.org_id=$1 order by u.creado", [req.params.id]);
  const pr = [...e.cols.proyectos.values()].map(p => ({ codigo: p.codigo, titulo: p.titulo, etapa: p.etapa, modalidad: p.modalidad }));
  res.json({ id: req.params.id, nombre: e.info.nombre, info: { pagadoHasta: e.info.pagadoHasta, prueba: e.info.prueba || null, ia: { creditos: iaVigentes(e.info, hoyCO()), vence: iaVigentes(e.info, hoyCO()) ? e.info.ia.vence : null, usados: (e.info.ia || {}).usados || 0 }, modulos: e.info.modulos || {}, suspendida: e.info.suspendida || null, interna: !!e.info.interna, pagos: (e.info.pagos || []).slice(-30).reverse(), compras: (e.info.compras || []).slice(-30).reverse() }, pago: estadoPago(e.info, hoyCO()), usuarios: us.rows, proyectos: pr,
    totales: Object.fromEntries([...COLECCIONES].map(c => [c, e.cols[c].size])) });
}));
app.post("/api/super/empresa/:id", sesion, soloSuper, envolver(async (req, res) => {
  if (req.params.id === "plataforma") return err(res, 400, "No aplica.");
  const d = req.body || {};
  if (["pagadoHasta", "modulo", "creditosIA", "activo"].some(k => d[k] !== undefined)) return err(res, 400, "El Superadministrador no cambia fechas de pago, módulos ni créditos: eso solo lo hace Bold. Para un pago aprobado que no llegó use «Corregir un pago de Bold».");
  // "No regalamos nuestro trabajo": el Superadministrador no cambia fechas de pago, módulos ni créditos (eso solo lo hace Bold).
  // Solo marca empresas internas de SkyNet Genesis, suspende y aplica pagos que Bold aprobó y no llegaron (ruta /aplicar-pago).
  await cambiarInfo(req.params.id, async info => {
    if (d.interna !== undefined) { info.interna = !!d.interna; avisarSA(`Empresa ${info.nombre} marcada como ${info.interna ? "interna de SkyNet Genesis (sin cobro)" : "cliente (con cobro)"}.`); }
    if (d.suspender !== undefined) info.suspendida = d.suspender ? { motivo: String(d.motivo || "").slice(0, 200), fecha: new Date().toISOString() } : null;
  });
  res.json({ ok: true });
}));
/* ---------- manuales del usuario (PDF genéricos): cada usuario solo lee el suyo ---------- */
const MANUALES = { general: "00-Manual-general", admin: "01-Manual-Administrador", investigador: "02-Manual-Investigador", consulta: "03-Manual-Solo-consulta", cliente: "04-Manual-Cliente-del-despacho" };
app.get("/api/manual", sesion, envolver(async (req, res) => {
  const p = String(req.query.p || "general");
  if (!MANUALES[p]) return err(res, 400, "Manual no válido.");
  const permitidos = req.super ? Object.keys(MANUALES) : ["general", req.u.rol];
  if (!permitidos.includes(p)) return err(res, 403, "Ese manual no es de su perfil.");
  const { rows } = await q("select pdf from manuales where clave=$1", [p]);
  if (!rows.length) return err(res, 404, "El manual aún no está disponible. Escríbanos a soporte@skynetgenesis.com.");
  res.setHeader("Content-Type", "application/pdf"); res.setHeader("Content-Disposition", `inline; filename="${MANUALES[p]}-Patent-IA.pdf"`); res.send(rows[0].pdf);
}));
app.get("/api/super/manuales", sesion, soloSuper, envolver(async (req, res) => { const { rows } = await q("select clave, actualizado, length(pdf) bytes from manuales"); res.json({ manuales: rows, claves: MANUALES }); }));
app.post("/api/super/manuales/:p", sesion, soloSuper, envolver(async (req, res) => {
  const p = req.params.p; if (!MANUALES[p]) return err(res, 400, "Manual no válido.");
  const b = Buffer.from(String(req.body.pdf || "").replace(/^data:application\/pdf;base64,/, ""), "base64");
  if (b.length < 1000 || b.subarray(0, 5).toString() !== "%PDF-") return err(res, 400, "El archivo no es un PDF.");
  await q("insert into manuales(clave,pdf,actualizado) values($1,$2,now()) on conflict(clave) do update set pdf=excluded.pdf, actualizado=now()", [p, b]);
  res.json({ ok: true, bytes: b.length });
}));
// Corrección: aplicar un pago que Bold aprobó pero no se aplicó (solo lo que confirma el verificador central)
app.post("/api/super/aplicar-pago", sesion, soloSuper, envolver(async (req, res) => {
  const ref = String(req.body.ref || "").trim().slice(0, 100), pago = String(req.body.pago || "").trim().slice(0, 80);
  if (!ref && !pago) return err(res, 400, "Escriba la referencia del pedido o el número del pago de Bold.");
  const v = await verificarCentral(ref ? { ref } : { pago }).catch(() => null);
  if (!v) return err(res, 404, "Bold no confirma ese pago (o aún no está aprobado). No se aplicó nada.");
  if (!String(v.plan || "").startsWith(APP_ID + ":")) return err(res, 400, "Ese pago no es de Patent-IA.");
  const r = await aplicarPago(v);
  if (r.ok && !r.repetido) avisarSA(`Superadministrador aplicó a mano el pago ${v.pago_id || v.referencia} (${v.plan}) confirmado por Bold.`);
  res.json(r);
}));
// Entrar a una empresa como su administrador (por calidad y soporte). No paga, no invita, no gasta IA; queda en la bitácora de la plataforma
// Un pago real de Bold que quedó "para revisar" (valor menor al esperado) se entrega con motivo; queda en la bitácora de la plataforma
app.post("/api/super/revisar-pago", sesion, soloSuper, envolver(async (req, res) => {
  const orgId = String(req.body.empresa || ""), pagoId = String(req.body.pagoId || ""), motivo = String(req.body.motivo || "").trim();
  if (motivo.length < 10) return err(res, 400, "Escriba el motivo (mínimo 10 letras).");
  const e = await cargar(orgId); if (!e) return err(res, 404, "Empresa no encontrada.");
  const reg = (e.info.pagos || []).find(x => x.pagoId === pagoId && x.paraRevisar && !x.revisado);
  if (!reg) return err(res, 404, "No hay un pago para revisar con ese número.");
  const r = await aplicarPago({ plan: reg.plan, empresa: orgId, valor: reg.valor, pago_id: "rev-" + pagoId, referencia: "" }, true);
  if (r.ok) { await cambiarInfo(orgId, info => { const x = (info.pagos || []).find(y => y.pagoId === pagoId && y.paraRevisar); if (x) { x.revisado = { motivo: motivo.slice(0, 300), fecha: new Date().toISOString() }; } }); avisarSA(`Superadministrador entregó el pago para revisar ${pagoId} de ${e.info.nombre}: ${motivo}`); }
  res.json(r);
}));
// Borrar una empresa de prueba (directiva Prueba Ácida): nombre exacto; nunca internas, la plataforma ni empresas con pagos aplicados
app.post("/api/super/empresa/:id/borrar", sesion, soloSuper, envolver(async (req, res) => {
  const id = req.params.id; if (["plataforma", "skynet"].includes(id)) return err(res, 400, "Esa empresa no se puede borrar.");
  const o = await q("select info from orgs where id=$1", [id]); if (!o.rows.length) return err(res, 404, "Empresa no encontrada.");
  const info = o.rows[0].info;
  if (String(req.body.nombre || "").trim() !== String(info.nombre || "").trim()) return err(res, 400, "El nombre no coincide.");
  if (info.interna) return err(res, 400, "Es una empresa interna de SkyNet Genesis: no se borra.");
  if ((info.pagos || []).some(p => !p.paraRevisar)) return err(res, 400, "Esa empresa tiene pagos aplicados: no se borra.");
  const cli = await pool.connect();
  try {
    await cli.query("begin");
    await cli.query("delete from sesiones where usuario_id in (select id from usuarios where org_id=$1)", [id]);
    await cli.query("delete from accesos where usuario_id in (select id from usuarios where org_id=$1)", [id]);
    await cli.query("delete from usuarios where org_id=$1", [id]);
    await cli.query("delete from docs where org_id=$1", [id]);
    await cli.query("delete from archivos_bin where org_id=$1", [id]);
    await cli.query("delete from orgs where id=$1", [id]);
    await cli.query("commit");
  } catch (e) { await cli.query("rollback").catch(() => {}); throw e; } finally { cli.release(); }
  cache.delete(id); avisarSA(`Superadministrador BORRÓ la empresa de prueba ${info.nombre} (${id}).`); log("empresa de prueba borrada", id, info.nombre);
  res.json({ ok: true });
}));
app.post("/api/super/entrar/:id", sesion, soloSuper, envolver(async (req, res) => {
  const id = req.params.id; if (id === "plataforma") return err(res, 400, "No aplica.");
  const e = await cargar(id); if (!e) return err(res, 404, "Empresa no encontrada.");
  const tk = nuevoToken(); await q("insert into sesiones(token_hash,usuario_id,expira,control) values($1,$2,now()+interval '4 hours',$3)", [sha(tk), req.u.id, id]);
  avisarSA(`Superadministrador entró como administrador a ${e.info.nombre}.`);
  res.json({ token: tk });
}));
app.get("/api/super/cuentas", sesion, soloSuper, envolver(async (req, res) => {
  const { rows } = await q("select u.id,u.email,u.nombre,u.rol,u.activo,u.bloqueo_motivo,(u.clave_hash is not null) tiene_clave,a.ultimo,u.org_id,o.info->>'nombre' empresa from usuarios u join orgs o on o.id=u.org_id left join accesos a on a.usuario_id=u.id order by o.info->>'nombre', u.nombre");
  res.json({ cuentas: rows.map(r => ({ ...r, empresa: r.org_id === "plataforma" ? "Superadministrador de Patent-IA" : r.empresa })) });
}));
app.post("/api/super/cuentas/:id/enlace", sesion, soloSuper, envolver(async (req, res) => {
  const { rows } = await q("select email,clave_hash,activo,bloqueo_motivo from usuarios where id=$1", [req.params.id]); if (!rows.length) return err(res, 404, "Cuenta no encontrada.");
  if (!rows[0].activo || rows[0].bloqueo_motivo) return err(res, 400, "La cuenta está desactivada o bloqueada: primero desbloquéela.");
  if (!limitar("saenlace:" + req.params.id, 3, 60)) return err(res, 429, "Ya se envió varias veces. Espere una hora.");
  const enlace = await enviarEnlace(rows[0].email, rows[0].clave_hash ? "recuperar" : "invitacion");
  avisarSA(`Superadministrador envió un enlace de clave a ${rows[0].email}.`);
  res.json({ ok: true, correoEnviado: enlace !== false, destino: aDueno(rows[0].email) ? ocultarCorreo(DUENO_CORREO) : ocultarCorreo(rows[0].email), ...(MODO_PRUEBA && typeof enlace === "string" ? { enlace } : {}) });
}));
app.post("/api/super/cuentas/:id/bloquear", sesion, soloSuper, envolver(async (req, res) => {
  const { rows } = await q("select email,org_id from usuarios where id=$1", [req.params.id]); if (!rows.length) return err(res, 404, "Cuenta no encontrada.");
  if (rows[0].org_id === "plataforma") return err(res, 400, "No se puede bloquear al Superadministrador.");
  const bloquear = !!req.body.bloquear, motivo = String(req.body.motivo || "").trim();
  if (bloquear && motivo.length < 5) return err(res, 400, "Escriba el motivo del bloqueo (mínimo 5 letras).");
  await q("update usuarios set bloqueo_motivo=$1 where id=$2", [bloquear ? motivo.slice(0, 200) : null, req.params.id]);
  if (bloquear) await q("delete from sesiones where usuario_id=$1", [req.params.id]);
  avisarSA(`Superadministrador ${bloquear ? "bloqueó" : "desbloqueó"} la cuenta ${rows[0].email}${bloquear ? `: ${motivo}` : ""}.`);
  res.json({ ok: true });
}));
// Facturas electrónicas por emitir: cada pago de Bold aplicado queda pendiente hasta que se marque emitida (con su número)
app.get("/api/super/facturas", sesion, soloSuper, envolver(async (req, res) => {
  const { rows } = await q("select id from orgs where id<>'plataforma'"); const L = [];
  for (const { id } of rows) { const e = await cargar(id); if (!e) continue; const fac = e.cols.config.get("facturacion") || {};
    for (const pg of e.info.pagos || []) if (pg.factura) L.push({ empresa: id, nombre: e.info.nombre, pagoId: pg.pagoId, fecha: pg.fecha, valor: pg.valor, plan: pg.plan, factura: pg.factura,
      comprador: { razon: fac.razon || "", nit: fac.nit || "", dv: fac.dv || "", correo: fac.correo || "", direccion: fac.direccion || "", municipio: fac.municipio || "", telefono: fac.telefono || "" } }); }
  L.sort((a, b) => String(b.fecha).localeCompare(String(a.fecha))); res.json({ facturas: L.slice(0, 300) });
}));
app.post("/api/super/facturas/marcar", sesion, soloSuper, envolver(async (req, res) => {
  const numero = String(req.body.numero || "").trim().slice(0, 40); if (numero.length < 3) return err(res, 400, "Escriba el número de la factura electrónica.");
  let hallado = false;
  await cambiarInfo(String(req.body.empresa || ""), info => { const r = (info.pagos || []).find(x => x.pagoId === req.body.pagoId && x.factura); if (r) { r.factura = { ...r.factura, estado: "emitida", numero, emitida: new Date().toISOString() }; hallado = true; } });
  if (!hallado) return err(res, 404, "No se encontró ese pago.");
  res.json({ ok: true });
}));
app.get("/api/super/avisos", sesion, soloSuper, envolver(async (req, res) => {
  const { rows } = await q("select id,texto,creado,leido from avisos_sa order by id desc limit 100");
  if (req.query.marcar) await q("update avisos_sa set leido=true where not leido");
  res.json({ avisos: rows });
}));
app.get("/api/super/respaldo", sesion, soloSuper, envolver(async (req, res) => {
  const orgs = (await q("select id, info from orgs where id<>'plataforma'")).rows;
  const docs = (await q("select org_id,col,id,data from docs")).rows;
  const usuarios = (await q("select id,org_id,email,nombre,rol,activo,titulares,bloqueo_motivo,clave_hash from usuarios")).rows; // claves cifradas: al restaurar cada quien entra con la misma
  const archivos = req.query.archivos ? (await q("select org_id,id,nombre,tipo,bytes,encode(datos,'base64') datos from archivos_bin")).rows : (await q("select org_id,id,nombre,tipo,bytes from archivos_bin")).rows;
  res.setHeader("Content-Disposition", `attachment; filename="respaldo-patent-ia-${hoyCO()}${req.query.archivos ? "-con-archivos" : ""}.json"`);
  res.json({ fecha: new Date().toISOString(), app: "Patent-IA · SkyNet Genesis", orgs, usuarios, docs, archivos });
}));

/* Correo diario a las empresas en prueba: cuántos días faltan para que se cierre (y uno final el día del cierre) */
async function correosPrueba() {
  const hoy = hoyCO(); let n = 0;
  const { rows } = await q("select id from orgs where info ? 'prueba' and coalesce((info->'prueba'->>'terminada')::boolean,false)=false and not coalesce((info->>'interna')::boolean,false) and not (info->'prueba' ? 'correoCierre') and info->'prueba'->>'hasta' >= $1", [sumarDias(hoy, -(DIA_CIERRE + 3))]);
  for (const { id } of rows) {
    try {
      const e = await cargar(id); if (!e || e.info.suspendida) continue;
      const pr = e.info.prueba; if (!pr || pr.terminada || pr.correoCierre) continue;
      const p = estadoPago(e.info, hoy); const cierre = p.estado === "bloqueada";
      if (!cierre && pr.ultimoCorreo === hoy) continue;
      if (cierre && diasEntre(pr.hasta, hoy) > DIA_CIERRE + 3) continue; // solo se avisa del cierre en los primeros días
      const ad = await q("select email,nombre from usuarios where org_id=$1 and rol='admin' and activo", [id]);
      const aviso = p.estado === "pendiente"; // días 1 a 5 después de la prueba
      const titulo = cierre ? "Su prueba gratis de Patent-IA terminó" : aviso ? (p.dias === 1 ? "Hoy es el último día para pagar Patent-IA" : `Terminó su prueba gratis: le quedan ${p.dias} días para pagar`) : p.dias === 1 ? "Hoy es el último día de su prueba gratis" : `Le quedan ${p.dias} días de prueba gratis`;
      const cuerpo = cierre ? `<p style="margin:0 0 10px">Los 15 días de prueba de <b>${escH(e.info.nombre)}</b> terminaron y el acceso quedó cerrado. Sus proyectos y datos siguen guardados.</p><p style="margin:0">Pague la mensualidad (${"$" + VALOR_MENSUAL.toLocaleString("es-CO")} al mes por empresa, usuarios ilimitados) y vuelve a entrar de inmediato. La prueba gratis no se renueva.</p>`
        : aviso ? `<p style="margin:0 0 10px">La prueba gratis de <b>${escH(e.info.nombre)}</b> terminó el ${escH(fechaLarga(pr.hasta))}. Su equipo puede seguir entrando hasta el <b>${escH(fechaLarga(p.cierre))}</b> al final del día; si no se ha pagado, ese día se cierra el acceso. Sus datos siguen guardados.</p><p style="margin:0">Pague la mensualidad (${"$" + VALOR_MENSUAL.toLocaleString("es-CO")} al mes por empresa, usuarios ilimitados) con tarjeta, PSE o Nequi desde Patent-IA.</p>`
        : `<p style="margin:0 0 10px">A <b>${escH(e.info.nombre)}</b> le ${p.dias === 1 ? "queda <b>1 día</b>" : `quedan <b>${p.dias} días</b>`} de prueba gratis de Patent-IA. La prueba cierra el ${escH(fechaLarga(pr.hasta))} al final del día y no se renueva.</p><p style="margin:0">Para no perder el acceso, entre y pague la mensualidad (${"$" + VALOR_MENSUAL.toLocaleString("es-CO")} al mes por empresa, usuarios ilimitados): su mensualidad empieza cuando termine la prueba (no pierde días de prueba) y, si ese día cae después del 5, el resto de ese mes le sale gratis.</p>`;
      let enviados = 0;
      for (const a of ad.rows) { if (await cuposUsados() >= LIMITE_CORREOS_DIA - 20) break; // se guardan 20 correos al día para registros y claves
        if (await enviarCorreo(a.email, a.nombre, titulo, plantillaCorreo(titulo, cuerpo, { url: APP_URL, texto: cierre ? "Pagar y volver a entrar" : "Entrar y pagar" }))) { enviados++; n++; } }
      if (enviados || (!BREVO_KEY && MODO_PRUEBA)) await cambiarInfo(id, info => { if (!info.prueba) return; info.prueba.ultimoCorreo = hoy; if (cierre) info.prueba.correoCierre = hoy; });
    } catch (er) { log("correo prueba", id, er.message); }
  }
  return n;
}

/* Correos de plazos legales: 30, 7 y 1 día antes y el mismo día, al administrador y a quienes él elija.
   La empresa puede apagarlos en Mi empresa. Un mismo aviso nunca se manda dos veces (tabla correos_hechos). */
const UMBRALES_PLAZO = [30, 7, 1, 0];
// ECC: cada aviso se ata al umbral (30/7/1/0) y no al número exacto de días: si un día no salió (Brevo, cupo, servidor),
// sale al día siguiente en vez de perderse para siempre
const umbralDe = d => { if (!(d >= 0)) return null; const u = [...UMBRALES_PLAZO].sort((a, b) => a - b).find(x => d <= x); return u === undefined ? null : u; };
function plazosPorAvisar(e, hoy) {
  const L = []; const lic = [...e.cols.licencias.values()];
  for (const [pid, p] of e.cols.proyectos) {
    if (!p || ["cerrado", "descartado"].includes(p.etapa)) continue;
    let ev = []; try { ev = M.eventos(p); } catch (er) { ev = []; log("plazos: proyecto con datos dañados", pid, er.message); }
    for (const x of ev) { if (x.hecho || x.info || x.estimado || !M.valida(x.vence)) continue; if (x.clave === "explotacion" && lic.some(l => l.proyectoId === pid && l.etapa === "firmado")) continue;
      const d = diasEntre(hoy, x.vence), u = umbralDe(d); if (u !== null) L.push({ clave: `${pid}|${x.clave}|${x.vence}|u${u}`, proyecto: p, tipo: x.tipo, vence: x.vence, dias: d, critico: !!x.critico, norma: x.norma || "" }); }
  }
  for (const [tid, t] of e.cols.tramites) { if (!t || t.estado === "hecho" || !M.valida(t.vence)) continue; const p = e.cols.proyectos.get(t.proyectoId); if (!p || ["cerrado", "descartado"].includes(p.etapa)) continue;
    const d = diasEntre(hoy, t.vence), u = umbralDe(d); if (u !== null) L.push({ clave: `t:${tid}|${t.vence}|u${u}`, proyecto: p, tipo: t.tipo || "Tarea", vence: t.vence, dias: d, critico: false, norma: "" }); }
  return L.sort((a, b) => a.dias - b.dias);
}
async function correosPlazos() {
  const hoy = hoyCO(); let n = 0;
  const { rows } = await q("select id from orgs where id<>'plataforma'");
  for (const { id } of rows) {
    try {
      const e = await cargar(id); if (!e || e.info.suspendida) continue;
      const ep = estadoPago(e.info, hoy); if (ep.estado === "bloqueada") continue;
      const cfg = e.cols.config.get("avisos") || {}; if (cfg.correo === false) continue;
      const L = []; for (const x of plazosPorAvisar(e, hoy)) { const r = await q("select 1 from correos_hechos where clave=$1", [id + "|" + x.clave]); if (!r.rows.length) L.push(x); }
      if (!L.length) continue;
      const extra = Array.isArray(cfg.destinatarios) ? cfg.destinatarios.map(String) : [];
      const us = await q("select id,email,nombre,rol from usuarios where org_id=$1 and activo and bloqueo_motivo is null and clave_hash is not null and (rol='admin' or id = any($2))", [id, extra]);
      if (!us.rows.length) continue;
      const cuando = d => d === 0 ? "<b style=\"color:#C0392B\">vence HOY</b>" : d === 1 ? "<b style=\"color:#C0392B\">vence mañana</b>" : `vence en <b>${d} días</b>`;
      const filas = L.map(x => `<tr><td style="padding:8px 0;border-bottom:1px solid #DCE5EE"><b>${escH(x.tipo)}</b>${x.critico ? " <span style=\"color:#C0392B\">(si se pasa, la solicitud puede caer)</span>" : ""}<br><span style="font-size:13px;color:#5D6B78">${escH(x.proyecto.codigo || "")} · ${escH(x.proyecto.titulo || "")}${x.norma ? " · " + escH(x.norma) : ""}</span></td><td style="padding:8px 0 8px 10px;border-bottom:1px solid #DCE5EE;text-align:right;white-space:nowrap">${escH(fechaLarga(x.vence))}<br>${cuando(x.dias)}</td></tr>`).join("");
      const titulo = L.some(x => x.dias <= 1) ? "Plazos que vencen ya" : "Plazos próximos de sus proyectos";
      const cuerpo = `<p style="margin:0 0 10px">Estos plazos de <b>${escH(e.info.nombre)}</b> se acercan. Entre a Patent-IA, haga el trámite y márquelo como hecho para que no le volvamos a avisar.</p><table width="100%" cellpadding="0" cellspacing="0" style="font-size:14px">${filas}</table><p style="margin:12px 0 0;font-size:12px;color:#5D6B78">Le avisamos 30, 7 y 1 día antes y el día del vencimiento. El administrador puede cambiar quién recibe estos correos en Mi empresa.</p>`;
      let enviados = 0;
      for (const u of us.rows) { if (await cuposUsados() >= LIMITE_CORREOS_DIA - 20) break; if (await enviarCorreo(u.email, u.nombre, `${titulo} · ${e.info.nombre}`, plantillaCorreo(titulo, cuerpo, { url: APP_URL + "/#tramites", texto: "Ver mis plazos" }))) enviados++; }
      if (enviados || (!BREVO_KEY && MODO_PRUEBA)) { for (const x of L) await q("insert into correos_hechos(clave) values($1) on conflict do nothing", [id + "|" + x.clave]); n += enviados; }
    } catch (er) { log("correo plazos", id, er.message); }
  }
  return n;
}
/* Aviso de pago a las empresas que ya pagan: 3 días antes de que termine lo pagado, el día siguiente y el día 4 (antes del cierre del día 5) */
async function correosCobro() {
  const hoy = hoyCO(); let n = 0;
  const { rows } = await q("select id from orgs where id<>'plataforma' and not coalesce((info->>'interna')::boolean,false)");
  for (const { id } of rows) {
    try {
      const e = await cargar(id); if (!e || e.info.suspendida) continue; const i = e.info;
      if (i.prueba && !i.prueba.terminada) continue; // las empresas en prueba reciben su correo diario aparte
      const ph = i.pagadoHasta; if (!ph) continue; const d = diasEntre(ph, hoy); // negativo: faltan días
      const tipo = d === -3 ? "antes" : d === 1 ? "vencida" : d === DIA_CIERRE ? "cierre" : null; if (!tipo) continue;
      const clave = `${id}|cobro|${ph}|${tipo}`; const ya = await q("select 1 from correos_hechos where clave=$1", [clave]); if (ya.rows.length) continue;
      const ad = await q("select email,nombre from usuarios where org_id=$1 and rol='admin' and activo and bloqueo_motivo is null", [id]);
      const cierre = fechaLarga(sumarDias(ph, DIA_CIERRE)); const valor = pesos(i.valor || VALOR_MENSUAL);
      const titulo = tipo === "antes" ? "Su mensualidad de Patent-IA vence pronto" : tipo === "vencida" ? "Su mensualidad de Patent-IA está pendiente" : "Hoy es el último día para pagar Patent-IA";
      const cuerpo = tipo === "antes" ? `<p style="margin:0">La mensualidad de <b>${escH(i.nombre)}</b> está pagada hasta el <b>${escH(fechaLarga(ph))}</b>. Puede pagar desde ya el mes siguiente (${valor}) con tarjeta, PSE o Nequi.</p>`
        : tipo === "vencida" ? `<p style="margin:0">La mensualidad de <b>${escH(i.nombre)}</b> estaba pagada hasta el ${escH(fechaLarga(ph))}. Pague ${valor} a más tardar el <b>${escH(cierre)}</b> (el acceso se cierra al terminar ese día) para que su equipo no lo pierda. Sus datos siguen guardados.</p>`
        : `<p style="margin:0">Si la mensualidad de <b>${escH(i.nombre)}</b> no se paga hoy, el acceso se cierra esta noche, al terminar el <b>${escH(cierre)}</b>. Pague ${valor} en Patent-IA y el acceso sigue sin interrupción. Sus datos no se borran.</p>`;
      let enviados = 0; for (const a of ad.rows) if (await enviarCorreo(a.email, a.nombre, titulo, plantillaCorreo(titulo, cuerpo, { url: APP_URL, texto: "Entrar y pagar" }))) enviados++;
      if (enviados || (!BREVO_KEY && MODO_PRUEBA)) { await q("insert into correos_hechos(clave) values($1) on conflict do nothing", [clave]); n += enviados; }
    } catch (er) { log("correo cobro", id, er.message); }
  }
  return n;
}

/* ---------- tareas diarias (las llama cron-job.org) ---------- */
async function tareasDiarias() {
  const limpiar = sql => q(...sql).catch(e => log("limpieza diaria", e.message));
  await limpiar(["delete from sesiones where expira<now()"]); await limpiar(["delete from enlaces where expira<now() - interval '1 day'"]);
  await limpiar(["delete from contador_correos where replace(dia,'cron:','') < $1", [new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10)]]);
  await limpiar(["delete from avisos_sa where (leido and creado < now() - interval '60 days') or creado < now() - interval '180 days'"]);
  // la clave de Brevo caduca tras 30 días sin uso: una consulta diaria (sin enviar correo) la mantiene viva; sirve con claves de solo "Emails transaccionales"
  if (BREVO_KEY) fetch("https://api.brevo.com/v3/smtp/statistics/aggregatedReport?days=1", { signal: AbortSignal.timeout(15000), headers: { "api-key": BREVO_KEY, accept: "application/json" } }).then(r => { if (!r.ok) { log("Brevo diario", r.status); if (r.status === 401 || r.status === 403) avisarSA(`La clave de Brevo de Patent-IA no sirve (${r.status}): revísela en el servidor.`); } }).catch(e => log("Brevo diario", e.message));
  for (const [id, o] of cache) if (Date.now() - (o.usado || 0) > 2 * 36e5) cache.delete(id);
  await limpiar(["delete from correos_hechos where creado < now() - interval '400 days'"]);
  // ECC: los plazos legales van primero (antes se quedaban sin cupo de correo) y cada tarea falla por separado
  const paso = async (nombre, fn) => { try { return await fn(); } catch (e) { log("tarea diaria", nombre, e.message); avisarSA(`Patent-IA: falló la tarea diaria «${nombre}» (${e.message}).`); return "error"; } };
  const plazos = await paso("avisos de plazos", correosPlazos); const prueba = await paso("correos de prueba", correosPrueba); const cobro = await paso("correos de cobro", correosCobro);
  return { prueba, cobro, plazos };
}
app.post("/api/cron/diario", envolver(async (req, res) => {
  const clave = String(req.headers["x-clave-cron"] || req.query.clave || "");
  if (!CLAVE_CRON || clave.length !== CLAVE_CRON.length || !crypto.timingSafeEqual(Buffer.from(clave), Buffer.from(CLAVE_CRON))) return err(res, 403, "No autorizado.");
  const r = await correrDiarias(); res.json({ ok: true, ...(r ? { correos: r } : { yaHecho: true }) });
}));
// ECC: una sola marca por día para el despertador externo y el interno (antes podían correr a la vez y duplicar correos);
// si la tarea falla, la marca se quita para reintentar a los 20 minutos
async function correrDiarias() {
  const marca = "cron:" + hoyCO();
  const r = await q("insert into contador_correos(dia,n) values($1,0) on conflict(dia) do nothing returning dia", [marca]);
  if (!r.rows.length) return null;
  try { return await tareasDiarias(); } catch (e) { await q("delete from contador_correos where dia=$1", [marca]).catch(() => {}); throw e; }
}
/* Tareas diarias automáticas: el despertador de GitHub Actions mantiene el servidor despierto de 5 a. m. a 11 p. m.;
   cada 20 minutos se revisa si ya se hicieron hoy (desde las 7 a. m. de Bogotá). La marca queda en la base, así no se repiten tras un reinicio. */
async function revisarDiarias() {
  try {
    const hora = new Date(Date.now() - 5 * 3600e3).getUTCHours(); if (hora < 7) return;
    const n = await correrDiarias(); if (n) log("Tareas diarias hechas; correos:", JSON.stringify(n));
  } catch (e) { log("tareas diarias", e.message); avisarSA("Patent-IA: fallaron las tareas diarias (" + e.message + "); se reintentan en 20 minutos."); }
}

app.use((req, res) => err(res, 404, "No encontrado."));
// ECC: errores del cuerpo (JSON dañado o demasiado grande) también se responden en JSON y en español
app.use((e, req, res, next) => { if (res.headersSent) return next(e); if (e && e.type === "entity.too.large") return err(res, 413, "Lo que envió es demasiado grande."); if (e && e.type === "entity.parse.failed") return err(res, 400, "Datos dañados: recargue la página e intente de nuevo."); log("ERROR", req.method, req.path, e && (e.stack || e)); err(res, 500, "Ocurrió un error en el servidor. Intente de nuevo."); });
if (require.main === module) preparar().then(() => { app.listen(PUERTO, () => log(`Patent-IA servidor en el puerto ${PUERTO}`)); setTimeout(revisarDiarias, 60e3); setInterval(revisarDiarias, 20 * 60e3).unref(); }).catch(e => { console.error("No se pudo iniciar:", e); process.exit(1); });
module.exports = { plazosPorAvisar, conceptosPago, estadoPago, interpretarPlan, sumarMesFin, finMes, normEmpresa, IA_PAQUETES, phTrasPago, iaVigentes, temaPatentes, tomarIA, devolverIA, lotesIA };
