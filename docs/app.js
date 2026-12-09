import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { initializeAuth, inMemoryPersistence, indexedDBLocalPersistence, browserLocalPersistence, browserPopupRedirectResolver, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signOut, signInWithEmailAndPassword, createUserWithEmailAndPassword, sendPasswordResetEmail, updateProfile, signInAnonymously, linkWithCredential, linkWithPopup, EmailAuthProvider, signInWithCredential } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, doc, collection, setDoc, updateDoc, deleteDoc, getDoc, onSnapshot, arrayUnion } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig, MCP_BASE, APP_URL } from "./config.js";

window.__appStarted = true;
const app = initializeApp(firebaseConfig);
const storageOK = (() => { try { localStorage.setItem("_t", "1"); localStorage.removeItem("_t"); return !!window.indexedDB; } catch (e) { return false; } })();
const auth = initializeAuth(app, { persistence: storageOK ? [indexedDBLocalPersistence, browserLocalPersistence] : inMemoryPersistence });
if (!storageOK) setTimeout(() => { const b = document.createElement("div"); b.className = "warnbar"; b.innerHTML = "⚠️ Ton téléphone empêche l'appli d'enregistrer : tes tâches seront perdues en la fermant. Dans Chrome : ⋮ → Paramètres → Paramètres des sites → <b>Données sur l'appareil</b> → autoriser."; document.body.prepend(b); }, 500);
const fs = getFirestore(app);

const COLORS = ["#0f7b6c","#c2410c","#2563eb","#9333ea","#db2777","#ca8a04","#0891b2","#4d7c0f"];
let U = null, EID = null, espace = null;
let people = [], tasks = [], notifs = [], loaded = false, unsubs = [];
let filter = "all", tab = "todo", lastNotifIds = null;
const $ = s => document.querySelector(s);
const appUrl = () => APP_URL || (location.origin + location.pathname);

/* ---------- petits outils ---------- */
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === "class") e.className = v; else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(c));
  return e;
}
const rid = (n = 8) => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => "abcdefghjkmnpqrstuvwxyz23456789"[b % 31]).join("");
const byId = id => people.find(p => p.id === id);
const me = () => people.find(p => p.uid && U && p.uid === U.uid);
const initials = n => (n || "?").trim().split(/\s+/).map(w => w[0]).slice(0, 2).join("").toUpperCase();
const P = (...parts) => ["espaces", EID, ...parts].join("/");
const D = path => doc(fs, path);

function avatar(p, cls = "") {
  if (!p) return el("div", { class: "av " + cls, style: "background:#999" }, "?");
  const a = el("div", { class: "av " + cls + (p.kind === "ia" ? " ia" : ""), style: p.kind === "ia" ? "" : "background:" + (p.color || "#999") }, p.kind === "ia" ? "✦" : initials(p.name));
  if (p.role === "principal" && !cls.includes("sm")) a.append(el("span", { class: "crown" }, "👑"));
  return a;
}
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("show"), 3500); }
function sysNotify(title, body) { try { if ("Notification" in window && Notification.permission === "granted") new Notification(title, { body, icon: "icon.svg" }); } catch (e) {} }
function copy(text) { navigator.clipboard.writeText(text).then(() => toast("Copié ✓"), () => toast("Copie impossible")); }
async function shareOrCopy(title, text, url) {
  if (navigator.share) { try { await navigator.share({ title, text, url }); return; } catch (e) { if (e.name === "AbortError") return; } }
  copy(url ? text + " " + url : text);
}

