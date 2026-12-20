import { auth, db } from "./firebase.js";
import {
  createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut,
  onAuthStateChanged, updateProfile
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import {
  collection, doc, addDoc, setDoc, updateDoc, getDoc, getDocs, query, where, orderBy,
    onSnapshot, serverTimestamp, writeBatch, arrayUnion, arrayRemove, runTransaction, increment
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

/* ================= ตัวช่วยทั่วไป ================= */
const MAX_ITEMS = 50, MAX_STORES = 3, MAX_COLLAB = 5;
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
const baht = n => "฿" + Number(n).toLocaleString("th-TH", { maximumFractionDigits: 2 });
const round2 = n => Math.round((Number(n) || 0) * 100) / 100;
const ic = n => `<svg class="ic"><use href="#i-${n}"/></svg>`;
const toEmail = u => `${u.trim().toLowerCase()}@ourlittlestore.app`;
const LOGO = `<span class="our">OUR</span><span class="little">Little<br>Store</span>`;

// หน้า Open store ถูกสร้างจากตรงนี้ ไม่ต้องแก้ index.html
($("app") || document.body).insertAdjacentHTML("beforeend", `
<section id="openView" class="screen hidden">
  <header class="topbar">
    <div class="logo"></div>
    <div class="top-right-group">
      <span id="openStoreName" class="store-name-top"></span>
      <button class="plain" id="openHome" aria-label="home"><svg class="ic"><use href="#i-home"/></svg></button>
    </div>
  </header>
  <div class="memberbar" id="openMemberBar"></div>
  <div class="page edit-page">
    <div class="openstate">
      <span>● ร้านเปิดอยู่</span>
      <button type="button" class="mini dark hidden" id="closeStoreBtn">Close store</button>
    </div>
    <div id="openBody"></div>
  </div>
  <div class="cartdock" id="cartDock">
    <button type="button" class="cartbar" id="cartToggle">
      <span id="cartTitle">Cart (0)</span>
      <span id="cartTotal">฿0</span>
      <span id="cartArrow">▲</span>
    </button>
    <div class="cart-body">
      <div class="cart-list" id="cartList"></div>
      <div class="cart-foot">
        <div class="row2"><span>ยอดสุทธิ</span><b id="grandTotal">฿0</b></div>
        <div class="row2"><span>รับเงิน</span><input id="cashIn" type="number" min="0" step="any" inputmode="decimal" placeholder="0"></div>
        <div class="row2"><span>เงินทอน</span><b id="changeOut">-</b></div>
        <button type="button" class="mini dark" id="checkoutBtn" disabled>Checkout</button>
      </div>
    </div>
  </div>
</section>`);

document.querySelectorAll(".logo").forEach(el => el.innerHTML = LOGO);

function toast(msg) {
  const t = $("toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(toast.id); toast.id = setTimeout(() => t.classList.remove("show"), 3000);
}
const fail = e => {
  console.error(e);
  toast(e.code === "permission-denied" ? "ไม่มีสิทธิ์ทำรายการนี้ (เช็ก Security Rules)" : (e.message || "เกิดข้อผิดพลาด"));
};

const openModal = id => $(id).classList.add("open");
const closeModal = id => $(id).classList.remove("open");
document.querySelectorAll("[data-close]").forEach(b => b.onclick = () => b.closest(".modal").classList.remove("open"));

const VIEWS = ["authView", "homeView", "editView", "openView"];
function show(v) {
  VIEWS.forEach(x => $(x).classList.toggle("hidden", x !== v));
  window.scrollTo(0, 0);
}

function setPic(box, src) { box.style.backgroundImage = src ? `url("${src}")` : ""; }
const pic = (src, cls = "sq") => `<div class="${cls}">${src ? `<img src="${src}" alt="">` : `<div class="noimg"></div>`}</div>`;

// ย่อรูปเป็น JPEG เล็ก ๆ เก็บใน Firestore
function shrink(file, max, quality = 0.7) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      resolve(c.toDataURL("image/jpeg", quality));
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}

/* ================= สถานะหลัก ================= */
let me = null;                    // { uid, name, prefix, lastNo, ready }
let myItems = [], myStores = [];
let inbox = [];
let sentInvites = [];
let unsubs = [];
let statusUnsub = null, statusSid = null, statusSales = [];

function stopAll() {
  stopEdit();
  stopPos();
  unsubs.forEach(f => f()); unsubs = [];
  statusUnsub?.(); statusUnsub = null; statusSid = null; statusSales = [];
  myItems = []; myStores = []; inbox = []; sentInvites = [];
}

/* ================= รหัสประจำบัญชี (3 ตัวอักษร) ================= */
const randomPrefix = () =>
  Array.from({ length: 3 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join("");

async function claimPrefix(uid) {
  for (let t = 0; t < 30; t++) {
    const p = randomPrefix();
    try {
      await setDoc(doc(db, "prefixes", p), { uid, createdAt: serverTimestamp() });
      return p;
    } catch (e) {
      if (e.code !== "permission-denied") throw e;
    }
  }
  throw new Error("จองรหัสประจำบัญชีไม่สำเร็จ (เช็กว่า Publish Rules ชุดใหม่แล้ว)");
}

async function ensureUserProfile(user) {
  const ref = doc(db, "users", user.uid);
  const snap = await getDoc(ref);
  const d = snap.exists() ? snap.data() : {};
  if (d.prefix) {
    if (me?.uid === user.uid) { me.prefix = d.prefix; me.lastNo = d.lastNo ?? 0; }
    setDoc(doc(db, "prefixes", d.prefix), { uid: user.uid, createdAt: serverTimestamp() }).catch(() => {});
    return;
  }
  const prefix = await claimPrefix(user.uid);
  await setDoc(ref, { prefix, lastNo: 0 }, { merge: true });
  if (me?.uid === user.uid) { me.prefix = prefix; me.lastNo = 0; }
}

/* ================= Login / Sign in ================= */
let isSignUp = false;

$("eyePw").onclick = () => {
  const p = $("password"); p.type = p.type === "password" ? "text" : "password";
};

$("toggleAuth").onclick = e => {
  e.preventDefault();
  isSignUp = !isSignUp;
  $("authTitle").textContent = isSignUp ? "SignIn" : "LogIn";
  $("authBtn").textContent = isSignUp ? "Sign in" : "Log in";
  $("toggleAuth").textContent = isSignUp ? "Already have account? Log In" : "No account? Sign In";
  $("password").autocomplete = isSignUp ? "new-password" : "current-password";
  $("authError").textContent = "";
};

$("authForm").onsubmit = async e => {
  e.preventDefault();
  $("authError").textContent = "";
  const username = $("username").value.trim();
  const password = $("password").value;
  $("authBtn").disabled = true;
  try {
    if (isSignUp) {
      const cred = await createUserWithEmailAndPassword(auth, toEmail(username), password);
      await updateProfile(cred.user, { displayName: username });
      if (me) { me.name = username; $("userBtn").textContent = username; }
      await setDoc(doc(db, "users", cred.user.uid), {
        username: username.toLowerCase(), displayName: username, createdAt: serverTimestamp()
      }, { merge: true });
    } else {
      await signInWithEmailAndPassword(auth, toEmail(username), password);
    }
  } catch (err) {
    console.error(err);
    const map = {
      "auth/email-already-in-use": "Username นี้ถูกใช้แล้ว",
      "auth/invalid-credential": "Username หรือรหัสผ่านไม่ถูกต้อง",
      "auth/weak-password": "รหัสผ่านต้องมีอย่างน้อย 6 ตัว",
      "auth/network-request-failed": "เชื่อมต่ออินเทอร์เน็ตไม่ได้"
    };
    $("authError").textContent = map[err.code] ?? err.message;
  } finally {
    $("authBtn").disabled = false;
  }
};

$("userBtn").onclick = async () => {
  const ok = await askConfirm({ title: "ออกจากระบบ?", text: "คุณต้องการออกจากระบบใช่ไหม", ok: "ออกจากระบบ" });
  if (ok) signOut(auth);
};


onAuthStateChanged(auth, user => {
  stopAll();
  if (!user) { me = null; $("authForm").reset(); show("authView"); return; }
  me = { uid: user.uid, name: user.displayName || user.email.split("@")[0], prefix: null, lastNo: 0 };
  $("userBtn").textContent = me.name;
  show("homeView");
  switchTab(localStorage.getItem("tab") || "store");
  listenMyItems();
  listenMyStores();
  listenInvites();
  me.ready = ensureUserProfile(user).catch(fail);
});

/* ================= แท็บ Home ================= */
document.querySelectorAll(".tabbar button").forEach(b => b.onclick = () => switchTab(b.dataset.tab));
function switchTab(t) {
  localStorage.setItem("tab", t);
  ["store", "stock", "status"].forEach(n => {
    $("tab-" + n).classList.toggle("hidden", n !== t);
    document.querySelector(`.tabbar [data-tab=${n}]`).classList.toggle("active", n === t);
  });
  if (t === "status") fillStatusStores();
  window.scrollTo(0, 0);
}

/* ================= My stock ================= */
function listenMyItems() {
  const q = query(collection(db, "items"), where("ownerId", "==", me.uid));
  unsubs.push(onSnapshot(q, snap => {
    myItems = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(i => !i.isDeleted)
      .sort((a, b) => (b.createdAt?.seconds ?? 1e12) - (a.createdAt?.seconds ?? 1e12));
    renderStock();
  }, fail));
}

// สินค้าที่อยู่ในร้านที่กำลังเปิดอยู่ จะแก้ไขไม่ได้
function lockedItem(i) {
  return myStores.some(s => s.isOpen && (i.storeIds || []).includes(s.id));
}


$("stockList").onclick = e => {
  const b = e.target.closest("[data-edit]"); if (!b) return;
  const it = myItems.find(i => i.id === b.dataset.edit); if (!it) return;
  if (lockedItem(it)) return openRestock(it);
  openItemModal(it);
};

$("addItemBtn").onclick = () => openItemModal(null);

/* ----- เลขรันของ Item ID (001-999) ----- */
function nextItemNo() {
  const used = new Set();
  myItems.forEach(i => {
    const m = /^[A-Z]{3}(\d{3})$/.exec(i.itemCode || "");
    if (m) used.add(Number(m[1]));
  });
  const last = me.lastNo || 0;
  for (let k = 1; k <= 999; k++) {
    const n = ((last + k - 1) % 999) + 1;
    if (!used.has(n)) return n;
  }
  return null;
}
const fmtCode = n => me.prefix + String(n).padStart(3, "0");

let im = { id: null, image: undefined, thumb: undefined };

function previewCode() {
  const n = nextItemNo();
  return n ? fmtCode(n) : "";
}

function openItemModal(item) {
  if (!item && myItems.length >= MAX_ITEMS) return toast(`สร้างสินค้าได้สูงสุด ${MAX_ITEMS} ชิ้น`);
  im = { id: item?.id ?? null, image: undefined, thumb: undefined };
  $("itemName").value = item?.name ?? "";
  $("itemPrice").value = item?.price ?? "";
  $("itemStock").value = item?.stock ?? 0;
  setPic($("itemPic"), item?.imageData);
  $("itemError").textContent = "";
  $("itemSave").textContent = item ? "Save item" : "Create item";
  $("itemFileText").textContent = item ? "Change picture" : "Import picture";
  $("itemDelete").classList.toggle("hidden", !item);

  if (item) {
    $("itemCode").value = item.itemCode ?? "";
  } else if (me.prefix) {
    $("itemCode").value = previewCode();
  } else {
    $("itemCode").value = "...";
    me.ready?.then(() => {
      if (!im.id && $("itemModal").classList.contains("open") && me.prefix) $("itemCode").value = previewCode();
    });
  }
  openModal("itemModal");
}

$("itemFile").onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    im.image = await shrink(f, 400);
    im.thumb = await shrink(f, 80, 0.6);
    setPic($("itemPic"), im.image);
  } catch { $("itemError").textContent = "เปิดไฟล์รูปไม่ได้"; }
  e.target.value = "";
};
$("amtMinus").onclick = () => { const s = $("itemStock"); s.value = Math.max(0, (parseInt(s.value, 10) || 0) - 1); };
$("amtPlus").onclick = () => { const s = $("itemStock"); s.value = (parseInt(s.value, 10) || 0) + 1; };

$("itemForm").onsubmit = async e => {
  e.preventDefault();
  $("itemError").textContent = "";

  const data = {
    name: $("itemName").value.trim(),
    price: Number($("itemPrice").value),
    stock: parseInt($("itemStock").value, 10) || 0
  };
  if (im.image !== undefined) { data.imageData = im.image; data.thumbData = im.thumb; }

  if (im.id) {
    updateDoc(doc(db, "items", im.id), data).catch(fail);
    closeModal("itemModal");
    return;
  }

  if (!me.prefix) await me.ready;
  if (!me.prefix) { $("itemError").textContent = "ยังไม่ได้รหัสประจำบัญชี ลองรีเฟรชหน้าเว็บ"; return; }
  const n = nextItemNo();
  if (!n) { $("itemError").textContent = "ไม่มีเลขว่างแล้ว"; return; }

  const batch = writeBatch(db);
  batch.set(doc(collection(db, "items")), {
    imageData: null, thumbData: null, ...data,
    itemCode: fmtCode(n),
    ownerId: me.uid, storeIds: [], isDeleted: false, createdAt: serverTimestamp()
  });
  batch.update(doc(db, "users", me.uid), { lastNo: n });
  me.lastNo = n;
  batch.commit().catch(fail);
  closeModal("itemModal");
};

$("itemDelete").onclick = async () => {
  const ok = await askConfirm({
    title: "ลบสินค้านี้?",
    text: "สินค้าจะหายจาก My stock และจากร้านทั้งหมด\nประวัติการขายเดิมยังอยู่",
    ok: "ลบสินค้า", danger: true
  });
  if (!ok) return;
  updateDoc(doc(db, "items", im.id), { isDeleted: true, storeIds: [] }).catch(fail);
  closeModal("itemModal");
};

/* ================= คำเชิญ (ซองจดหมาย) ================= */
const inviteId = (storeId, uid) => `${storeId}_${uid}`;

function listenInvites() {
  unsubs.push(onSnapshot(
    query(collection(db, "invites"), where("toUid", "==", me.uid), where("status", "==", "pending")),
    snap => { inbox = snap.docs.map(d => ({ id: d.id, ...d.data() })); renderMail(); }, fail));
  unsubs.push(onSnapshot(
    query(collection(db, "invites"), where("fromUid", "==", me.uid)),
    snap => { sentInvites = snap.docs.map(d => ({ id: d.id, ...d.data() })); renderStores(); }, fail));
}

function renderMail() {
  const dot = $("mailDot");
  dot.textContent = inbox.length;
  dot.classList.toggle("hidden", inbox.length === 0);
  $("mailList").innerHTML = inbox.length ? inbox.map(v => `
    <div class="mail-item">
      <b>${esc(v.fromName)}</b> ชวนคุณร่วมร้าน <b>${esc(v.storeName)}</b>
      <div class="btns">
        <button class="mini dark" data-accept="${v.id}">Accept</button>
        <button class="mini" data-decline="${v.id}">Decline</button>
      </div>
    </div>`).join("")
    : `<div class="empty" style="margin:0">ไม่มีคำเชิญ</div>`;
}

$("mailBtn").onclick = () => { renderMail(); openModal("mailModal"); };

$("mailList").onclick = e => {
  const a = e.target.closest("[data-accept]"), d = e.target.closest("[data-decline]");
  if (a) acceptInvite(inbox.find(v => v.id === a.dataset.accept));
  if (d) declineInvite(inbox.find(v => v.id === d.dataset.decline));
};

function acceptInvite(v) {
  if (!v) return;
  const batch = writeBatch(db);
  batch.update(doc(db, "stores", v.storeId), {
    memberIds: arrayUnion(me.uid),
    [`memberNames.${me.uid}`]: me.name
  });
  batch.update(doc(db, "invites", v.id), { status: "accepted" });
  batch.commit().then(() => { toast(`เข้าร่วมร้าน ${v.storeName} แล้ว`); closeModal("mailModal"); }).catch(fail);
}

function declineInvite(v) {
  if (!v) return;
  updateDoc(doc(db, "invites", v.id), { status: "declined" }).catch(fail);
}

/* ================= The store / My partner store ================= */
function listenMyStores() {
  const q = query(collection(db, "stores"), where("memberIds", "array-contains", me.uid));
  unsubs.push(onSnapshot(q, snap => {
    myStores = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(s => !s.archived)
      .sort((a, b) => (a.createdAt?.seconds ?? 1e12) - (b.createdAt?.seconds ?? 1e12));
    renderStores();
    renderStock();
    if (!$("tab-status").classList.contains("hidden")) fillStatusStores();
  }, fail));
}

const ownedStores = () => myStores.filter(s => s.ownerId === me.uid);
const partnerStores = () => myStores.filter(s => s.ownerId !== me.uid);

function storeCard(s) {
  const isOwner = s.ownerId === me.uid;
  let collab, ownerLine = "";

  if (isOwner) {
    const others = s.memberIds.filter(u => u !== me.uid).map(u => s.memberNames?.[u] ?? "?");
    const waiting = sentInvites.filter(i => i.storeId === s.id && i.status === "pending")
      .map(i => `${i.toName} (รอตอบรับ)`);
    collab = [...others, ...waiting];
  } else {
    ownerLine = `<div class="f owner">Owner: <b>${esc(s.memberNames?.[s.ownerId] ?? "?")}</b></div>`;
    collab = s.memberIds.filter(u => u !== me.uid && u !== s.ownerId).map(u => s.memberNames?.[u] ?? "?");
  }

  return `
    <div class="store-card">
      ${isOwner ? `<button class="pencil" data-act="edit" data-id="${s.id}" aria-label="edit">${ic("pencil")}</button>` : ""}
      ${pic(s.imageData, "thumb")}
      <div class="store-info">
        <div class="f"><b>${esc(s.name)}</b></div>
        ${ownerLine}
        <div class="f">Collabor: ${collab.length ? esc(collab.join(", ")) : "-"}</div>
        ${s.isOpen ? `<div class="f st-open">● ร้านเปิดอยู่</div>` : ""}
        <div class="btns">
          <button class="mini ${s.isOpen ? "locked" : ""}" data-act="inside" data-id="${s.id}">Edit inside</button>
          <button class="mini dark" data-act="open" data-id="${s.id}">Open store</button>
        </div>
      </div>
    </div>`;
}

function renderStores() {
  if (!me) return;
  const owned = ownedStores(), partner = partnerStores();

  $("storeCount").textContent = `${owned.length}/${MAX_STORES}`;
  $("storeEmpty").classList.toggle("hidden", owned.length > 0);
  $("storeList").innerHTML = owned.map(storeCard).join("");

  $("partnerCount").textContent = partner.length;
  $("partnerEmpty").classList.toggle("hidden", partner.length > 0);
  $("partnerList").innerHTML = partner.map(storeCard).join("");
}

async function onStoreClick(e) {
  const b = e.target.closest("[data-act]"); if (!b) return;
  const id = b.dataset.id;
  const s = myStores.find(x => x.id === id); if (!s) return;

  if (b.dataset.act === "edit") openStoreModal(s);

  if (b.dataset.act === "inside") {
    if (s.isOpen) return toast("ร้านกำลังเปิดอยู่ แก้ไขสินค้าในร้านไม่ได้ ต้องให้เจ้าของปิดร้านก่อน");
    openEdit(id);
  }

  if (b.dataset.act === "open") {
    if (s.isOpen) return openPos(id);
    if (s.ownerId !== me.uid) return toast("ร้านยังไม่เปิด เฉพาะเจ้าของร้านเท่านั้นที่เปิดร้านได้");
        const ok = await askConfirm({
      title: `เปิดร้าน "${s.name}"?`,
      text: "ระหว่างเปิดร้านจะแก้ไขสินค้าในร้านไม่ได้\nและสินค้าใน My stock ที่อยู่ในร้านนี้ก็แก้ไม่ได้ (เติมสต็อกได้)",
      ok: "เปิดร้าน"
    });
    if (!ok) return;
    updateDoc(doc(db, "stores", id), { isOpen: true, openedAt: serverTimestamp() })
      .then(() => openPos(id)).catch(fail);
  }
}
$("storeList").onclick = onStoreClick;
$("partnerList").onclick = onStoreClick;
$("addStoreBtn").onclick = () => openStoreModal(null);

let sm = { id: null, image: undefined, members: [], orig: [] };

function openStoreModal(store) {
  if (!store && ownedStores().length >= MAX_STORES) return toast(`คุณสร้างร้านครบ ${MAX_STORES} ร้านแล้ว`);
  const members = store ? [
    ...store.memberIds.filter(u => u !== store.ownerId)
      .map(u => ({ uid: u, name: store.memberNames?.[u] ?? "?", state: "member" })),
    ...sentInvites.filter(i => i.storeId === store.id && i.status === "pending")
      .map(i => ({ uid: i.toUid, name: i.toName, state: "pending" }))
  ] : [];
  sm = { id: store?.id ?? null, image: undefined, members, orig: members.map(m => ({ ...m })) };
  $("storeName").value = store?.name ?? "";
  $("collabInput").value = "";
  setPic($("storePic"), store?.imageData);
  $("storeError").textContent = "";
  $("storeSave").textContent = store ? "Save store" : "Create shop";
  $("storeDelete").classList.toggle("hidden", !store);
  renderChips();
  openModal("storeModal");
}

function renderChips() {
  $("collabChips").innerHTML = sm.members.map(m => {
    const note = m.state === "pending" ? " · รอตอบรับ" : m.state === "new" ? " · จะส่งคำเชิญ" : "";
    return `<span class="chip ${m.state === "member" ? "" : "pending"}">${esc(m.name)}${note} <button type="button" data-rm="${m.uid}">&times;</button></span>`;
  }).join("");
}
$("collabChips").onclick = e => {
  const b = e.target.closest("[data-rm]"); if (!b) return;
  sm.members = sm.members.filter(m => m.uid !== b.dataset.rm); renderChips();
};

async function addCollab() {
  const u = $("collabInput").value.trim().toLowerCase();
  if (!u) return;
  $("storeError").textContent = "";
  if (u === me.name.toLowerCase()) { $("storeError").textContent = "นี่คือบัญชีของคุณเอง"; return; }
  if (sm.members.some(m => m.name.toLowerCase() === u)) { $("storeError").textContent = "เพิ่มคนนี้แล้ว"; return; }
  if (sm.members.length >= MAX_COLLAB) { $("storeError").textContent = `เพิ่ม collabor ได้สูงสุด ${MAX_COLLAB} คน`; return; }
  try {
    const snap = await getDocs(query(collection(db, "users"), where("username", "==", u)));
    if (snap.empty) { $("storeError").textContent = "ไม่พบ username นี้"; return; }
    const d = snap.docs[0];
    sm.members.push({ uid: d.id, name: d.data().displayName, state: "new" });
    $("collabInput").value = ""; renderChips();
  } catch (err) { console.error(err); $("storeError").textContent = "ค้นหาไม่ได้ (เช็กอินเทอร์เน็ตและ Rules)"; }
}
$("collabAdd").onclick = addCollab;
$("collabInput").onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); addCollab(); } };

