// Connecteur IA « Tâches » : serveur MCP (Cloudflare Worker).
// Adresse : https://<worker>/mcp/<jeton>  — le jeton (créé dans l'appli) désigne l'équipe et l'IA.
// Secret requis : SA_JSON = contenu du fichier JSON de compte de service Firebase (collé par le propriétaire).

const PROJECT = "taches-equipe";
const BASE = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
let cachedToken = null, cachedExp = 0;

/* ---------- Authentification Google (compte de service) ---------- */
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlStr = s => b64url(new TextEncoder().encode(s));
async function accessToken(env) {
  if (cachedToken && Date.now() < cachedExp - 60000) return cachedToken;
  const sa = JSON.parse(env.SA_JSON);
  const now = Math.floor(Date.now() / 1000);
  const head = b64urlStr(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64urlStr(JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/datastore", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(head + "." + body));
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=" + head + "." + body + "." + b64url(sig) });
  const j = await r.json();
  if (!j.access_token) throw new Error("Connexion à Firebase impossible");
  cachedToken = j.access_token; cachedExp = Date.now() + j.expires_in * 1000;
  return cachedToken;
}

/* ---------- Firestore REST ---------- */
function fromFs(v) {
  if (!v) return null;
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("nullValue" in v) return null;
  if ("mapValue" in v) return obj(v.mapValue.fields || {});
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(fromFs);
  return null;
}
const obj = f => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, fromFs(v)]));
function toFs(x) {
  if (x === null || x === undefined) return { nullValue: null };
  if (typeof x === "boolean") return { booleanValue: x };
  if (typeof x === "number") return Number.isInteger(x) ? { integerValue: String(x) } : { doubleValue: x };
  return { stringValue: String(x) };
}
const fields = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, toFs(v)]));
async function fs(env, method, path, body, query = "") {
  const r = await fetch(BASE + "/" + path + query, { method, headers: { authorization: "Bearer " + await accessToken(env), "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("Erreur base de données (" + r.status + ")");
  return r.json();
}
const getDoc = async (env, path) => { const d = await fs(env, "GET", path); return d ? { id: d.name.split("/").pop(), ...obj(d.fields || {}) } : null; };
async function list(env, path) {
  const out = []; let page = "";
  do {
    const d = await fs(env, "GET", path, null, "?pageSize=300" + (page ? "&pageToken=" + page : ""));
    for (const x of d?.documents || []) out.push({ id: x.name.split("/").pop(), ...obj(x.fields || {}) });
    page = d?.nextPageToken || "";
  } while (page);
  return out;
}
const setDoc = (env, path, o) => fs(env, "PATCH", path, { fields: fields(o) });
const updateDoc = (env, path, o) => fs(env, "PATCH", path, { fields: fields(o) }, "?" + Object.keys(o).map(k => "updateMask.fieldPaths=" + encodeURIComponent(k)).join("&") + "&currentDocument.exists=true");
const rid = (n = 12) => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => "abcdefghjkmnpqrstuvwxyz23456789"[b % 31]).join("");

/* ---------- Outils proposés à l'IA ---------- */
const TOOLS = [
  { name: "mes_taches", description: "Liste les tâches à faire confiées à moi (l'IA) dans l'équipe. À appeler en premier quand on me dit « fais mes tâches ».", inputSchema: { type: "object", properties: {} } },
  { name: "taches_equipe", description: "Liste toutes les tâches en cours de l'équipe, avec la personne à qui chacune est confiée.", inputSchema: { type: "object", properties: {} } },
  { name: "rendre_resultat", description: "Enregistre mon travail sur une tâche (texte complet du résultat). La tâche passe « à valider » et la personne qui l'a créée est prévenue.", inputSchema: { type: "object", properties: { id: { type: "string", description: "Identifiant de la tâche" }, resultat: { type: "string", description: "Le travail fait, prêt à l'emploi" } }, required: ["id", "resultat"] } },
  { name: "terminer_tache", description: "Marque une tâche comme faite (seulement si l'utilisateur le demande).", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "creer_tache", description: "Crée une tâche et la confie à un membre de l'équipe (par son nom). Échéance au format AAAA-MM-JJTHH:MM, heure locale.", inputSchema: { type: "object", properties: { titre: { type: "string" }, pour: { type: "string", description: "Nom du membre ; vide = moi-même" }, details: { type: "string" }, echeance: { type: "string" } }, required: ["titre"] } }
];

async function callTool(env, ctx, name, args) {
  const { eid, mid } = ctx;
  const P = (...p) => ["espaces", eid, ...p].join("/");
  const members = await list(env, P("membres"));
  const nameOf = id => members.find(m => m.id === id)?.name || "?";
  const fmt = t => `• [${t.id}] ${t.title}${t.due ? " — échéance " + t.due.replace("T", " ") : ""}${t.status === "review" ? " (déjà rendue, à valider)" : ""}\n  Pour : ${nameOf(t.assignee)} · Créée par : ${nameOf(t.by)}${t.note ? "\n  Détails : " + t.note : ""}`;
  const notify = (to, text, task) => to && setDoc(env, P("notifs", rid()), { to, text, task, at: Date.now(), read: false });
  const me = nameOf(mid);

  if (name === "mes_taches" || name === "taches_equipe") {
    const all = (await list(env, P("tasks"))).filter(t => t.status !== "done");
    const ts = name === "mes_taches" ? all.filter(t => t.assignee === mid) : all;
    if (!ts.length) return name === "mes_taches" ? `Aucune tâche à faire pour ${me}.` : "Aucune tâche en cours dans l'équipe.";
    return (name === "mes_taches" ? `Tâches confiées à ${me} :\n` : "Tâches en cours :\n") + ts.map(fmt).join("\n");
  }
  if (name === "rendre_resultat" || name === "terminer_tache") {
    const t = await getDoc(env, P("tasks", args.id));
    if (!t) throw new Error("Tâche introuvable : " + args.id);
    if (name === "rendre_resultat") {
      await updateDoc(env, P("tasks", t.id), { result: String(args.resultat || ""), status: "review" });
      const boss = t.by && members.find(m => m.id === t.by && m.kind !== "ia") ? t.by : members.find(m => m.role === "principal")?.id;
      await notify(boss, `✦ ${me} a fini : ${t.title} – à valider`, t.id);
      return `Résultat enregistré pour « ${t.title} ». ${nameOf(boss)} est prévenu·e.`;
    }
    await updateDoc(env, P("tasks", t.id), { status: "done", doneAt: Date.now() });
    return `« ${t.title} » est marquée comme faite.`;
  }
  if (name === "creer_tache") {
    const who = args.pour ? members.find(m => m.name.toLowerCase() === String(args.pour).trim().toLowerCase()) : members.find(m => m.id === mid);
    if (!who) throw new Error("Membre inconnu : " + args.pour + ". Membres : " + members.map(m => m.name).join(", "));
    const id = rid();
    await setDoc(env, P("tasks", id), { title: String(args.titre), note: String(args.details || ""), assignee: who.id, due: String(args.echeance || ""), remind: 15, status: "todo", by: mid, createdAt: Date.now(), result: "", doneAt: 0 });
    if (who.id !== mid && who.kind !== "ia") await notify(who.id, `📌 ${me} t'a confié : ${args.titre}`, id);
    return `Tâche créée et confiée à ${who.name} (id ${id}).`;
  }
  throw new Error("Outil inconnu : " + name);
}

/* ---------- Protocole MCP (HTTP « streamable », réponses JSON) ---------- */
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, GET, OPTIONS, DELETE" };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", ...CORS } });

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const m = url.pathname.match(/^\/mcp\/([a-z0-9]{16,64})\/?$/);
    if (!m) return new Response("Connecteur Tâches. Utilisez le lien personnel donné par l'appli.", { status: 404, headers: CORS });
    if (req.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST", ...CORS } });

    let ctx;
    try { const j = await getDoc(env, "jetons_ia/" + m[1]); if (!j) return json({ error: "Lien de connexion inconnu ou supprimé" }, 401); ctx = { eid: j.eid, mid: j.mid }; }
    catch (e) { return json({ error: e.message }, 500); }

    const msg = await req.json().catch(() => null);
    const handle = async r => {
      if (!r || r.jsonrpc !== "2.0") return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Requête invalide" } };
      if (r.id === undefined) return null; // notification
      const ok = result => ({ jsonrpc: "2.0", id: r.id, result });
      switch (r.method) {
        case "initialize": return ok({ protocolVersion: r.params?.protocolVersion || "2025-06-18", capabilities: { tools: {} },
          serverInfo: { name: "taches", version: "1.0.0" }, instructions: "Liste de tâches d'équipe. Pour « fais mes tâches » : appelle mes_taches, fais chaque tâche, puis rendre_resultat avec le travail complet." });
        case "ping": return ok({});
        case "tools/list": return ok({ tools: TOOLS });
        case "tools/call":
          try { return ok({ content: [{ type: "text", text: await callTool(env, ctx, r.params?.name, r.params?.arguments || {}) }] }); }
          catch (e) { return ok({ content: [{ type: "text", text: e.message }], isError: true }); }
        default: return { jsonrpc: "2.0", id: r.id, error: { code: -32601, message: "Méthode inconnue" } };
      }
    };
    if (Array.isArray(msg)) { const out = (await Promise.all(msg.map(handle))).filter(Boolean); return out.length ? json(out) : new Response(null, { status: 202, headers: CORS }); }
    const out = await handle(msg);
    return out ? json(out) : new Response(null, { status: 202, headers: CORS });
  }
};