/* ---------- dates ---------- */
const dayStart = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
function fmtDue(iso) {
  if (!iso) return "";
  const d = new Date(iso), diff = (dayStart(d) - dayStart(new Date())) / 864e5;
  const h = d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  if (diff === 0) return "Aujourd'hui " + h; if (diff === 1) return "Demain " + h; if (diff === -1) return "Hier " + h;
  return d.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" }) + " " + h;
}
const pad = n => String(n).padStart(2, "0");
const localISO = d => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes());
/* rappels : [{m: minutes avant l'échéance} | {at: "AAAA-MM-JJTHH:MM"}] */
const rappelsOf = t => Array.isArray(t.rappels) ? t.rappels : (t.due && t.remind != null && t.remind !== "" ? [{ m: +t.remind }] : []);
const rapAt = (r, due) => r.at ? new Date(r.at) : (due ? new Date(new Date(due) - r.m * 60e3) : null);
function rapLabel(r) {
  if (r.at) return "Le " + fmtDue(r.at);
  const m = r.m; if (!m) return "À l'heure";
  const [n, u] = m % 10080 === 0 ? [m / 10080, "semaine"] : m % 1440 === 0 ? [m / 1440, "jour"] : m % 60 === 0 ? [m / 60, "h"] : [m, "min"];
  return n + " " + u + (u.length > 3 && n > 1 ? "s" : "") + " avant";
}
function rappelsEditor(list, getDue) {
  const box = el("div", { class: "raps" });
  const draw = () => {
    const due = getDue(), rows = list.map((r, i) => {
      const at = rapAt(r, due);
      return el("div", { class: "rap" }, el("span", {}, "🔔 " + rapLabel(r)), el("small", {}, at ? "→ " + fmtDue(localISO(at)) : "(mets une date)"),
        el("button", { type: "button", class: "rapx", "aria-label": "Retirer", onclick: () => { list.splice(i, 1); draw(); } }, "✕"));
    });
    const add = el("button", { type: "button", class: "rapadd", onclick: () => { add.replaceWith(panel()); } }, "+ Ajouter un rappel");
    box.replaceChildren(...rows, add);
  };
  const push = r => { if (!list.some(x => JSON.stringify(x) === JSON.stringify(r))) list.push(r); list.sort((a, b) => (rapAt(a, getDue()) || 0) - (rapAt(b, getDue()) || 0)); draw(); };
  const panel = () => {
    const due = getDue();
    const quick = [[0, "À l'heure"], [5, "5 min"], [15, "15 min"], [30, "30 min"], [60, "1 h"], [120, "2 h"], [1440, "1 jour"], [10080, "1 semaine"]];
    const n = el("input", { class: "fld num", type: "number", min: "1", max: "999", value: "10", inputmode: "numeric" });
    const unit = el("select", { class: "fld" }, ...[[1, "min"], [60, "heures"], [1440, "jours"], [10080, "sem."]].map(([v, l]) => el("option", { value: v }, l)));
    const step = k => () => { n.value = Math.max(1, (+n.value || 0) + k); };
    const exact = el("input", { class: "fld", type: "datetime-local", value: due ? localISO(new Date(new Date(due) - 36e5)) : localISO(new Date(Date.now() + 36e5)) });
    return el("div", { class: "rappanel" },
      due ? el("div", {}, el("label", {}, "Avant l'échéance"), el("div", { class: "chips" }, ...quick.map(([m, l]) => el("button", { type: "button", class: "chip", onclick: () => push({ m }) }, l))),
        el("label", {}, "Ou précisément"),
        el("div", { class: "rapcust" }, el("button", { type: "button", class: "stp", onclick: step(-1) }, "−"), n, el("button", { type: "button", class: "stp", onclick: step(1) }, "+"), unit,
          el("button", { type: "button", class: "chip on", onclick: () => push({ m: Math.max(1, +n.value || 1) * +unit.value }) }, "OK"))) : el("p", { class: "note" }, "Mets une date dans « Quand ? » pour les rappels « avant ». Sinon, choisis un moment exact :"),
      el("label", {}, "À un moment exact"),
      el("div", { class: "rapcust" }, exact, el("button", { type: "button", class: "chip on", onclick: () => exact.value && push({ at: exact.value }) }, "OK")),
      el("button", { type: "button", class: "linkb", onclick: draw }, "Fermer"));
  };
  draw(); box.redraw = draw;
  return box;
}
function presetDate(k) {
  const d = new Date();
  if (k === "today") d.setHours(Math.max(d.getHours() + 1, 18), 0, 0, 0);
  if (k === "tomorrow") { d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); }
  if (k === "monday") { d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7)); d.setHours(9, 0, 0, 0); }
  return localISO(d);
}