$("storeFile").onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  try { sm.image = await shrink(f, 400); setPic($("storePic"), sm.image); }
  catch { $("storeError").textContent = "เปิดไฟล์รูปไม่ได้"; }
  e.target.value = "";
};

$("storeForm").onsubmit = e => {
  e.preventDefault();
  const joined = sm.members.filter(m => m.state === "member");
  const memberIds = [me.uid, ...joined.map(m => m.uid)];
  const memberNames = { [me.uid]: me.name };
  joined.forEach(m => memberNames[m.uid] = m.name);
  const name = $("storeName").value.trim();
  const data = { name, memberIds, memberNames };
  if (sm.image !== undefined) data.imageData = sm.image;

  const batch = writeBatch(db);
  const ref = sm.id ? doc(db, "stores", sm.id) : doc(collection(db, "stores"));
  if (sm.id) batch.update(ref, data);
  else batch.set(ref, { imageData: null, ...data, ownerId: me.uid, archived: false, isOpen: false, createdAt: serverTimestamp() });

  sm.members.filter(m => m.state === "new").forEach(m =>
    batch.set(doc(db, "invites", inviteId(ref.id, m.uid)), {
      storeId: ref.id, storeName: name, fromUid: me.uid, fromName: me.name,
      toUid: m.uid, toName: m.name, status: "pending", createdAt: serverTimestamp()
    }));

  sm.orig.filter(o => !sm.members.some(m => m.uid === o.uid)).forEach(o => {
    const id = inviteId(ref.id, o.uid);
    if (sentInvites.some(i => i.id === id)) batch.delete(doc(db, "invites", id));
  });

  sm.members.filter(m => m.state === "pending").forEach(m =>
    batch.update(doc(db, "invites", inviteId(ref.id, m.uid)), { storeName: name }));

  batch.commit().catch(fail);
  closeModal("storeModal");
};