/* ---------- connexion ---------- */
let pendingName = "";
let apkFlag = document.referrer.startsWith("android-app://") || location.search.includes("src=apk");
try { if (apkFlag) sessionStorage.setItem("apk", "1"); else apkFlag = sessionStorage.getItem("apk") === "1"; } catch (e) {}
const inApk = () => apkFlag;
const myName = () => (U.isAnonymous && !pendingName ? "Moi" : U.displayName || pendingName || (U.email || "Moi").split("@")[0]).split(" ")[0];
const showLogin = on => { $("#loginView").classList.toggle("hidden", !on); if (on) $("#loginMsg").textContent = ""; };
$("#loginBtn").onclick = () => showLogin(true);
$("#lgClose").onclick = () => showLogin(false);
async function afterLink(name) {
  showLogin(false); refreshLoginBtn();
  const n = (name || U.displayName || (U.email || "").split("@")[0] || "Moi").split(" ")[0];
  if (name) await updateProfile(U, { displayName: name }).catch(() => {});
  if (EID) await updateDoc(D("espaces/" + EID + "/membres/u_" + U.uid), { name: n, email: U.email || "" }).catch(() => {});
  toast("Connecté·e ✓ Tes tâches sont gardées.");
}
const refreshLoginBtn = () => $("#loginBtn").classList.toggle("hidden", !(U && U.isAnonymous));
if (inApk()) { $("#googleBtn").remove(); document.querySelector(".or")?.remove(); }
$("#googleBtn")?.addEventListener("click", async () => {
  const prov = new GoogleAuthProvider(), R = browserPopupRedirectResolver;
  try { if (U && U.isAnonymous) { await linkWithPopup(U, prov, R); await afterLink(); } else { await signInWithPopup(auth, prov, R); showLogin(false); } }
  catch (e) {
    if (e.code === "auth/credential-already-in-use") { const c = GoogleAuthProvider.credentialFromError(e); if (c) { await signInWithCredential(auth, c); showLogin(false); } }
    else if (e.code !== "auth/popup-closed-by-user" && e.code !== "auth/cancelled-popup-request") $("#loginMsg").textContent = "Google ne marche pas ici : utilise ton e-mail.";
  }
});
$("#mailForm").onsubmit = async ev => {
  ev.preventDefault();
  const mail = $("#lgMail").value.trim(), pass = $("#lgPass").value, msg = $("#loginMsg");
  pendingName = $("#lgName").value.trim();
  msg.textContent = "Connexion…";
  if (U && U.isAnonymous) {
    try { await linkWithCredential(U, EmailAuthProvider.credential(mail, pass)); await afterLink(pendingName); return; }
    catch (e) { if (e.code !== "auth/email-already-in-use" && e.code !== "auth/credential-already-in-use") { msg.textContent = errMsg(e); return; } }
    try { await signInWithEmailAndPassword(auth, mail, pass); showLogin(false); }
    catch (e) { msg.textContent = ["auth/invalid-credential", "auth/wrong-password", "auth/invalid-login-credentials"].includes(e.code) ? "Ce compte existe déjà : mot de passe incorrect." : errMsg(e); }
    return;
  }
  try { await signInWithEmailAndPassword(auth, mail, pass); showLogin(false); return; }
  catch (e) { if (!["auth/invalid-credential", "auth/user-not-found", "auth/invalid-login-credentials"].includes(e.code)) { msg.textContent = errMsg(e); return; } }
  try {
    const c = await createUserWithEmailAndPassword(auth, mail, pass);
    if (pendingName) await updateProfile(c.user, { displayName: pendingName });
    showLogin(false);
  } catch (e) { msg.textContent = e.code === "auth/email-already-in-use" ? "Mot de passe incorrect." : errMsg(e); }
};
$("#lgForgot").onclick = async () => {
  const mail = $("#lgMail").value.trim();
  if (!mail) { $("#loginMsg").textContent = "Écris d'abord ton e-mail."; return; }
  try { await sendPasswordResetEmail(auth, mail); $("#loginMsg").textContent = "E-mail envoyé : suis le lien pour choisir un nouveau mot de passe."; }
  catch (e) { $("#loginMsg").textContent = errMsg(e); }
};
const errMsg = e => ({ "auth/invalid-email": "E-mail invalide.", "auth/weak-password": "Mot de passe trop court (6 caractères min.).", "auth/too-many-requests": "Trop d'essais, réessaie dans quelques minutes.", "auth/operation-not-allowed": "Connexion par e-mail pas encore activée.", "auth/network-request-failed": "Pas de connexion internet." }[e.code] || "Erreur : " + (e.code || e.message));
let authSeen = false;
setTimeout(() => { const b = $("#boot"); if (b && !U) { b.innerHTML += "<div style='font-size:13px;margin:10px 20px;color:#e88'>Le serveur ne répond pas (étape : " + (authSeen ? "données" : "identification") + "). Envoie une capture à Claude.</div>"; } }, 16000);
setTimeout(() => { if (!authSeen) { const b = $("#boot"); if (b) b.firstChild && (b.firstChild.textContent = "Démarrage…"); signInAnonymously(auth).catch(e => { if (b) { b.innerHTML = ""; b.append("Impossible de démarrer (" + (e.code || e.message) + "). ", Object.assign(document.createElement("button"), { textContent: "Réessayer", className: "lgbtn", onclick: () => location.reload() })); } }); } }, 7000);
async function startAnon() {
  try { await signInAnonymously(auth); }
  catch (e) {
    const b = $("#boot") || document.body.appendChild(Object.assign(document.createElement("div"), { id: "boot" }));
    b.innerHTML = "";
    b.append("Impossible de démarrer (" + (e.code || e.message) + "). ", Object.assign(document.createElement("button"), { textContent: "Réessayer", className: "lgbtn", onclick: () => location.reload() }));
  }
}

onAuthStateChanged(auth, async user => {
  U = user; authSeen = true;
  unsubs.forEach(f => f()); unsubs = [];
  if (!user) { $("#appView").classList.add("hidden"); startAnon(); return; }
  $("#boot")?.remove(); refreshLoginBtn(); $("#appView").classList.remove("hidden");
  try { await enterEspace(); } catch (e) { console.error(e); toast("Erreur de chargement : " + (e.code || e.message)); }
});

async function enterEspace() {
  const uref = D("users/" + U.uid);
  const usnap = await getDoc(uref);
  let udata = usnap.exists() ? usnap.data() : { espaces: [] };

  // Lien d'invitation : ?join=<espace>.<code>
  const join = new URLSearchParams(location.search).get("join");
  if (join && join.includes(".")) {
    const [jeid, code] = join.split(".");
    history.replaceState(null, "", location.pathname);
    try {
      const inv = await getDoc(D("espaces/" + jeid + "/invites/" + code));
      if (!inv.exists()) throw new Error("Lien d'invitation expiré");
      await setDoc(D("espaces/" + jeid + "/acces/" + U.uid), { code, at: Date.now() });
      const esp = (await getDoc(D("espaces/" + jeid))).data();
      await setDoc(D("espaces/" + jeid + "/membres/u_" + U.uid), {
        name: myName(), kind: "humain", role: "membre", email: U.email || "",
        color: COLORS[Math.floor(Math.random() * COLORS.length)], uid: U.uid, createdAt: Date.now()
      }, { merge: true });
      udata.espaces = [...(udata.espaces || []).filter(e => e.id !== jeid), { id: jeid, name: esp.name }];
      udata.last = jeid;
      await setDoc(uref, udata, { merge: true });
      toast("Bienvenue dans « " + esp.name + " » 👋");
    } catch (e) { toast(e.message || "Invitation refusée"); }
  }

  // Premier lancement : création de l'espace de l'utilisateur
  if (!udata.espaces || !udata.espaces.length) {
    const eid = rid(10), first = myName(), ename = U.isAnonymous ? "Mes tâches" : "Équipe de " + first;
    await setDoc(D("espaces/" + eid), { name: ename, owner: U.uid, createdAt: Date.now() });
    await setDoc(D("espaces/" + eid + "/acces/" + U.uid), { code: "owner", at: Date.now() });
    await setDoc(D("espaces/" + eid + "/membres/u_" + U.uid), { name: first, kind: "humain", role: "principal", email: U.email || "", color: COLORS[0], uid: U.uid, createdAt: Date.now() });
    await setDoc(D("espaces/" + eid + "/membres/ia_claude"), { name: "Claude", kind: "ia", role: "membre", email: "", color: "#6d5dfc", createdAt: Date.now() + 1 });
    udata = { espaces: [{ id: eid, name: ename }], last: eid };
    await setDoc(uref, udata, { merge: true });
  }
  openEspace(udata.last && udata.espaces.some(e => e.id === udata.last) ? udata.last : udata.espaces[0].id);
}

function openEspace(eid) {
  unsubs.forEach(f => f()); unsubs = [];
  EID = eid; people = []; tasks = []; notifs = []; loaded = false; lastNotifIds = null; filter = "all";
  setDoc(D("users/" + U.uid), { last: eid }, { merge: true }).catch(() => {});
  const err = e => toast("Accès refusé à cet espace (" + (e.code || "") + ")");
  unsubs.push(onSnapshot(D("espaces/" + eid), s => { espace = s.data() || {}; render(); }, err));
  unsubs.push(onSnapshot(collection(fs, P("membres")), s => { people = s.docs.map(d => ({ id: d.id, ...d.data() })); render(); }, err));
  unsubs.push(onSnapshot(collection(fs, P("tasks")), s => { tasks = s.docs.map(d => ({ id: d.id, ...d.data() })); loaded = true; render(); remindTick(); }, err));
  unsubs.push(onSnapshot(collection(fs, P("notifs")), s => {
    notifs = s.docs.map(d => ({ id: d.id, ...d.data() }));
    const m = me();
    if (lastNotifIds && m) for (const n of notifs) if (n.to === m.id && !n.read && !lastNotifIds.has(n.id)) { toast(n.text); sysNotify("Tâches", n.text); }
    lastNotifIds = new Set(notifs.map(n => n.id)); render();
  }, () => {}));
}

/* ---------- affichage ---------- */
function render() {
  if (!U) return;
  const m = me();
  $("#hello").textContent = m ? "Bonjour " + m.name : "";
  $("#espName").textContent = espace?.name || "";
  const unread = notifs.filter(n => m && n.to === m.id && !n.read).length;
  $("#bellCount").textContent = unread ? String(unread) : "";
  renderPeople(); renderList();
}
function renderPeople() {
  const box = $("#people"); box.replaceChildren();
  box.append(el("button", { class: "pp" + (filter === "all" ? " on" : ""), onclick: () => { filter = "all"; render(); } }, el("div", { class: "av all" }, "Tous"), el("span", {}, "Tout")));
  const sorted = [...people].sort((a, b) => (a.role === "principal" ? -1 : b.role === "principal" ? 1 : 0) || (a.createdAt || 0) - (b.createdAt || 0));
  for (const p of sorted) {
    const n = tasks.filter(t => t.assignee === p.id && t.status !== "done").length;
    const a = avatar(p); if (n) a.append(el("span", { class: "dot" }, String(n)));
    box.append(el("button", { class: "pp" + (filter === p.id ? " on" : ""), onclick: () => { if (filter === p.id) openPerson(p); else { filter = p.id; render(); } } }, a, el("span", {}, p.id === me()?.id ? "Moi" : p.name)));
  }
  box.append(el("button", { class: "pp", onclick: () => openAdd(), "aria-label": "Ajouter un intervenant" }, el("div", { class: "av plus" }, "+"), el("span", {}, "Ajouter")));
}
function renderList() {
  const L = $("#list"); L.replaceChildren();
  if (!loaded) { L.append(el("p", { class: "empty" }, "Chargement des tâches…")); return; }
  let ts = tasks.filter(t => filter === "all" || t.assignee === filter);
  if (tab === "done") {
    ts = ts.filter(t => t.status === "done").sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
    if (!ts.length) return L.append(el("p", { class: "empty" }, el("div", {}, "🌱"), "Rien de terminé pour l'instant."));
    ts.forEach(t => L.append(taskRow(t))); return;
  }
  ts = ts.filter(t => t.status !== "done");
  if (!ts.length) return L.append(el("p", { class: "empty" }, el("div", {}, "✨"), "Aucune tâche. Écris-en une en bas de l'écran."));
  const now = new Date(), t1 = new Date(+dayStart(now) + 864e5);
  const g = { review: [], late: [], today: [], soon: [], none: [] };
  for (const t of ts) {
    if (t.status === "review") g.review.push(t);
    else if (!t.due) g.none.push(t);
    else { const d = new Date(t.due); if (d < now) g.late.push(t); else if (d < t1) g.today.push(t); else g.soon.push(t); }
  }
  const sortD = a => a.sort((x, y) => new Date(x.due) - new Date(y.due));
  const sec = (label, arr, cls = "") => { if (!arr.length) return; L.append(el("div", { class: "grp " + cls }, label)); arr.forEach(t => L.append(taskRow(t))); };
  sec("À valider", g.review); sec("En retard", sortD(g.late), "late"); sec("Aujourd'hui", sortD(g.today));
  sec("Bientôt", sortD(g.soon)); sec("Sans date", g.none.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)));
}
function taskRow(t) {
  const p = byId(t.assignee), done = t.status === "done";
  const late = t.due && !done && new Date(t.due) < new Date();
  const meta = el("div", { class: "meta" });
  if (t.due) meta.append(el("span", { class: late ? "late" : "" }, "🗓 " + fmtDue(t.due)));
  if (t.status === "review") meta.append(el("span", { class: "tag" }, "Réponse de l'IA · à valider"));
  if (p) meta.append(el("span", {}, "→ " + (p.id === me()?.id ? "moi" : p.name)));
  return el("div", { class: "task" + (done ? " dn" : "") },
    el("button", { class: "chk" + (done ? " done" : ""), "aria-label": done ? "Remettre à faire" : "Marquer fait", onclick: e => { e.stopPropagation(); toggleDone(t); } }, done ? "✓" : ""),
    el("div", { class: "tx", onclick: () => openTask(t), role: "button", tabindex: "0" }, el("div", { class: "tt" }, t.title), meta),
    p ? avatar(p, "sm") : null);
}