$("storeDelete").onclick = async () => {
  const s = myStores.find(x => x.id === sm.id);
  if (s?.isOpen) return toast("ร้านกำลังเปิดอยู่ ต้องปิดร้านก่อนจึงจะลบร้านได้");
  const ok = await askConfirm({
    title: "ลบร้านนี้?",
    text: "ร้านจะถูกซ่อนและคืนโควตาร้านให้คุณ\nประวัติการขายยังอยู่ในระบบ",
    ok: "ลบร้าน", danger: true
  });
  if (!ok) return;
  const batch = writeBatch(db);
  batch.update(doc(db, "stores", sm.id), { archived: true });
  sentInvites.filter(i => i.storeId === sm.id && i.status === "pending")
    .forEach(i => batch.delete(doc(db, "invites", i.id)));
  batch.commit().catch(fail);
  closeModal("storeModal");
};

/* ================= Edit inside ================= */
const edit = { id: null, store: null, listed: [], mine: [], picked: new Set(), unsubs: [] };

function stopEdit() {
  edit.unsubs.forEach(f => f()); edit.unsubs = [];
  edit.id = null; edit.store = null; edit.listed = []; edit.mine = []; edit.picked.clear();
  $("drawer")?.classList.remove("open");
  const arrow = $("drawerArrow"); if (arrow) arrow.textContent = "▲";
}

function closeEdit() {
  stopEdit();
  show("homeView");
  switchTab("store");
}
$("editHome").onclick = closeEdit;

function openEdit(id) {
  stopEdit();
  const s = myStores.find(x => x.id === id);
  if (!s) return;
  if (s.isOpen) return toast("ร้านกำลังเปิดอยู่ แก้ไขสินค้าในร้านไม่ได้");
  edit.id = id;
  edit.store = s;

  edit.unsubs.push(onSnapshot(doc(db, "stores", id), snap => {
    if (!snap.exists() || snap.data().archived) { closeEdit(); toast("ร้านนี้ถูกปิดแล้ว"); return; }
    if (snap.data().isOpen) { closeEdit(); toast("เจ้าของร้านเปิดร้านแล้ว จึงออกจากหน้าแก้ไข"); return; }
    edit.store = { id, ...snap.data() };
    renderEdit();
  }, () => { closeEdit(); toast("คุณไม่ได้อยู่ในร้านนี้แล้ว"); }));

  edit.unsubs.push(onSnapshot(
    query(collection(db, "items"), where("storeIds", "array-contains", id)),
    snap => {
      edit.listed = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(i => !i.isDeleted);
      renderEdit();
    }, fail));

  edit.unsubs.push(onSnapshot(
    query(collection(db, "items"), where("ownerId", "==", me.uid)),
    snap => {
      edit.mine = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(i => !i.isDeleted)
        .sort((a, b) => (b.createdAt?.seconds ?? 1e12) - (a.createdAt?.seconds ?? 1e12));
      renderPick();
    }, fail));

  show("editView");
  renderEdit();
  renderPick();
}


$("memberBar").onclick = e => {
  const b = e.target.closest("[data-jump]"); if (!b) return;
  $("memberBar").querySelectorAll(".mchip").forEach(c => c.classList.toggle("active", c === b));
  document.getElementById("sec-" + b.dataset.jump)?.scrollIntoView({ behavior: "smooth", block: "start" });
};

$("editBody").onclick = e => {
  const b = e.target.closest("[data-remove]"); if (!b) return;
  updateDoc(doc(db, "items", b.dataset.remove), { storeIds: arrayRemove(edit.id) }).catch(fail);
  toast("ถอดสินค้าออกจากร้านแล้ว");
};

$("drawerToggle").onclick = () => {
  const d = $("drawer");
  d.classList.toggle("open");
  $("drawerArrow").textContent = d.classList.contains("open") ? "▼" : "▲";
};

function updatePickCount() {
  $("pickCount").textContent = `เลือกแล้ว ${edit.picked.size}`;
  $("addToStore").disabled = edit.picked.size === 0;
}

function renderPick() {
  if (!edit.id) return;
  const avail = edit.mine.filter(i => !(i.storeIds || []).includes(edit.id));
  [...edit.picked].forEach(id => { if (!avail.some(i => i.id === id)) edit.picked.delete(id); });

  $("pickList").innerHTML = avail.length ? avail.map(i => `
    <button type="button" class="pick ${edit.picked.has(i.id) ? "on" : ""}" data-pick="${i.id}">
      ${pic(i.imageData)}
      <div class="t"><b>${esc(i.name)}</b></div>
      <div class="muted">${baht(i.price)}</div>
    </button>`).join("")
    : `<div class="empty small">${edit.mine.length ? "สินค้าทั้งหมดอยู่ในร้านนี้แล้ว" : "ยังไม่มีสินค้า สร้างได้ที่แท็บ My stock"}</div>`;
  updatePickCount();
}

$("pickList").onclick = e => {
  const b = e.target.closest("[data-pick]"); if (!b) return;
  const id = b.dataset.pick;
  edit.picked.has(id) ? edit.picked.delete(id) : edit.picked.add(id);
  b.classList.toggle("on");
  updatePickCount();
};

$("addToStore").onclick = () => {
  if (!edit.picked.size) return;
  const n = edit.picked.size;
  const batch = writeBatch(db);
  edit.picked.forEach(id => batch.update(doc(db, "items", id), { storeIds: arrayUnion(edit.id) }));
  batch.commit().catch(fail);
  edit.picked.clear();
  renderPick();
  toast(`เพิ่ม ${n} รายการเข้าร้านแล้ว`);
};

/* ================= Open store (แคชเชียร์) ================= */
const pos = { id: null, store: null, listed: [], cart: {}, disc: {}, closing: false, busy: false, unsubs : [] };
pos.notes = {};

function stopPos() {
  pos.unsubs.forEach(f => f()); pos.unsubs = [];
  pos.id = null; pos.store = null; pos.listed = []; pos.cart = {}; pos.disc = {};
  pos.closing = false; pos.busy = false;
  pos.notes = {};
  $("cartDock")?.classList.remove("open");
  const a = $("cartArrow"); if (a) a.textContent = "▲";
  const c = $("cashIn"); if (c) c.value = "";
}

function leavePos(msg) {
  stopPos();
  show("homeView");
  switchTab("store");
  if (msg) toast(msg);
}

$("openHome").onclick = async () => {
  if (Object.keys(pos.cart).length) {
    const ok = await askConfirm({
      title: "ออกจากหน้านี้?",
      text: "ในตะกร้ายังมีสินค้าที่ยังไม่ได้คิดเงิน\nถ้าออก ตะกร้าจะถูกล้าง",
      ok: "ออกจากหน้านี้", cancel: "อยู่ต่อ", danger: true
    });
    if (!ok) return;
  }
  leavePos();
};

function openPos(id) {
  stopPos();
  const s = myStores.find(x => x.id === id);
  if (!s) return;
  pos.id = id;
  pos.store = s;

  // ตัวร้าน: ถ้าถูกปิด ทุกคนจะถูกพากลับหน้า The store
  pos.unsubs.push(onSnapshot(doc(db, "stores", id), snap => {
    if (!snap.exists() || snap.data().archived) return leavePos("ร้านนี้ถูกลบแล้ว");
    const d = snap.data();
    if (!d.isOpen) return leavePos(pos.closing ? "ปิดร้านแล้ว" : "เจ้าของร้านปิดร้านแล้ว");
    pos.store = { id, ...d };
    renderPos();
  }, () => leavePos("คุณไม่ได้อยู่ในร้านนี้แล้ว")));

  // สินค้าในร้าน (ของทุกคน)
  pos.unsubs.push(onSnapshot(
    query(collection(db, "items"), where("storeIds", "array-contains", id)),
    snap => {
      pos.listed = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(i => !i.isDeleted);
      // ปรับตะกร้าให้ตรงกับสต็อกล่าสุด
      Object.keys(pos.cart).forEach(k => {
        const it = pos.listed.find(i => i.id === k);
        if (!it || !(it.stock > 0)) delete pos.cart[k];
        else pos.cart[k] = Math.min(pos.cart[k], it.stock);
      });
      renderPos();
      renderCart();
    }, fail));

  show("openView");
  renderPos();
  renderCart();
}

function renderPos() {
  const s = pos.store;
  if (!s || $("openView").classList.contains("hidden")) return;
  $("openStoreName").textContent = s.name;
  $("closeStoreBtn").classList.toggle("hidden", s.ownerId !== me.uid);
  const nameOf = uid => s.memberNames?.[uid] ?? "?";

  const bar = $("openMemberBar");
  const activeUid = bar.querySelector(".active")?.dataset.jump;
  bar.innerHTML = s.memberIds.map(uid =>
    `<button type="button" class="mchip ${uid === activeUid ? "active" : ""}" data-jump="${uid}">${esc(nameOf(uid))}${uid === me.uid ? " (you)" : ""}</button>`
  ).join("");

  renderPosBody();
}

/* ---------- มุมมองหน้าขาย ---------- */
const POS_VIEWS = ["grid3", "grid2", "list", "text"];
let posView = POS_VIEWS.includes(localStorage.getItem("posView")) ? localStorage.getItem("posView") : "grid3";

// ปุ่มสลับมุมมอง (สร้างจากตรงนี้ ไม่ต้องแก้ index.html)
$("openBody").insertAdjacentHTML("beforebegin", `
  <div class="viewbar" id="posViewBar">
    <div class="seg" id="posSeg">
      <button type="button" data-pv="grid3">รูปเล็ก</button>
      <button type="button" data-pv="grid2">รูปใหญ่</button>
      <button type="button" data-pv="list">รายการ</button>
      <button type="button" data-pv="text">ข้อความ</button>
    </div>
  </div>`);
$("posViewBar").onclick = e => {
  const b = e.target.closest("[data-pv]"); if (!b) return;
  posView = b.dataset.pv;
  localStorage.setItem("posView", posView);
  renderPosBody();
};

function posItemHTML(i) {
  const q = pos.cart[i.id] || 0;
  const out = !(i.stock > 0);
  const mine = i.ownerId === me.uid;
  const badge = q ? `<span class="pqty">${q}</span>` : "";

  // ข้อความล้วน: บรรทัดเดียว
  if (posView === "text") {
    return `
    <div class="prow compact ${out ? "out" : ""}" data-add="${i.id}">
      <span class="pname"><b>${esc(i.name)}</b> <span class="muted">${esc(i.itemCode)}</span></span>
      <span class="pprice">${baht(i.price)}</span>
      <span class="pstock">${out ? "หมด" : "เหลือ " + i.stock}</span>
      ${badge}
      ${mine ? `<button type="button" class="restock" data-restock="${i.id}" title="เติมสต็อก">+</button>` : ""}
    </div>`;
  }

  // รายการ: รูปเล็ก + รายละเอียด
  if (posView === "list") {
    return `
    <div class="prow ${out ? "out" : ""}" data-add="${i.id}">
      ${pic(i.thumbData || i.imageData, "pthumb")}
      <div class="pinfo">
        <b>${esc(i.name)}</b>
        <span class="muted">${esc(i.itemCode)} · ${baht(i.price)} · ${out ? "หมด" : "เหลือ " + i.stock}</span>
      </div>
      ${badge}
      ${mine ? `<button type="button" class="restock" data-restock="${i.id}">+ เติมสต็อก</button>` : ""}
    </div>`;
  }

  // รูปเล็ก / รูปใหญ่: การ์ดรูป
  return `
    <div class="tile sell ${out ? "out" : ""}" data-add="${i.id}">
      ${q ? `<span class="qty">${q}</span>` : ""}
      ${pic(i.imageData)}
      <div class="t"><b>${esc(i.name)}</b></div>
      ${posView === "grid2" ? `<div class="muted">${esc(i.itemCode)}</div>` : ""}
      <div class="muted">${baht(i.price)} · ${out ? "หมด" : "เหลือ " + i.stock}</div>
      ${mine ? `<button type="button" class="restock" data-restock="${i.id}">+ เติมสต็อก</button>` : ""}
    </div>`;
}

function renderPosBody() {
  const s = pos.store;
  if (!s) return;
  $("posSeg").querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.pv === posView));
  const wrap = posView === "grid3" ? "grid3" : posView === "grid2" ? "grid2" : posView === "list" ? "plist" : "plist tight";
  const nameOf = uid => s.memberNames?.[uid] ?? "?";

  $("openBody").innerHTML = s.memberIds.map(uid => {
    const items = pos.listed.filter(i => i.ownerId === uid).sort((a, b) => a.name.localeCompare(b.name));
    return `<h3 class="sec" id="psec-${uid}">${esc(nameOf(uid))}${uid === me.uid ? " (you)" : ""} <small>${items.length} รายการ</small></h3>` +
      (items.length
        ? `<div class="${wrap}">${items.map(posItemHTML).join("")}</div>`
        : `<div class="empty small">ไม่มีสินค้าในร้านนี้</div>`);
  }).join("");
}