/* ---------- feuilles ---------- */
function openSheet(...kids) { $("#sheet").replaceChildren(el("div", { class: "grab" }), ...kids); $("#ov").classList.add("open"); }
function closeSheet() { $("#ov").classList.remove("open"); }
$("#ov").addEventListener("click", e => { if (e.target.id === "ov") closeSheet(); });
document.addEventListener("keydown", e => { if (e.key === "Escape") closeSheet(); });
const row = (...k) => el("div", { class: "row" }, ...k);
const cancelBtn = (t = "Annuler") => el("button", { class: "btn", onclick: closeSheet }, t);
function confirmBtn(label, sureLabel, action) {
  const b = el("button", { class: "btn del", onclick: async () => { if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = sureLabel; return; } await action(); } }, label);
  return b;
}

function personPicker(selected, onPick) {
  const box = el("div", { class: "pick" });
  const draw = () => box.replaceChildren(...people.map(p => el("button", { type: "button", class: "pp" + (selected === p.id ? " on" : ""), onclick: () => { selected = p.id; onPick(p.id); draw(); } }, avatar(p), el("span", {}, p.id === me()?.id ? "Moi" : p.name))));
  draw(); return box;
}

function aiPrompt(t) {
  return "On m'a confié cette tâche dans mon équipe. Fais-la directement et complètement, en français simple, sans préambule. Si elle demande une action hors de ta portée (appeler, se déplacer, payer, publier), donne le plan précis et le texte prêt à l'emploi.\n\nTâche : " + t.title + (t.note ? "\nDétails : " + t.note : "") + (t.due ? "\nÉchéance : " + fmtDue(t.due) : "");
}

function openTask(t, presetTitle = "") {
  const isNew = !t;
  const d = t ? { ...t } : { title: presetTitle, note: "", assignee: filter !== "all" ? filter : (me()?.id || people[0]?.id || ""), due: localISO(new Date()), rappels: [], status: "todo" };
  const title = el("input", { class: "fld", value: d.title || "", placeholder: "Quoi faire ?" });
  const note = el("textarea", { class: "fld", placeholder: "Détails (facultatif)" }); note.value = d.note || "";
  const due = el("input", { class: "fld", type: "datetime-local", value: d.due || "" });
  const chipsBox = el("div", { class: "chips" });
  const presets = [["now", "Maintenant"], ["today", "Ce soir"], ["tomorrow", "Demain 9h"], ["monday", "Lundi 9h"], ["none", "Sans date"]];
  const drawChips = () => chipsBox.replaceChildren(...presets.map(([k, l]) => el("button", { type: "button", class: "chip" + ((k === "none" && !due.value) ? " on" : ""), onclick: () => { due.value = k === "none" ? "" : k === "now" ? localISO(new Date()) : presetDate(k); drawChips(); raps.redraw(); } }, l)));
  due.addEventListener("change", () => { drawChips(); raps.redraw(); });
  const rlist = rappelsOf(d).map(r => ({ ...r }));
  const raps = rappelsEditor(rlist, () => due.value); drawChips();
  const picker = personPicker(d.assignee, id => { d.assignee = id; });

  const save = el("button", { class: "btn pri", onclick: async () => {
    const v = title.value.trim(); if (!v) { title.focus(); return; }
    save.disabled = true;
    const prev = t?.assignee, id = t?.id || rid(12);
    const nt = { title: v, note: note.value.trim(), assignee: d.assignee || "", due: due.value || "", rappels: rlist, remind: rlist.find(r => r.m != null)?.m ?? null,
      status: t?.status || "todo", by: t?.by || me()?.id || "", createdAt: t?.createdAt || Date.now(), result: t?.result || "", doneAt: t?.doneAt || 0 };
    try { await setDoc(D(P("tasks", id)), nt); } catch (e) { toast("Pas enregistré (" + (e.code || "") + ")"); save.disabled = false; return; }
    closeSheet();
    if (nt.assignee && nt.assignee !== prev) notifyAssign({ ...nt, id });
    toast(isNew ? "Tâche ajoutée ✓" : "Enregistré ✓");
  } }, isNew ? "Ajouter" : "Enregistrer");

  const kids = [el("h2", {}, isNew ? "Nouvelle tâche" : "Tâche"), title, el("label", {}, "Pour qui ?"), picker,
    el("label", {}, "Quand ?"), chipsBox, el("div", { style: "height:8px" }), due, el("label", {}, "Rappels"), raps, el("label", {}, "Détails"), note];

  if (t) {
    const p = byId(t.assignee);
    if (t.result) {
      kids.push(el("label", {}, "Réponse de l'IA"), el("div", { class: "result" }, t.result));
      kids.push(row(el("button", { class: "btn", onclick: () => copy(t.result) }, "Copier"),
        t.status === "review" ? el("button", { class: "btn pri", onclick: () => { toggleDone(t, true); closeSheet(); } }, "Valider ✓") : null));
    }
    if (t.status !== "done") kids.push(el("label", {}, "Faire avec mon IA"), aiBox(t, p));
    if (t.due) kids.push(el("label", {}, "Ajouter à mon agenda"), calButtons(t));
  }
  kids.push(row(cancelBtn(), save));
  if (t) kids.push(row(confirmBtn("Supprimer", "Toucher encore pour supprimer", async () => { try { await deleteDoc(D(P("tasks", t.id))); closeSheet(); toast("Supprimée"); } catch (e) { toast("Refusé"); } })));
  openSheet(...kids);
  if (isNew) setTimeout(() => title.focus(), 50);
}

function aiBox(t, p) {
  const q = encodeURIComponent(aiPrompt(t));
  const paste = el("textarea", { class: "fld hidden", placeholder: "Colle ici la réponse de ton IA" });
  const saveRes = el("button", { class: "btn pri hidden", onclick: async () => {
    const v = paste.value.trim(); if (!v) return;
    try { await updateDoc(D(P("tasks", t.id)), { result: v, status: "review" }); closeSheet(); toast("Réponse enregistrée ✓"); } catch (e) { toast("Refusé"); }
  } }, "Enregistrer la réponse");
  const showPaste = () => { paste.classList.remove("hidden"); saveRes.classList.remove("hidden"); };
  return el("div", {},
    el("div", { class: "ai" },
      el("a", { class: "btn", href: "https://claude.ai/new?q=" + q, target: "_blank", rel: "noopener", onclick: showPaste }, "✦ Claude"),
      el("a", { class: "btn", href: "https://chatgpt.com/?q=" + q, target: "_blank", rel: "noopener", onclick: showPaste }, "ChatGPT")),
    el("p", { class: "note" }, "Ouvre ton IA avec la tâche déjà écrite (avec ton propre abonnement). Reviens ensuite coller sa réponse."),
    paste, saveRes);
}

function openAdd() {
  openSheet(el("h2", {}, "Ajouter quelqu'un"),
    row(el("button", { class: "btn pri", onclick: inviteSheet }, "🙂 Inviter une personne")),
    el("p", { class: "note" }, "Tu envoies un lien. La personne se connecte avec Google et rejoint ton équipe."),
    row(el("button", { class: "btn", onclick: () => openPerson(null, "ia") }, "✦ Ajouter une IA")),
    el("p", { class: "note" }, "Une IA reçoit des tâches comme les autres. Elle peut les faire depuis l'abonnement Claude ou ChatGPT de quelqu'un de l'équipe."),
    row(el("button", { class: "btn", onclick: () => openPerson(null, "humain") }, "Ajouter une personne sans compte")),
    el("p", { class: "note" }, "Pour quelqu'un qui n'utilise pas l'appli : tu suis ses tâches à sa place."),
    row(cancelBtn()));
}

async function inviteSheet() {
  const code = rid(10);
  try { await setDoc(D(P("invites", code)), { by: U.uid, at: Date.now() }); }
  catch (e) { toast("Impossible de créer l'invitation"); return; }
  const link = appUrl() + "?join=" + EID + "." + code;
  openSheet(el("h2", {}, "Lien d'invitation"), el("div", { class: "code" }, link),
    row(el("button", { class: "btn", onclick: () => copy(link) }, "Copier"),
      el("button", { class: "btn pri", onclick: () => shareOrCopy("Rejoins mon équipe", "Rejoins mon équipe sur Tâches :", link) }, "Envoyer…")),
    el("p", { class: "note" }, "Envoie-le par WhatsApp, SMS ou email. Le lien marche pour plusieurs personnes ; supprime-le depuis « Équipe » quand tu veux."),
    row(cancelBtn("Fermer")));
}