$("openMemberBar").onclick = e => {
  const b = e.target.closest("[data-jump]"); if (!b) return;
  $("openMemberBar").querySelectorAll(".mchip").forEach(c => c.classList.toggle("active", c === b));
  document.getElementById("psec-" + b.dataset.jump)?.scrollIntoView({ behavior: "smooth", block: "start" });
};

// แตะสินค้า = ใส่ตะกร้า 1 ชิ้น
$("openBody").onclick = e => {
  const r = e.target.closest("[data-restock]");
  if (r) {
    const it = pos.listed.find(i => i.id === r.dataset.restock);
    if (it && it.ownerId === me.uid) openRestock(it);
    return;
  }
  const b = e.target.closest("[data-add]"); if (!b) return;
  const it = pos.listed.find(i => i.id === b.dataset.add); if (!it) return;
  if (!(it.stock > 0)) return toast("สินค้าหมด ถ้าเป็นของคุณกด + เติมสต็อกได้");
  const q = (pos.cart[it.id] || 0) + 1;
  if (q > it.stock) return toast(`สินค้านี้เหลือในสต็อก ${it.stock} ชิ้น`);
  pos.cart[it.id] = q;
  renderPosBody();
  renderCart();
};

/* ----- คำนวณตะกร้า: แยกกลุ่มตามเจ้าของสินค้า ลดราคาแยกแต่ละคน ----- */
function calc() {
  const s = pos.store;
  const map = {};
  Object.entries(pos.cart).forEach(([id, qty]) => {
    const it = pos.listed.find(i => i.id === id);
    if (!it) return;
    if (!map[it.ownerId]) map[it.ownerId] = {
      ownerId: it.ownerId, ownerName: s?.memberNames?.[it.ownerId] ?? "?", lines: [], subtotal: 0
    };
    map[it.ownerId].lines.push({ item: it, qty });
    map[it.ownerId].subtotal += it.price * qty;
  });
  const groups = (s ? s.memberIds : []).filter(u => map[u]).map(u => map[u]);
  let count = 0, net = 0;
  groups.forEach(g => {
    g.subtotal = round2(g.subtotal);
    const d = pos.disc[g.ownerId] || { type: "baht", value: 0 };
    const v = Math.max(0, Number(d.value) || 0);
    const amt = d.type === "pct" ? g.subtotal * Math.min(v, 100) / 100 : Math.min(v, g.subtotal);
    g.discount = round2(amt);
    g.net = round2(g.subtotal - g.discount);
    g.lines.forEach(l => { count += l.qty; });
    net += g.net;
  });
  return { groups, count, net: round2(net) };
}

const sumText = g => `รวม ${baht(g.subtotal)} · ลด ${baht(g.discount)} · <b>สุทธิ ${baht(g.net)}</b>`;

function renderCart() {
  const c = calc();
  $("cartList").innerHTML = c.groups.length ? c.groups.map(g => {
    const d = pos.disc[g.ownerId] || { type: "baht", value: "" };
    return `
    <div class="cgroup">
      <div class="cg-head">${esc(g.ownerName)}</div>
      ${g.lines.map(l => `
        <div class="cline">
          ${pic(l.item.thumbData || l.item.imageData, "cthumb")}
          <div class="cinfo"><b>${esc(l.item.name)}</b><span class="muted">${esc(l.item.itemCode)} · ${baht(l.item.price)}</span></div>
          <div class="cqty">
            <button type="button" data-dec="${l.item.id}">−</button>
            <span>${l.qty}</span>
            <button type="button" data-inc="${l.item.id}">+</button>
          </div>
          <div class="camt">${baht(round2(l.item.price * l.qty))}</div>
          <button type="button" class="crm" data-del="${l.item.id}" aria-label="remove">&times;</button>
        </div>`).join("")}
      <div class="cdisc">
        <span>ส่วนลด</span>
        <input type="number" min="0" step="any" inputmode="decimal" placeholder="0" data-discval="${g.ownerId}" value="${d.value || ""}">
        <select data-disctype="${g.ownerId}">
          <option value="baht" ${d.type !== "pct" ? "selected" : ""}>฿</option>
          <option value="pct" ${d.type === "pct" ? "selected" : ""}>%</option>
        </select>
      </div>
      <div class="cnote"><button type="button" class="mini" data-note="${g.ownerId}">${pos.notes[g.ownerId] ? "แก้ไขหมายเหตุ" : "+ หมายเหตุ"}</button>${pos.notes[g.ownerId] ? `<span class="notetag">${esc(pos.notes[g.ownerId])}</span>` : ""}</div>
      <div class="csum" data-sum="${g.ownerId}">${sumText(g)}</div>
    </div>`;
  }).join("") : `<div class="empty small">ยังไม่มีสินค้าในตะกร้า แตะสินค้าด้านบนเพื่อเพิ่ม</div>`;
  updateTotals();
}

// อัปเดตเฉพาะตัวเลข (ไม่วาดใหม่ เพื่อไม่ให้ช่องที่กำลังพิมพ์หลุดโฟกัส)
function updateTotals() {
  const c = calc();
  $("cartTitle").textContent = `Cart (${c.count})`;
  $("cartTotal").textContent = baht(c.net);
  $("grandTotal").textContent = baht(c.net);
  c.groups.forEach(g => {
    const el = $("cartList").querySelector(`[data-sum="${g.ownerId}"]`);
    if (el) el.innerHTML = sumText(g);
  });
  const raw = $("cashIn").value;
  const cash = raw === "" ? null : Number(raw);
  const short = cash !== null && cash < c.net;
  $("changeOut").textContent = cash === null ? "-" : short ? "เงินไม่พอ" : baht(round2(cash - c.net));
  $("checkoutBtn").disabled = c.count === 0 || short || pos.busy;
}

$("cartList").onclick = e => {
  const inc = e.target.closest("[data-inc]"), dec = e.target.closest("[data-dec]"), del = e.target.closest("[data-del]");
  if (inc) {
    const it = pos.listed.find(i => i.id === inc.dataset.inc); if (!it) return;
    if ((pos.cart[it.id] || 0) + 1 > it.stock) return toast(`สินค้านี้เหลือในสต็อก ${it.stock} ชิ้น`);
    pos.cart[it.id] = (pos.cart[it.id] || 0) + 1;
  } else if (dec) {
    const id = dec.dataset.dec;
    if ((pos.cart[id] || 0) <= 1) delete pos.cart[id]; else pos.cart[id]--;
  } else if (del) {
    delete pos.cart[del.dataset.del];
  } else return;
  renderPosBody();
  renderCart();
};

$("cartList").oninput = e => {
  const v = e.target.dataset.discval;
  if (!v) return;
  pos.disc[v] = { type: pos.disc[v]?.type || "baht", value: Number(e.target.value) || 0 };
  updateTotals();
};
$("cartList").onchange = e => {
  const t = e.target.dataset.disctype;
  if (!t) return;
  pos.disc[t] = { type: e.target.value, value: pos.disc[t]?.value || 0 };
  updateTotals();
};
$("cashIn").oninput = updateTotals;

$("cartToggle").onclick = () => {
  const d = $("cartDock");
  d.classList.toggle("open");
  $("cartArrow").textContent = d.classList.contains("open") ? "▼" : "▲";
};

/* ----- Checkout: ตัดสต็อก + บันทึกการขายใน transaction เดียว ----- */
$("checkoutBtn").onclick = async () => {
  const c = calc();
  if (!c.count || pos.busy) return;
  const s = pos.store, sid = pos.id;
  const raw = $("cashIn").value;
  const cash = raw === "" ? null : Number(raw);
  if (cash !== null && cash < c.net) return;

  // แจกส่วนลดของแต่ละเจ้าของลงสินค้าแต่ละชิ้นตามสัดส่วน
  const lines = [];
  const discounts = {};
  c.groups.forEach(g => {
    discounts[g.ownerId] = g.discount;
    let left = g.discount;
    const gNote = (pos.notes[g.ownerId] || "").trim();
    g.lines.forEach((l, idx) => {
      const gross = round2(l.item.price * l.qty);
      let d = idx === g.lines.length - 1
        ? left
        : round2(g.subtotal ? g.discount * gross / g.subtotal : 0);
      d = Math.max(0, Math.min(d, gross));
      left = round2(left - d);
      lines.push({
        itemId: l.item.id, itemCode: l.item.itemCode ?? "", name: l.item.name,
        thumb: l.item.thumbData ?? null,
        qty: l.qty, unitPrice: l.item.price, discount: d, total: round2(gross - d),
        ownerId: g.ownerId, ownerName: g.ownerName,
        note: gNote
      });
    });
  });
  pos.busy = true; updateTotals();
  try {
    await runTransaction(db, async tx => {
      const st = await tx.get(doc(db, "stores", sid));
      if (!st.exists() || !st.data().isOpen) throw new Error("ร้านปิดอยู่ ขายไม่ได้");
      const refs = lines.map(l => doc(db, "items", l.itemId));
      const snaps = await Promise.all(refs.map(r => tx.get(r)));
      snaps.forEach((sn, i) => {
        if (!sn.exists() || sn.data().isDeleted || (sn.data().stock || 0) < lines[i].qty)
          throw new Error(`"${lines[i].name}" เหลือไม่พอ`);
      });
      snaps.forEach((sn, i) => tx.update(refs[i], { stock: sn.data().stock - lines[i].qty }));
      tx.set(doc(collection(db, "stores", sid, "sales")), {
        createdAt: serverTimestamp(), sellerUid: me.uid, sellerName: me.name,
        voided: false, total: c.net, cash, discounts, lines
    });


    });
    const change = cash === null ? null : round2(cash - c.net);
    toast(change ? `ขายแล้ว เงินทอน ${baht(change)}` : "บันทึกการขายแล้ว");
    pos.cart = {}; pos.disc = {}; pos.notes = {};
    $("cashIn").value = "";
    $("cartDock").classList.remove("open");
    $("cartArrow").textContent = "▲";
    renderPosBody();
  } catch (err) {
    fail(err);
  } finally {
    pos.busy = false;
    renderCart();
  }
};

/* ----- ปิดร้าน: เฉพาะเจ้าของ ----- */
$("closeStoreBtn").onclick = () => {
  if (!pos.store || pos.store.ownerId !== me.uid) return toast("เฉพาะเจ้าของร้านเท่านั้นที่ปิดร้านได้");
  const msg = Object.keys(pos.cart).length
    ? "ในตะกร้ายังมีสินค้าที่ยังไม่ได้คิดเงิน ปิดร้านเลยไหม?"
    : "ปิดร้าน? หลังปิดจะกลับมาแก้ไขสินค้าในร้านได้";
  if (!confirm(msg)) return;
  pos.closing = true;
  updateDoc(doc(db, "stores", pos.id), { isOpen: false, closedAt: serverTimestamp() })
    .catch(err => { pos.closing = false; fail(err); });
};

/* ================= Selling status ================= */
const lineTotal = r => r.total ?? r.qty * r.unitPrice;
const COLS = [
  { k: "time",   label: "Time",                  head: "Time",      cell: r => r.t.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) },
  { k: "date",   label: "Date Day/month/year",   head: "Date",      cell: r => r.t.toLocaleDateString("en-GB") },
  { k: "code",   label: "Item ID",               head: "Item ID",   cell: r => esc(r.itemCode) },
  { k: "name",   label: "Item name",             head: "Item name", cell: r => esc(r.name) },
  { k: "pic",    label: "Item picture",          head: "Picture",   cell: r => r.thumb ? `<img src="${r.thumb}" alt="">` : "" },
  { k: "qty",    label: "Sold Amount",           head: "Sold",      cell: r => r.qty, num: true },
  { k: "income", label: "Income (หลังส่วนลด)",   head: "Income",    cell: r => baht(lineTotal(r)), num: true },
  { k: "seller", label: "Seller (เจ้าของสินค้า)", head: "Seller",    cell: r => esc(r.ownerName) }
];
let visibleCols = JSON.parse(localStorage.getItem("cols") || "null") ?? COLS.map(c => c.k);

function fillStatusStores() {
  const sel = $("statusStore"), prev = sel.value;
  sel.innerHTML = myStores.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join("");
  if (myStores.some(s => s.id === prev)) sel.value = prev;
  if (sel.value !== (statusSid ?? "")) subscribeStatus(); else renderStatus();
}
$("statusStore").onchange = () => { $("statusSeller").value = ""; subscribeStatus(); };
$("statusSeller").onchange = renderStatus;

function subscribeStatus() {
  statusUnsub?.(); statusUnsub = null;
  statusSid = $("statusStore").value || null;
  statusSales = [];
  if (!statusSid) return renderStatus();
  statusUnsub = onSnapshot(
    query(collection(db, "stores", statusSid, "sales"), orderBy("createdAt", "desc")),
    snap => { statusSales = snap.docs.map(d => ({ id: d.id, ...d.data() })); renderStatus(); }, fail);
}

/* ---------- มุมมองกราฟ ---------- */
const PALETTE = ["#1f77b4", "#e4572e", "#2ca02c", "#9467bd", "#f2a900", "#17a2b8"];
let statusView = localStorage.getItem("statusView") || "table";     // table | line | bar
let statusMetric = localStorage.getItem("statusMetric") || "income"; // income | qty

// สร้างปุ่มสลับมุมมองและที่วางกราฟ (ไม่ต้องแก้ index.html)
$("statusSummary").insertAdjacentHTML("beforebegin", `
  <div class="viewbar" id="statusViewBar">
    <div class="seg" id="viewSeg">
      <button type="button" data-view="table">ตาราง</button>
      <button type="button" data-view="line">กราฟเส้น</button>
      <button type="button" data-view="bar">กราฟแท่ง</button>
    </div>
    <div class="seg" id="metricSeg">
      <button type="button" data-metric="income">รายได้</button>
      <button type="button" data-metric="qty">จำนวนชิ้น</button>
    </div>
  </div>`);
$("statusTable").insertAdjacentHTML("afterend", `<div id="statusChart" class="hidden"></div>`);

function syncViewButtons() {
  $("viewSeg").querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.view === statusView));
  $("metricSeg").querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.metric === statusMetric));
  $("metricSeg").classList.toggle("hidden", statusView === "table");
}
$("statusViewBar").onclick = e => {
  const v = e.target.closest("[data-view]"), m = e.target.closest("[data-metric]");
  if (v) { statusView = v.dataset.view; localStorage.setItem("statusView", statusView); }
  else if (m) { statusMetric = m.dataset.metric; localStorage.setItem("statusMetric", statusMetric); }
  else return;
  renderStatus();
};

const metricVal = r => statusMetric === "qty" ? r.qty : lineTotal(r);
const fmtMetric = n => statusMetric === "qty" ? `${Number(n).toLocaleString("th-TH")} ชิ้น` : baht(n);

// รายชื่อเส้น/แท่ง: สีผูกกับตำแหน่งสมาชิกในร้าน จึงไม่เปลี่ยนเมื่อกรองคน
function chartSeries(store, rows) {
  const ids = store ? store.memberIds.slice() : [];
  rows.forEach(r => { if (!ids.includes(r.ownerId)) ids.push(r.ownerId); });
  const all = ids.map((uid, i) => ({
    uid,
    name: store?.memberNames?.[uid] ?? rows.find(r => r.ownerId === uid)?.ownerName ?? "?",
    color: PALETTE[i % PALETTE.length]
  }));
  const sel = $("statusSeller").value;
  return sel ? all.filter(s => s.uid === sel) : all;
}

// แบ่งช่วงเวลาให้มีไม่เกิน 24 ช่วง
function makeBuckets(times) {
  const min = Math.min(...times), max = Math.max(...times), span = max - min;
  const steps = [5, 10, 15, 30, 60, 120, 180, 360, 720].map(m => m * 60000);
  const step = steps.find(s => span / s <= 24) ?? 86400000;
  const day = step === 86400000;
  let start;
  if (day) { const d = new Date(min); d.setHours(0, 0, 0, 0); start = d.getTime(); }
  else {
    const off = -new Date(min).getTimezoneOffset() * 60000;
    start = Math.floor((min + off) / step) * step - off;
  }
  const n = Math.max(2, Math.floor((max - start) / step) + 1);
  return { start, step, n, day, span };
}

const two = n => String(n).padStart(2, "0");
function bucketLabel(b, i) {
  const d = new Date(b.start + i * b.step);
  const date = `${two(d.getDate())}/${two(d.getMonth() + 1)}`;
  const time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  return b.day ? date : b.span > 86400000 ? `${date} ${time}` : time;
}
function stepText(step) {
  if (step < 3600000) return `${step / 60000} นาที`;
  if (step < 86400000) return `${step / 3600000} ชั่วโมง`;
  return "1 วัน";
}
function niceMax(v) {
  if (statusMetric === "qty") return Math.max(4, Math.ceil(v / 4) * 4);
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v))), f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}

function lineChartHTML(rows, series) {
  const b = makeBuckets(rows.map(r => r.t.getTime()));
  const data = series.map(() => Array(b.n).fill(0));
  rows.forEach(r => {
    const si = series.findIndex(s => s.uid === r.ownerId); if (si < 0) return;
    const i = Math.min(b.n - 1, Math.max(0, Math.floor((r.t.getTime() - b.start) / b.step)));
    data[si][i] = round2(data[si][i] + metricVal(r));
  });

  const W = 360, H = 230, L = 46, R = 12, T = 12, B = 34;
  const yMax = niceMax(Math.max(0, ...data.flat()));
  const x = i => L + i * (W - L - R) / (b.n - 1);
  const y = v => T + (H - T - B) * (1 - v / yMax);
  const every = Math.ceil(b.n / 6);

  let g = "";
  for (let k = 0; k <= 4; k++) {
    const v = yMax * k / 4, yy = y(v);
    g += `<line x1="${L}" y1="${yy}" x2="${W - R}" y2="${yy}" stroke="#e3e3e3"/>`;
    g += `<text x="${L - 5}" y="${yy + 3}" text-anchor="end" font-size="9" fill="#666">${Math.round(v).toLocaleString("th-TH")}</text>`;
  }
  for (let i = 0; i < b.n; i += every) {
    g += `<text x="${x(i)}" y="${H - 14}" text-anchor="middle" font-size="9" fill="#666">${bucketLabel(b, i)}</text>`;
  }
  g += `<line x1="${L}" y1="${T}" x2="${L}" y2="${H - B}" stroke="#888"/><line x1="${L}" y1="${H - B}" x2="${W - R}" y2="${H - B}" stroke="#888"/>`;

  series.forEach((s, si) => {
    const pts = data[si].map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    g += `<polyline points="${pts}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round"/>`;
    data[si].forEach((v, i) => { g += `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="2.6" fill="${s.color}"/>`; });
  });

  const legend = series.map((s, si) =>
    `<span><i style="background:${s.color}"></i>${esc(s.name)} <b>${fmtMetric(round2(data[si].reduce((a, v) => a + v, 0)))}</b></span>`).join("");

  return `
    <div class="chart-title">ยอดขายตามช่วงเวลา (${statusMetric === "qty" ? "จำนวนชิ้น" : "รายได้ ฿"})</div>
    <div class="chart-note">แต่ละจุดคือยอดขายใน ${stepText(b.step)}</div>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="line chart">${g}</svg>
    <div class="legend">${legend}</div>`;
}

function barChartHTML(rows, series) {
  const tot = series.map(s => ({
    ...s, v: round2(rows.filter(r => r.ownerId === s.uid).reduce((a, r) => a + metricVal(r), 0))
  })).sort((a, c) => c.v - a.v);
  const max = Math.max(...tot.map(t => t.v), 1);
  return `
    <div class="chart-title">เปรียบเทียบยอดขายรวมของแต่ละคน (${statusMetric === "qty" ? "จำนวนชิ้น" : "รายได้ ฿"})</div>
    <div class="chart-note">รวมทั้งหมดตั้งแต่เปิดร้านครั้งแรก</div>
    ${tot.map(t => `
      <div class="brow">
        <span class="bname">${esc(t.name)}</span>
        <div class="btrack"><div class="bfill" style="width:${(t.v / max * 100).toFixed(1)}%;background:${t.color}"></div></div>
        <span class="bval">${fmtMetric(t.v)}</span>
      </div>`).join("")}`;
}

function renderStatus() {
  const store = myStores.find(s => s.id === statusSid);
  const sellerSel = $("statusSeller"), prevSeller = sellerSel.value;
  sellerSel.innerHTML = `<option value="">ทุกคน</option>` +
    (store ? store.memberIds.map(u => `<option value="${u}">${esc(store.memberNames?.[u] ?? "?")}</option>`).join("") : "");
  sellerSel.value = prevSeller;

    let rows = statusSales.filter(s => !s.voided).flatMap(s =>
    s.lines.map((l, idx) => ({ ...l, idx, saleId: s.id, note: l.note ?? "", t: s.createdAt?.toDate?.() ?? new Date() })));
  if (sellerSel.value) rows = rows.filter(r => r.ownerId === sellerSel.value);

  const table = $("statusTable"), chart = $("statusChart");
  const has = rows.length > 0;
  $("statusEmpty").classList.toggle("hidden", has);
  table.classList.toggle("hidden", !has || statusView !== "table");
  chart.classList.toggle("hidden", !has || statusView === "table");
  $("eyeCols").classList.toggle("hidden", statusView !== "table");
  syncViewButtons();

  const total = rows.reduce((s, r) => s + lineTotal(r), 0);
  const by = {};
  rows.forEach(r => { by[r.ownerName] = (by[r.ownerName] || 0) + lineTotal(r); });
  $("statusSummary").innerHTML = has ? `
    <div class="kpi"><div>ยอดรวม<strong>${baht(total)}</strong></div>
    <div>จำนวนที่ขาย<strong>${rows.reduce((s, r) => s + r.qty, 0)} ชิ้น</strong></div></div>
    <div class="kpi" style="flex-wrap:wrap">${Object.entries(by).map(([n, v]) => `<div>${esc(n)}<strong>${baht(v)}</strong></div>`).join("")}</div>` : "";

  if (!has) return;

  if (statusView === "table") {
    const cols = COLS.filter(c => visibleCols.includes(c.k));
    table.innerHTML = `<thead><tr>${cols.map(c => `<th>${c.head}</th>`).join("")}</tr></thead>
      <tbody>${rows.map(r => `<tr>${cols.map(c => `<td class="${c.num ? "num" : ""}">${c.cell(r)}</td>`).join("")}</tr>`).join("")}</tbody>`;
  } else {
    const series = chartSeries(store, rows);
    chart.innerHTML = statusView === "line" ? lineChartHTML(rows, series) : barChartHTML(rows, series);
  }
}

$("eyeCols").onclick = () => {
  $("colsList").innerHTML = COLS.map(c =>
    `<label><input type="checkbox" value="${c.k}" ${visibleCols.includes(c.k) ? "checked" : ""}> ${c.label}</label>`).join("");
  openModal("colsModal");
};
$("colsSave").onclick = () => {
  visibleCols = [...$("colsList").querySelectorAll("input:checked")].map(i => i.value);
  localStorage.setItem("cols", JSON.stringify(visibleCols));
  closeModal("colsModal"); renderStatus();
};

/* ================= เติมสต็อก (ใช้ได้แม้ร้านเปิดอยู่) ================= */
document.body.insertAdjacentHTML("beforeend", `
<div class="modal" id="restockModal">
  <form class="sheet" id="restockForm">
    <button type="button" class="x" id="rsClose">&times;</button>
    <div><b id="rsName"></b></div>
    <div class="muted" id="rsInfo"></div>
    <div class="stepper">
      <span>เติม</span>
      <button type="button" class="mini" id="rsMinus">−</button>
      <input id="rsQty" type="number" min="1" value="1" inputmode="numeric">
      <button type="button" class="mini" id="rsPlus">+</button>
    </div>
    <div class="mfoot">
      <span class="spacer"></span>
      <button class="mini dark" type="submit">Add stock</button>
    </div>
    <div id="rsError" class="error"></div>
  </form>
</div>`);

let rs = { id: null };

function openRestock(it) {
  rs.id = it.id;
  $("rsName").textContent = `${it.name} (${it.itemCode})`;
  $("rsInfo").textContent = `สต็อกตอนนี้ ${it.stock} ชิ้น`;
  $("rsQty").value = 1;
  $("rsError").textContent = "";
  openModal("restockModal");
}

$("rsClose").onclick = () => closeModal("restockModal");
$("rsMinus").onclick = () => { const q = $("rsQty"); q.value = Math.max(1, (parseInt(q.value, 10) || 1) - 1); };
$("rsPlus").onclick = () => { const q = $("rsQty"); q.value = (parseInt(q.value, 10) || 0) + 1; };

$("restockForm").onsubmit = e => {
  e.preventDefault();
  const n = parseInt($("rsQty").value, 10);
  if (!(n >= 1) || n > 100000) { $("rsError").textContent = "ใส่จำนวนตั้งแต่ 1 ขึ้นไป"; return; }
  updateDoc(doc(db, "items", rs.id), { stock: increment(n) })
    .then(() => toast(`เติมสต็อก ${n} ชิ้นแล้ว`))
    .catch(fail);
  closeModal("restockModal");
};