function openPerson(p, kindNew) {
  const isNew = !p;
  const name = el("input", { class: "fld", placeholder: "Nom", value: p?.name || (kindNew === "ia" ? "Claude" : "") });
  const email = el("input", { class: "fld", type: "email", placeholder: "email (facultatif)", value: p?.email || "" });
  const kind = p?.kind || kindNew || "humain";
  const save = el("button", { class: "btn pri", onclick: async () => {
    const v = name.value.trim(); if (!v) { name.focus(); return; }
    const id = p?.id || (kind === "ia" ? "ia_" : "p_") + rid(8);
    const data = { name: v, email: email.value.trim(), kind, role: p?.role || "membre", color: p?.color || COLORS[people.length % COLORS.length], createdAt: p?.createdAt || Date.now() };
    try { await setDoc(D(P("membres", id)), data, { merge: true }); closeSheet(); toast(isNew ? v + " ajouté·e ✓" : "Enregistré ✓"); } catch (e) { toast("Refusé"); }
  } }, isNew ? "Ajouter" : "Enregistrer");
  const kids = [el("h2", {}, isNew ? (kind === "ia" ? "Nouvelle IA" : "Nouvelle personne") : p.name), el("label", {}, "Nom"), name];
  if (kind !== "ia") kids.push(el("label", {}, "Email"), email);
  if (p && kind === "ia") kids.push(el("label", {}, "Connecter son IA (abonnement Claude ou ChatGPT)"), connectBox(p));
  kids.push(row(cancelBtn(), save));
  if (p && p.role !== "principal" && p.uid !== U.uid) kids.push(row(confirmBtn("Retirer de l'équipe", "Toucher encore pour retirer " + p.name, async () => {
    try { await deleteDoc(D(P("membres", p.id))); if (p.uid) await deleteDoc(D(P("acces", p.uid))).catch(() => {}); if (filter === p.id) filter = "all"; closeSheet(); toast("Retiré"); } catch (e) { toast("Refusé"); }
  })));
  if (p && p.uid === U.uid && !U.isAnonymous) kids.push(row(el("button", { class: "btn", onclick: () => { closeSheet(); signOut(auth); } }, "Se déconnecter")));
  openSheet(...kids);
}

function connectBox(p) {
  const box = el("div", {});
  if (!MCP_BASE) { box.append(el("p", { class: "note" }, "Bientôt : un lien à ajouter dans Claude ou ChatGPT pour que l'IA lise et fasse ses tâches toute seule. En attendant, utilise le bouton « Faire avec mon IA » dans chaque tâche.")); return box; }
  box.append(el("button", { class: "btn", onclick: async () => {
    const token = rid(24);
    try { await setDoc(D("jetons_ia/" + token), { eid: EID, mid: p.id, by: U.uid, at: Date.now() }); }
    catch (e) { toast("Refusé"); return; }
    const url = MCP_BASE + "/mcp/" + token;
    box.replaceChildren(el("div", { class: "code" }, url), row(el("button", { class: "btn pri", onclick: () => copy(url) }, "Copier le lien")),
      el("p", { class: "note" }, "Claude : claude.ai → Paramètres → Connecteurs → Ajouter un connecteur personnalisé → colle ce lien."),
      el("p", { class: "note" }, "ChatGPT : Paramètres → Applications → Créer (serveur MCP personnalisé) → colle ce lien."),
      el("p", { class: "note" }, "Ensuite, dis à ton IA : « fais mes tâches ». Garde ce lien pour toi : il donne accès aux tâches de l'équipe."));
  } }, "Créer mon lien de connexion"));
  return box;
}

function openEquipe() {
  const isOwn = espace?.owner === U.uid;
  const name = el("input", { class: "fld", value: espace?.name || "" });
  const kids = [el("h2", {}, "Équipe"), el("label", {}, "Nom de l'équipe"), name];
  if (isOwn) kids.push(row(el("button", { class: "btn", onclick: async () => {
    const v = name.value.trim(); if (!v) return;
    try { await updateDoc(D("espaces/" + EID), { name: v }); toast("Renommée ✓"); } catch (e) { toast("Refusé"); }
  } }, "Renommer")));
  kids.push(row(el("button", { class: "btn pri", onclick: inviteSheet }, "Inviter quelqu'un")));
  kids.push(row(el("button", { class: "btn", onclick: async () => {
    const eid = rid(10), first = me()?.name || "Moi";
    try {
      await setDoc(D("espaces/" + eid), { name: "Nouvelle équipe", owner: U.uid, createdAt: Date.now() });
      await setDoc(D("espaces/" + eid + "/acces/" + U.uid), { code: "owner", at: Date.now() });
      await setDoc(D("espaces/" + eid + "/membres/u_" + U.uid), { name: first, kind: "humain", role: "principal", email: U.email || "", color: COLORS[0], uid: U.uid, createdAt: Date.now() });
      await setDoc(D("users/" + U.uid), { espaces: arrayUnion({ id: eid, name: "Nouvelle équipe" }) }, { merge: true });
      closeSheet(); openEspace(eid); toast("Nouvelle équipe créée");
    } catch (e) { toast("Refusé"); }
  } }, "+ Créer une autre équipe")));
  getDoc(D("users/" + U.uid)).then(s => {
    const list = (s.data()?.espaces || []).filter(e => e.id !== EID);
    if (list.length) $("#sheet").insertBefore(el("div", {}, el("label", {}, "Mes autres équipes"),
      ...list.map(e => row(el("button", { class: "btn", onclick: () => { closeSheet(); openEspace(e.id); } }, e.name)))), $("#sheet").lastChild);
  });
  kids.push(row(cancelBtn("Fermer")));
  openSheet(...kids);
}