/* ================= Pop-up ยืนยัน ================= */
document.body.insertAdjacentHTML("beforeend", `
<div class="dlg" id="dlg">
  <div class="dlg-box" id="dlgBox" role="alertdialog" aria-modal="true">
    <div class="dlg-icon" id="dlgIcon">?</div>
    <div class="dlg-title" id="dlgTitle"></div>
    <div class="dlg-text" id="dlgText"></div>
    <div class="dlg-btns">
      <button type="button" class="dlg-btn" id="dlgCancel"></button>
      <button type="button" class="dlg-btn ok" id="dlgOk"></button>
    </div>
  </div>
</div>`);

let dlgResolve = null;

function askConfirm({ title, text = "", ok = "ตกลง", cancel = "ยกเลิก", danger = false }) {
  return new Promise(resolve => {
    dlgResolve?.(false);
    dlgResolve = resolve;
    $("dlgTitle").textContent = title;
    $("dlgText").textContent = text;
    $("dlgOk").textContent = ok;
    $("dlgCancel").textContent = cancel;
    $("dlgIcon").textContent = danger ? "!" : "?";
    $("dlgBox").classList.toggle("danger", danger);
    $("dlg").classList.add("open");
    $("dlgCancel").focus();
  });
}

function closeDlg(v) {
  $("dlg").classList.remove("open");
  const r = dlgResolve; dlgResolve = null;
  r?.(v);
}
$("dlgOk").onclick = () => closeDlg(true);
$("dlgCancel").onclick = () => closeDlg(false);
$("dlg").onclick = e => { if (e.target.id === "dlg") closeDlg(false); };
document.addEventListener("keydown", e => { if (e.key === "Escape" && dlgResolve) closeDlg(false); });

/* ================= ธีมสี + ภาษา (ของใครของมัน) ================= */
const THEMES = ["light", "dark", "pastel", "grey"];
const DEFAULT_PREFS = { lang: "th", theme: "light", fs: "s" };
const FONT_SIZES = ["s", "m", "l"];
let prefs = { ...DEFAULT_PREFS };

/* ----- พจนานุกรม [ไทย, อังกฤษ] ----- {0} = ข้อความอะไรก็ได้, {#0} = ตัวเลข ----- */
const T = [
  ["รูปเล็ก", "Small"], ["รูปใหญ่", "Large"], ["รายการ", "List"], ["ข้อความ", "Text"],
  ["หมด", "Sold out"], ["เหลือ {#0}", "{#0} left"],  ["ร้านเปิดอยู่", "Store open"],
  ["ขนาดตัวอักษร", "Text size"], ["เล็ก", "Small"], ["กลาง", "Med"], ["ใหญ่", "Large"],
  // เมนู
  ["ภาษา", "Language"], ["ธีมสี", "Theme"],
  ["สว่าง", "Light"], ["มืด", "Dark"], ["พาสเทล", "Pastel"], ["เทา", "Grey"],
  ["ปิด", "Close"], ["ออกจากระบบ", "Log out"],
  ["ตกลง", "OK"], ["ยกเลิก", "Cancel"],
  // แท็บและหัวข้อ
  ["ร้านค้า", "The store"], ["สต็อกของฉัน", "My stock"], ["สถานะการขาย", "Selling status"],
  ["ร้านพาร์ตเนอร์ของฉัน", "My partner store"],
  ["แก้ไขในร้าน", "Edit inside"], ["เปิดร้าน", "Open store"], ["ปิดร้าน", "Close store"],
  ["นำเข้ารูป", "Import picture"], ["เปลี่ยนรูป", "Change picture"],
  ["สร้างสินค้า", "Create item"], ["บันทึกสินค้า", "Save item"],
  ["สร้างร้าน", "Create shop"], ["บันทึกร้าน", "Save store"],
  ["จำนวน", "Amount"], ["เติม", "Add"], ["เติมสต็อก", "Add stock"], ["+ เติมสต็อก", "+ Restock"],
  ["ยอมรับ", "Accept"], ["ปฏิเสธ", "Decline"], ["เจ้าของ:", "Owner:"],
  ["ผู้ร่วมร้าน: {0}", "Collabor: {0}"], ["สต็อก: {#0}", "Stock: {#0}"],
  ["● ร้านเปิดอยู่", "● Store is open"],
  ["ชวนคุณร่วมร้าน", "invited you to join"], ["ไม่มีคำเชิญ", "No invitations"],
  ["เข้าร่วมร้าน {0} แล้ว", "Joined store {0}"],
  // ข้อความแจ้ง
  ["ไม่มีสิทธิ์ทำรายการนี้ (เช็ก Security Rules)", "Permission denied (check Security Rules)"],
  ["เกิดข้อผิดพลาด", "Something went wrong"],
  ["Username นี้ถูกใช้แล้ว", "This username is already taken"],
  ["Username หรือรหัสผ่านไม่ถูกต้อง", "Wrong username or password"],
  ["รหัสผ่านต้องมีอย่างน้อย 6 ตัว", "Password must be at least 6 characters"],
  ["เชื่อมต่ออินเทอร์เน็ตไม่ได้", "Can't connect to the internet"],
  ["สร้างสินค้าได้สูงสุด {#0} ชิ้น", "You can create up to {#0} items"],
  ["เปิดไฟล์รูปไม่ได้", "Can't open this image file"],
  ["ยังไม่ได้รหัสประจำบัญชี ลองรีเฟรชหน้าเว็บ", "Account code not ready yet. Try refreshing the page"],
  ["จองรหัสประจำบัญชีไม่สำเร็จ (เช็กว่า Publish Rules ชุดใหม่แล้ว)", "Could not reserve an account code (check that the new Rules are published)"],
  ["ไม่มีเลขว่างแล้ว", "No free numbers left"],
  ["ร้านเปิดอยู่ เติมสต็อกได้อย่างเดียว", "Store is open. You can only restock"],
  ["ร้านยังไม่เปิด เฉพาะเจ้าของร้านเท่านั้นที่เปิดร้านได้", "The store isn't open yet. Only the owner can open it"],
  ["ร้านกำลังเปิดอยู่ แก้ไขสินค้าในร้านไม่ได้ ต้องให้เจ้าของปิดร้านก่อน", "The store is open, so its items can't be edited. The owner must close it first"],
  ["ร้านกำลังเปิดอยู่ ต้องปิดร้านก่อนจึงจะลบร้านได้", "The store is open. Close it before deleting"],
  ["ร้านกำลังเปิดอยู่ แก้ไขสินค้าในร้านไม่ได้", "The store is open, so its items can't be edited"],
  ["ร้านนี้ถูกปิดแล้ว", "This store has been closed"],
  ["ร้านนี้ถูกลบแล้ว", "This store has been deleted"],
  ["ปิดร้านแล้ว", "Store closed"],
  ["เจ้าของร้านปิดร้านแล้ว", "The owner closed the store"],
  ["เจ้าของร้านเปิดร้านแล้ว จึงออกจากหน้าแก้ไข", "The owner opened the store, so you left the edit page"],
  ["คุณไม่ได้อยู่ในร้านนี้แล้ว", "You are no longer in this store"],
  ["คุณสร้างร้านครบ {#0} ร้านแล้ว", "You have created all {#0} stores"],
  ["นี่คือบัญชีของคุณเอง", "That's your own account"],
  ["เพิ่มคนนี้แล้ว", "Already added"],
  ["เพิ่ม collabor ได้สูงสุด {#0} คน", "You can add up to {#0} collabors"],
  ["ไม่พบ username นี้", "Username not found"],
  ["ค้นหาไม่ได้ (เช็กอินเทอร์เน็ตและ Rules)", "Search failed (check internet and Rules)"],
  ["ยังไม่ได้เพิ่มสินค้า เปิดแถบ My stock ด้านล่างเพื่อเลือก", "No items yet. Open the My stock drawer below to pick some"],
  ["ยังไม่ได้เพิ่มสินค้า", "No items yet"],
  ["ไม่มีสินค้าในร้านนี้", "No items in this store"],
  ["ถอดสินค้าออกจากร้านแล้ว", "Item removed from the store"],
  ["เลือกแล้ว {#0}", "Selected {#0}"],
  ["เพิ่ม {#0} รายการเข้าร้านแล้ว", "Added {#0} items to the store"],
  ["สินค้าทั้งหมดอยู่ในร้านนี้แล้ว", "All your items are already in this store"],
  ["ยังไม่มีสินค้า สร้างได้ที่แท็บ My stock", "No items yet. Create some in the My stock tab"],
  ["{0} · เหลือ {#1}", "{0} · {#1} left"], ["{0} · หมด", "{0} · Sold out"],
  // แคชเชียร์
  ["ยอดสุทธิ", "Net total"], ["รับเงิน", "Cash received"], ["เงินทอน", "Change"],
  ["คิดเงิน", "Checkout"], ["ส่วนลด", "Discount"], ["เงินไม่พอ", "Not enough cash"],
  ["ตะกร้า ({#0})", "Cart ({#0})"],
  ["ยังไม่มีสินค้าในตะกร้า แตะสินค้าด้านบนเพื่อเพิ่ม", "The cart is empty. Tap an item above to add it"],
  ["รวม {0} · ลด {1} ·", "Subtotal {0} · Discount {1} ·"], ["สุทธิ {0}", "Net {0}"],
  ["สินค้าหมด ถ้าเป็นของคุณกด + เติมสต็อกได้", "Sold out. If it's yours, tap + Restock"],
  ["สินค้านี้เหลือในสต็อก {#0} ชิ้น", "Only {#0} left in stock"],
  ["ร้านปิดอยู่ ขายไม่ได้", "The store is closed, can't sell"],
  ['"{0}" เหลือไม่พอ', '"{0}" is low on stock'],
  ["บันทึกการขายแล้ว", "Sale recorded"], ["ขายแล้ว เงินทอน {0}", "Sold. Change {0}"],
  ["เฉพาะเจ้าของร้านเท่านั้นที่ปิดร้านได้", "Only the owner can close the store"],
  ["สต็อกตอนนี้ {#0} ชิ้น", "Current stock: {#0}"],
  ["ใส่จำนวนตั้งแต่ 1 ขึ้นไป", "Enter 1 or more"],
  ["เติมสต็อก {#0} ชิ้นแล้ว", "Added {#0} to stock"],
  // Pop-up ยืนยัน
  ["ออกจากระบบ?", "Log out?"], ["คุณต้องการออกจากระบบใช่ไหม", "Do you want to log out?"],
  ["ลบสินค้านี้?", "Delete this item?"],
  ["สินค้าจะหายจาก My stock และจากร้านทั้งหมด\nประวัติการขายเดิมยังอยู่", "The item will be removed from My stock and all stores\nPast sales history is kept"],
  ["ลบสินค้า", "Delete item"],
  ["ลบร้านนี้?", "Delete this store?"],
  ["ร้านจะถูกซ่อนและคืนโควตาร้านให้คุณ\nประวัติการขายยังอยู่ในระบบ", "The store will be hidden and your store quota returned\nSales history is kept"],
  ["ลบร้าน", "Delete store"],
  ['เปิดร้าน "{0}"?', 'Open store "{0}"?'],
  ["ระหว่างเปิดร้านจะแก้ไขสินค้าในร้านไม่ได้\nและสินค้าใน My stock ที่อยู่ในร้านนี้ก็แก้ไม่ได้ (เติมสต็อกได้)", "While the store is open, its items can't be edited\nItems in My stock that are in this store are locked too (restocking is allowed)"],
  ["ออกจากหน้านี้?", "Leave this page?"],
  ["ในตะกร้ายังมีสินค้าที่ยังไม่ได้คิดเงิน\nถ้าออก ตะกร้าจะถูกล้าง", "The cart still has unpaid items\nIf you leave, the cart will be cleared"],
  ["ออกจากหน้านี้", "Leave"], ["อยู่ต่อ", "Stay"],
  ["ปิดร้าน?", "Close the store?"],
  ["ในตะกร้ายังมีสินค้าที่ยังไม่ได้คิดเงิน\nทุกคนในร้านจะถูกพากลับหน้า The store", "The cart still has unpaid items\nEveryone in the store will be sent back to The store page"],
  ["ทุกคนในร้านจะถูกพากลับหน้า The store\nหลังปิดจะกลับมาแก้ไขสินค้าในร้านได้", "Everyone in the store will be sent back to The store page\nAfter closing you can edit the store's items again"],
  // Selling status
  ["ทุกคน", "Everyone"], ["ตาราง", "Table"], ["กราฟเส้น", "Line chart"], ["กราฟแท่ง", "Bar chart"],
  ["รายได้", "Income"], ["จำนวนชิ้น", "Pieces"],
  ["ยอดรวม", "Total"], ["จำนวนที่ขาย", "Items sold"], ["{#0} ชิ้น", "{#0} pcs"], ["{#0} รายการ", "{#0} items"],
  ["ยอดขายตามช่วงเวลา (จำนวนชิ้น)", "Sales over time (pieces)"],
  ["ยอดขายตามช่วงเวลา (รายได้ ฿)", "Sales over time (income ฿)"],
  ["เปรียบเทียบยอดขายรวมของแต่ละคน (จำนวนชิ้น)", "Total sales by seller (pieces)"],
  ["เปรียบเทียบยอดขายรวมของแต่ละคน (รายได้ ฿)", "Total sales by seller (income ฿)"],
  ["รวมทั้งหมดตั้งแต่เปิดร้านครั้งแรก", "Total since the store first opened"]
];
[5, 10, 15, 30].forEach(m => T.push([`แต่ละจุดคือยอดขายใน ${m} นาที`, `Each point is sales within ${m} minutes`]));
[1, 2, 3, 6, 12].forEach(h => T.push([`แต่ละจุดคือยอดขายใน ${h} ชั่วโมง`, `Each point is sales within ${h} hour${h > 1 ? "s" : ""}`]));
T.push(["แต่ละจุดคือยอดขายใน 1 วัน", "Each point is sales within 1 day"]);

// ข้อความที่ต้นฉบับในโค้ดเป็นภาษาผสม: แปลทางเดียว
const X_EN = [
  ["Income (หลังส่วนลด)", "Income (after discount)"],
  ["Seller (เจ้าของสินค้า)", "Seller (item owner)"]
];
const X_TH = [
  ["LogIn", "เข้าสู่ระบบ"], ["Log in", "เข้าสู่ระบบ"], ["SignIn", "สมัครสมาชิก"], ["Sign in", "สมัครสมาชิก"],
  ["No account? Sign In", "ยังไม่มีบัญชี? สมัครสมาชิก"], ["Already have account? Log In", "มีบัญชีแล้ว? เข้าสู่ระบบ"],
  ["Username", "ชื่อผู้ใช้"], ["Password", "รหัสผ่าน"],
  ["Item name", "ชื่อสินค้า"], ["Item ID", "รหัสสินค้า"], ["Price", "ราคา"],
  ["Time", "เวลา"], ["Date", "วันที่"], ["Date Day/month/year", "วันที่ (วัน/เดือน/ปี)"],
  ["Picture", "รูป"], ["Item picture", "รูปสินค้า"], ["Sold", "ขายแล้ว"], ["Sold Amount", "จำนวนที่ขาย"],
  ["Seller", "ผู้ขาย"], ["Income (หลังส่วนลด)", "รายได้ (หลังส่วนลด)"], ["Seller (เจ้าของสินค้า)", "ผู้ขาย (เจ้าของสินค้า)"]
];
const FRAG_EN = [["รอตอบรับ", "pending"], ["จะส่งคำเชิญ", "invite will be sent"]];
const FRAG_TH = [["(you)", "(คุณ)"]];

/* ----- ตัวแปลอัตโนมัติ ----- */
const compile = p => {
  const idx = [];
  let re = "^";
  p.split(/\{(#?\d)\}/).forEach((s, i) => {
    if (i % 2 === 0) re += s.replace(/[.*+?^${}()|[\]\\]/g, "\\CODEBLOCK1");
    else { idx.push(Number(s.replace("#", ""))); re += s[0] === "#" ? "([\\d.,]+)" : "([\\s\\S]*?)"; }
  });
  return { re: new RegExp(re + "$"), idx };
};
const TH2EN = new Map(), EN2TH = new Map(), PAT_EN = [], PAT_TH = [];

T.forEach(([th, en]) => {
  if (/\{#?\d\}/.test(th)) { PAT_EN.push({ ...compile(th), to: en }); PAT_TH.push({ ...compile(en), to: th }); }
  else { TH2EN.set(th, en); EN2TH.set(en, th); }
});
X_EN.forEach(([a, b]) => TH2EN.set(a, b));
X_TH.forEach(([a, b]) => EN2TH.set(a, b));
const untranslated = new Set();
window.__untranslated = untranslated;   // ดูข้อความที่ยังไม่ได้แปล: console.log([...__untranslated])

function trCore(c) {
  const en = prefs.lang === "en";
  const map = en ? TH2EN : EN2TH;
  if (map.has(c)) return map.get(c);
  for (const r of (en ? PAT_EN : PAT_TH)) {
    const m = r.re.exec(c);
    if (m) {
      const v = [];
      r.idx.forEach((k, i) => { v[k] = m[i + 1]; });
      return r.to.replace(/\{#?(\d)\}/g, (_, n) => v[n]);
    }
  }
  let o = c;
  for (const [a, b] of (en ? FRAG_EN : FRAG_TH)) o = o.split(a).join(b);
  if (en && /[\u0E00-\u0E7F]/.test(o)) untranslated.add(c);
  return o;
}

function tr(s) {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s);
  if (!m[2]) return s;
  const out = trCore(m[2]);
  return out === m[2] ? s : m[1] + out + m[3];
}

const SKIP = new Set(["SCRIPT", "STYLE", "TEXTAREA", "NOSCRIPT"]);
const textRec = new WeakMap(), attrRec = new WeakMap();

function doText(n) {
  if (!n.parentNode || SKIP.has(n.parentNode.nodeName)) return;
  let rec = textRec.get(n);
  if (!rec || n.data !== rec.shown) { rec = { orig: n.data, shown: n.data }; textRec.set(n, rec); }
  const out = tr(rec.orig);
  if (out !== n.data) n.data = out;
  rec.shown = n.data;
}

function doAttr(el, a) {
  if (!el.hasAttribute(a)) return;
  let all = attrRec.get(el); if (!all) { all = {}; attrRec.set(el, all); }
  let rec = all[a];
  const cur = el.getAttribute(a);
  if (!rec || cur !== rec.shown) { rec = { orig: cur, shown: cur }; all[a] = rec; }
  const out = tr(rec.orig);
  if (out !== cur) el.setAttribute(a, out);
  rec.shown = out;
}
const ATTRS = ["placeholder", "title"];
function walk(n) {
  if (n.nodeType === 3) return doText(n);
  if (n.nodeType !== 1 || SKIP.has(n.nodeName)) return;
  ATTRS.forEach(a => doAttr(n, a));
  n.querySelectorAll("[placeholder],[title]").forEach(el => ATTRS.forEach(a => doAttr(el, a)));
  const w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
  let t; while ((t = w.nextNode())) doText(t);
}

const obs = new MutationObserver(recs => {
  for (const r of recs) {
    if (r.type === "childList") r.addedNodes.forEach(walk);
    else if (r.type === "characterData") doText(r.target);
    else if (r.type === "attributes") doAttr(r.target, r.attributeName);
  }
  obs.takeRecords();   // ทิ้งการเปลี่ยนแปลงที่ตัวแปลทำเอง
});
obs.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
function retranslateAll() { walk(document.body); obs.takeRecords(); }

/* ----- เมนูผู้ใช้ ----- */
document.body.insertAdjacentHTML("beforeend", `
<div class="dlg" id="menuDlg">
  <div class="dlg-box menu-box" role="dialog" aria-modal="true">
    <div class="menu-user"><span class="menu-avatar" id="menuAvatar"></span><b id="menuName"></b></div>
    <div class="menu-sec">ภาษา</div>
    <div class="menu-seg" id="langSeg">
      <button type="button" data-lang="th">ไทย</button>
      <button type="button" data-lang="en">English</button>
    </div>
    <div class="menu-sec">ธีมสี</div>
    <div class="swatches" id="themeSeg">
      <button type="button" class="swatch" data-t="light"><i></i>สว่าง</button>
      <button type="button" class="swatch" data-t="dark"><i></i>มืด</button>
      <button type="button" class="swatch" data-t="pastel"><i></i>พาสเทล</button>
      <button type="button" class="swatch" data-t="grey"><i></i>เทา</button>
    </div>
    <div class="menu-sec">ขนาดตัวอักษร</div>
    <div class="menu-seg" id="fsSeg">
      <button type="button" class="fsbtn" data-fs="s"><b class="a-s">A</b><span>เล็ก</span></button>
      <button type="button" class="fsbtn" data-fs="m"><b class="a-m">A</b><span>กลาง</span></button>
      <button type="button" class="fsbtn" data-fs="l"><b class="a-l">A</b><span>ใหญ่</span></button>
    </div>
    <div class="dlg-btns" style="margin-top:18px">
      <button type="button" class="dlg-btn" id="menuClose">ปิด</button>
      <button type="button" class="dlg-btn red" id="menuLogout">ออกจากระบบ</button>
    </div>
  </div>
</div>`);

function syncMenu() {
  $("langSeg").querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.lang === prefs.lang));
  $("themeSeg").querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.t === prefs.theme));
  $("fsSeg").querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.fs === prefs.fs));
}

function openMenu() {
  const n = me?.name || "";
  $("menuName").textContent = n;
  $("menuAvatar").textContent = n.charAt(0).toUpperCase();
  syncMenu();
  $("menuDlg").classList.add("open");
}
const closeMenu = () => $("menuDlg").classList.remove("open");

$("userBtn").onclick = openMenu;
$("menuClose").onclick = closeMenu;
$("menuDlg").onclick = e => { if (e.target.id === "menuDlg") closeMenu(); };
document.addEventListener("keydown", e => { if (e.key === "Escape") closeMenu(); });
$("menuLogout").onclick = async () => {
  closeMenu();
  const ok = await askConfirm({ title: "ออกจากระบบ?", text: "คุณต้องการออกจากระบบใช่ไหม", ok: "ออกจากระบบ" });
  if (ok) signOut(auth);
};

/* ----- ค่าที่เลือก: เก็บแยกตามบัญชี ----- */
const prefKey = uid => `prefs:${uid}`;
const loadLocal = uid => { try { return uid ? JSON.parse(localStorage.getItem(prefKey(uid))) : null; } catch { return null; } };

function applyPrefs(p) {
  prefs = {
    lang: p?.lang === "en" ? "en" : "th",
    theme: THEMES.includes(p?.theme) ? p.theme : "light",
    fs: FONT_SIZES.includes(p?.fs) ? p.fs : "s"
  };
  document.documentElement.dataset.theme = prefs.theme;
  document.documentElement.dataset.fs = prefs.fs;
  document.documentElement.lang = prefs.lang;
  retranslateAll();
  syncMenu();
}

function savePrefs() {
  const u = auth.currentUser; if (!u) return;
  localStorage.setItem(prefKey(u.uid), JSON.stringify(prefs));
  setDoc(doc(db, "users", u.uid), { prefs }, { merge: true }).catch(() => {});
}

$("langSeg").onclick = e => {
  const b = e.target.closest("[data-lang]"); if (!b) return;
  applyPrefs({ ...prefs, lang: b.dataset.lang }); savePrefs();
};
$("themeSeg").onclick = e => {
  const b = e.target.closest("[data-t]"); if (!b) return;
  applyPrefs({ ...prefs, theme: b.dataset.t }); savePrefs();
};

$("fsSeg").onclick = e => {
  const b = e.target.closest("[data-fs]"); if (!b) return;
  applyPrefs({ ...prefs, fs: b.dataset.fs }); savePrefs();
};

onAuthStateChanged(auth, async user => {
  if (!user) { localStorage.removeItem("lastUid"); applyPrefs(DEFAULT_PREFS); return; }
  localStorage.setItem("lastUid", user.uid);
  applyPrefs(loadLocal(user.uid) || DEFAULT_PREFS);
  try {
    const snap = await getDoc(doc(db, "users", user.uid));
    const p = snap.data()?.prefs;
    if (p && auth.currentUser?.uid === user.uid) {
      localStorage.setItem(prefKey(user.uid), JSON.stringify(p));
      applyPrefs(p);
    }
  } catch { /* ใช้ค่าในเครื่องต่อไป */ }

});

// เปิดหน้าเว็บ: ใช้ค่าของบัญชีล่าสุดก่อน เพื่อไม่ให้สีกะพริบ
applyPrefs(loadLocal(localStorage.getItem("lastUid")) || DEFAULT_PREFS);

/* ================= มุมมองของ My stock และ Edit inside ================= */
const ITEM_VIEWS = ["grid3", "grid2", "list", "text"];
const VIEW_WRAP = { grid3: "grid3", grid2: "grid2", list: "plist", text: "plist tight" };
const pickView = (key, def) => ITEM_VIEWS.includes(localStorage.getItem(key)) ? localStorage.getItem(key) : def;
let stockView = pickView("stockView", "grid2");
let editMode = pickView("editViewMode", "grid3");

const viewSegHTML = (segId, attr) => `
  <div class="seg" id="${segId}">
    <button type="button" data-${attr}="grid3">รูปเล็ก</button>
    <button type="button" data-${attr}="grid2">รูปใหญ่</button>
    <button type="button" data-${attr}="list">รายการ</button>
    <button type="button" data-${attr}="text">ข้อความ</button>
  </div>`;