function openNotifs() {
  const m = me(); if (!m) return;
  const mine = notifs.filter(n => n.to === m.id).sort((a, b) => b.at - a.at).slice(0, 40);
  const kids = [el("h2", {}, "Notifications")];
  if (!mine.length) kids.push(el("p", { class: "empty" }, "Rien de neuf."));
  for (const n of mine) { const t = tasks.find(x => x.id === n.task);
    kids.push(el("div", { class: "nf" + (n.read ? "" : " unread"), onclick: () => { if (t) openTask(t); } }, el("div", {}, n.read ? "•" : "🔵"),
      el("div", {}, el("div", { class: "t" }, n.text), el("div", { class: "w" }, new Date(n.at).toLocaleString("fr-FR", { weekday: "short", hour: "2-digit", minute: "2-digit" }))))); }
  if ("Notification" in window && Notification.permission === "default") kids.push(row(el("button", { class: "btn", onclick: async () => { try { await Notification.requestPermission(); } catch (e) {} } }, "Activer les alertes de l'appareil")));
  kids.push(row(cancelBtn("Fermer")));
  openSheet(...kids);
  mine.filter(n => !n.read).forEach(n => updateDoc(D(P("notifs", n.id)), { read: true }).catch(() => {}));
}

/* ---------- actions ---------- */
async function toggleDone(t, force) {
  const done = force || t.status !== "done";
  try { await updateDoc(D(P("tasks", t.id)), done ? { status: "done", doneAt: Date.now() } : { status: "todo", doneAt: 0 }); } catch (e) { toast("Refusé"); return; }
  if (done) { toast("Bravo ✓"); const by = byId(t.by); if (by && by.id !== me()?.id && by.kind !== "ia") addNotif(by.id, "✅ " + (me()?.name || "Quelqu'un") + " a terminé : " + t.title, t.id); }
}
async function addNotif(to, text, task) { try { await setDoc(D(P("notifs", rid(12))), { to, text, task, at: Date.now(), read: false }); } catch (e) {} }
function notifyAssign(t) {
  const p = byId(t.assignee); if (!p || p.id === me()?.id) return;
  addNotif(p.id, "📌 " + (me()?.name || "On") + " t'a confié : " + t.title + (t.due ? " (" + fmtDue(t.due) + ")" : ""), t.id);
}

/* ---------- agenda ---------- */
const utc = d => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
function calButtons(t) {
  const s = new Date(t.due), e = new Date(+s + 30 * 60e3), p = byId(t.assignee);
  const det = (t.note || "") + (p ? "\nPour : " + p.name : "");
  const g = "https://calendar.google.com/calendar/render?action=TEMPLATE&text=" + encodeURIComponent(t.title) + "&dates=" + utc(s) + "/" + utc(e) + "&details=" + encodeURIComponent(det);
  const o = "https://outlook.live.com/calendar/0/deeplink/compose?path=/calendar/action/compose&rru=addevent&subject=" + encodeURIComponent(t.title) + "&startdt=" + encodeURIComponent(s.toISOString()) + "&enddt=" + encodeURIComponent(e.toISOString()) + "&body=" + encodeURIComponent(det);
  return el("div", {}, el("div", { class: "cal" },
    el("a", { class: "btn", href: g, target: "_blank", rel: "noopener" }, "Google · Android"),
    el("a", { class: "btn", href: o, target: "_blank", rel: "noopener" }, "Outlook · PC"),
    el("button", { class: "btn", style: "grid-column:1/-1", onclick: () => saveIcs(t, s, e, det) }, "iPhone · Mac · autre (.ics)")),
    el("p", { class: "note" }, "Le rappel sonnera sur ton téléphone ou ton PC."));
}
function saveIcs(t, s, e, det) {
  const esc = x => String(x).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Taches//FR", "BEGIN:VEVENT", "UID:" + t.id + "@taches", "DTSTAMP:" + utc(new Date()), "DTSTART:" + utc(s), "DTEND:" + utc(e),
    "SUMMARY:" + esc(t.title), "DESCRIPTION:" + esc(det), ...(rappelsOf(t).length ? rappelsOf(t) : [{ m: 0 }]).flatMap(r => ["BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:" + esc(t.title), r.at ? "TRIGGER;VALUE=DATE-TIME:" + utc(new Date(r.at)) : "TRIGGER:-PT" + (r.m || 0) + "M", "END:VALARM"]), "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  const a = el("a", { href: URL.createObjectURL(new Blob([ics], { type: "text/calendar" })), download: "tache.ics" });
  document.body.append(a); a.click(); a.remove();
}

/* ---------- rappels (appli ouverte) ---------- */
function remindTick() {
  const m = me(); if (!m) return;
  const now = Date.now();
  for (const t of tasks) {
    if (t.assignee !== m.id || t.status === "done") continue;
    for (const r of rappelsOf(t)) {
      const d = rapAt(r, t.due); if (!d) continue;
      const at = +d, key = "rem_" + t.id + "_" + at;
      if (now >= at && now - at < 6 * 3600e3) {
        let seen = false; try { seen = localStorage.getItem(key); } catch (e) {}
        if (!seen) { try { localStorage.setItem(key, "1"); } catch (e) {} toast("⏰ " + t.title + (t.due ? " – " + fmtDue(t.due) : "")); sysNotify("⏰ Rappel", t.title); }
      }
    }
  }
}
setInterval(remindTick, 30000);

/* ---------- branchements ---------- */
$("#bellBtn").onclick = openNotifs;
$("#espBtn").onclick = openEquipe;
$("#tabs").addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return; tab = b.dataset.t; [...$("#tabs").children].forEach(x => x.classList.toggle("on", x === b)); render(); });
$("#quick").addEventListener("submit", e => { e.preventDefault(); const v = $("#quickIn").value.trim(); $("#quickIn").value = ""; openTask(null, v); });
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