// ปุ่มสลับมุมมอง (สร้างจากตรงนี้ ไม่ต้องแก้ index.html)
$("stockList").insertAdjacentHTML("beforebegin", `<div class="viewbar" id="stockViewBar">${viewSegHTML("stockSeg", "sv")}</div>`);
$("editBody").insertAdjacentHTML("beforebegin", `<div class="viewbar" id="editViewBar">${viewSegHTML("editSeg", "ev")}</div>`);

$("stockViewBar").onclick = e => {
  const b = e.target.closest("[data-sv]"); if (!b) return;
  stockView = b.dataset.sv;
  localStorage.setItem("stockView", stockView);
  renderStock();
};
$("editViewBar").onclick = e => {
  const b = e.target.closest("[data-ev]"); if (!b) return;
  editMode = b.dataset.ev;
  localStorage.setItem("editViewMode", editMode);
  renderEdit();
};

/* ----- My stock ----- */
function stockItemHTML(i) {
  const locked = lockedItem(i);
  const pencil = `<button type="button" class="pencil inl" data-edit="${i.id}" aria-label="edit">${ic("pencil")}</button>`;
  const stock = `Stock: ${i.stock}`;

  if (stockView === "text") return `
    <div class="prow compact">
      <span class="pname"><b>${esc(i.name)}</b> <span class="muted">${esc(i.itemCode)}</span></span>
      <span class="pprice">${baht(i.price)}</span>
      <span class="pstock">${stock}</span>
      ${locked ? `<span class="lockmsg">ร้านเปิดอยู่</span>` : ""}
      ${pencil}
    </div>`;

  if (stockView === "list") return `
    <div class="prow">
      ${pic(i.thumbData || i.imageData, "pthumb")}
      <div class="pinfo">
        <b>${esc(i.name)}</b>
        <span class="muted">${esc(i.itemCode)} · ${baht(i.price)}</span>
        ${locked ? `<span class="lockmsg">ร้านเปิดอยู่ เติมสต็อกได้อย่างเดียว</span>` : ""}
      </div>
      <span class="pstock">${stock}</span>
      ${pencil}
    </div>`;

  const small = stockView === "grid3";
  return `
    <div class="card">
      <button type="button" class="pencil" data-edit="${i.id}" aria-label="edit">${ic("pencil")}</button>
      ${pic(i.imageData)}
      <div class="t"><b>${esc(i.name)}</b></div>
      ${small
        ? `<div class="muted">${baht(i.price)}</div><div class="muted">${stock}</div>`
        : `<div class="row"><span class="muted">${esc(i.itemCode)}</span><span>${baht(i.price)}</span></div><div class="muted">${stock}</div>`}
      ${locked ? `<div class="lockmsg">${small ? "ร้านเปิดอยู่" : "ร้านเปิดอยู่ เติมสต็อกได้อย่างเดียว"}</div>` : ""}
    </div>`;
}

function renderStock() {
  $("stockCount").textContent = `${myItems.length}/${MAX_ITEMS}`;
  $("stockEmpty").classList.toggle("hidden", myItems.length > 0);
  $("stockViewBar").classList.toggle("hidden", myItems.length === 0);
  $("stockSeg").querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.sv === stockView));

  const list = $("stockList");
  list.classList.remove("grid", "grid2", "grid3", "plist", "tight");
  VIEW_WRAP[stockView].split(" ").forEach(c => list.classList.add(c));
  list.innerHTML = myItems.map(stockItemHTML).join("");
}

/* ----- Edit inside ----- */
function editItemHTML(i, mine) {
  const rmTile = mine ? `<button type="button" class="rm" data-remove="${i.id}" aria-label="remove from store">&times;</button>` : "";
  const rmRow = mine ? `<button type="button" class="crm" data-remove="${i.id}" aria-label="remove from store">&times;</button>` : "";

  if (editMode === "text") return `
    <div class="prow compact">
      <span class="pname"><b>${esc(i.name)}</b> <span class="muted">${esc(i.itemCode)}</span></span>
      <span class="pprice">${baht(i.price)}</span>
      <span class="pstock">เหลือ ${i.stock}</span>
      ${rmRow}
    </div>`;

  if (editMode === "list") return `
    <div class="prow">
      ${pic(i.thumbData || i.imageData, "pthumb")}
      <div class="pinfo">
        <b>${esc(i.name)}</b>
        <span class="muted">${esc(i.itemCode)} · ${baht(i.price)} · เหลือ ${i.stock}</span>
      </div>
      ${rmRow}
    </div>`;

  return `
    <div class="tile">
      ${rmTile}
      ${pic(i.imageData)}
      <div class="t"><b>${esc(i.name)}</b></div>
      ${editMode === "grid2" ? `<div class="muted">${esc(i.itemCode)}</div>` : ""}
      <div class="muted">${baht(i.price)} · เหลือ ${i.stock}</div>
    </div>`;
}

function renderEdit() {
  const s = edit.store;
  if (!s || $("editView").classList.contains("hidden")) return;
  $("editStoreName").textContent = s.name;
  $("editSeg").querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.ev === editMode));
  const nameOf = uid => s.memberNames?.[uid] ?? "?";

  const activeUid = $("memberBar").querySelector(".active")?.dataset.jump;
  $("memberBar").innerHTML = s.memberIds.map(uid =>
    `<button type="button" class="mchip ${uid === activeUid ? "active" : ""}" data-jump="${uid}">${esc(nameOf(uid))}${uid === me.uid ? " (you)" : ""}</button>`
  ).join("");

  const wrap = VIEW_WRAP[editMode];
  $("editBody").innerHTML = s.memberIds.map(uid => {
    const mine = uid === me.uid;
    const items = edit.listed.filter(i => i.ownerId === uid).sort((a, b) => a.name.localeCompare(b.name));
    const emptyText = mine ? "ยังไม่ได้เพิ่มสินค้า เปิดแถบ My stock ด้านล่างเพื่อเลือก" : "ยังไม่ได้เพิ่มสินค้า";
    return `<h3 class="sec" id="sec-${uid}">${esc(nameOf(uid))}${mine ? " (you)" : ""} <small>${items.length} รายการ</small></h3>` +
      (items.length
        ? `<div class="${wrap}">${items.map(i => editItemHTML(i, mine)).join("")}</div>`
        : `<div class="empty small">${emptyText}</div>`);
  }).join("");
}

/* ================= Responsive: ตรวจแท็ก viewport ================= */
(function ensureViewport() {
  let m = document.querySelector('meta[name="viewport"]');
  if (!m) { m = document.createElement("meta"); m.name = "viewport"; document.head.appendChild(m); }
  if (!/width\s*=\s*device-width/.test(m.content)) m.content = "width=device-width, initial-scale=1";
})();

/* ================= หมายเหตุโปรโมชั่น ================= */
const NOTE_PRESETS = [
  ["1 แถม 1", "Buy 1 get 1"], ["ซื้อ 2 ถูกกว่า", "Buy 2 for less"], ["ซื้อ 3 ถูกกว่า", "Buy 3 for less"],
  ["ลดราคาพิเศษ", "Special discount"], ["ราคาเซ็ต", "Bundle price"], ["ของแถม", "Free gift"],
  ["ลูกค้าประจำ", "Regular customer"], ["ราคาเพื่อน", "Friend price"], ["ล้างสต็อก", "Clearance"],
  ["สินค้าตำหนิ", "Slightly damaged"], ["ลดท้ายวัน", "End-of-day discount"], ["ต่อรองราคา", "Negotiated price"],
  ["คูปอง", "Coupon"], ["สินค้าตัวอย่าง", "Display item"]
];
[...NOTE_PRESETS,
  ["หมายเหตุ", "Note"], ["+ หมายเหตุ", "+ Note"], ["แก้ไขหมายเหตุ", "Edit note"], ["แก้ไข", "Edit"],
  ["บันทึก", "Save"], ["ล้าง", "Clear"], ["หรือพิมพ์หมายเหตุเอง", "Or type your own note"]
].forEach(([th, en]) => { TH2EN.set(th, en); EN2TH.set(en, th); });
EN2TH.set("Note", "หมายเหตุ");

document.body.insertAdjacentHTML("beforeend", `
<div class="dlg" id="noteDlg">
  <div class="dlg-box menu-box" role="dialog" aria-modal="true">
    <div class="dlg-title">หมายเหตุ</div>
    <div class="dlg-text" id="noteSub"></div>
    <div class="nchips" id="noteChips">${NOTE_PRESETS.map(([v]) =>
      `<button type="button" class="nchip" data-v="${esc(v)}">${esc(v)}</button>`).join("")}</div>
    <input id="noteInput" maxlength="60" placeholder="หรือพิมพ์หมายเหตุเอง" autocomplete="off">
    <div class="dlg-btns" style="margin-top:14px">
      <button type="button" class="dlg-btn" id="noteClear">ล้าง</button>
      <button type="button" class="dlg-btn" id="noteCancel">ยกเลิก</button>
      <button type="button" class="dlg-btn ok" id="noteOk">บันทึก</button>
    </div>
  </div>
</div>`);

let noteResolve = null;

function syncNoteChips() {
  const val = $("noteInput").value.trim();
  $("noteChips").querySelectorAll(".nchip").forEach(c =>
    c.classList.toggle("on", val !== "" && (val === c.dataset.v || val === tr(c.dataset.v))));
}

// คืนค่า: ข้อความหมายเหตุ ("" = ล้าง) หรือ null = ยกเลิก
function askNote({ sub = "", current = "" } = {}) {
  return new Promise(resolve => {
    noteResolve?.(null);
    noteResolve = resolve;
    $("noteSub").textContent = sub;
    $("noteInput").value = current ? tr(current) : "";
    syncNoteChips();
    $("noteDlg").classList.add("open");
  });
}
function finishNote(v) {
  $("noteDlg").classList.remove("open");
  const r = noteResolve; noteResolve = null;
  r?.(v);
}
$("noteChips").onclick = e => {
  const c = e.target.closest("[data-v]"); if (!c) return;
  $("noteInput").value = tr(c.dataset.v);
  syncNoteChips();
};
$("noteInput").oninput = syncNoteChips;
$("noteInput").onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); finishNote($("noteInput").value.trim()); } };
$("noteOk").onclick = () => finishNote($("noteInput").value.trim());
$("noteClear").onclick = () => finishNote("");
$("noteCancel").onclick = () => finishNote(null);
$("noteDlg").onclick = e => { if (e.target.id === "noteDlg") finishNote(null); };
document.addEventListener("keydown", e => { if (e.key === "Escape" && noteResolve) finishNote(null); });

/* ----- ปุ่มหมายเหตุในตะกร้า ----- */
$("cartList").addEventListener("click", async e => {
  const b = e.target.closest("[data-note]"); if (!b) return;
  const uid = b.dataset.note;
  const name = pos.store?.memberNames?.[uid] ?? "";
  const v = await askNote({ sub: name, current: pos.notes[uid] || "" });
  if (v === null) return;
  if (v) pos.notes[uid] = v; else delete pos.notes[uid];
  renderCart();
});

/* ----- คอลัมน์ Note ในตาราง Selling status ----- */
const noteCell = r => `<span class="ncell">${r.note ? `<span class="notetag">${esc(r.note)}</span>` : ""}` +
  `<button type="button" class="mini" data-nsale="${r.saleId}" data-nidx="${r.idx}">${r.note ? "แก้ไข" : "+ หมายเหตุ"}</button></span>`;
COLS.push({ k: "note", label: "Note", head: "Note", cell: noteCell });

// ผู้ใช้เดิมที่เคยเลือกคอลัมน์ไว้: เปิดคอลัมน์ Note ให้หนึ่งครั้ง
if (!localStorage.getItem("colsNoteAdded")) {
  if (!visibleCols.includes("note")) visibleCols.push("note");
  localStorage.setItem("cols", JSON.stringify(visibleCols));
  localStorage.setItem("colsNoteAdded", "1");
}

$("statusTable").onclick = async e => {
  const b = e.target.closest("[data-nsale]"); if (!b) return;
  const saleId = b.dataset.nsale;
  const idx = Number(b.dataset.nidx);
  const saleRef = doc(db, "stores", statusSid, "sales", saleId);
  const sale = statusSales.find(s => s.id === saleId);
  const line = sale?.lines[idx]; if (!line) return;

  const v = await askNote({ sub: `${line.name} (${line.itemCode})`, current: line.note ?? "" });
  if (v === null) return;

  runTransaction(db, async tx => {
    const snap = await tx.get(saleRef);
    if (!snap.exists()) return;
    const data = snap.data();
    const lines = data.lines || [];
    if (lines[idx]) {
      lines[idx].note = v;
      tx.update(saleRef, { lines });
    }
  }).catch(fail);
};

retranslateAll();
renderStatus();