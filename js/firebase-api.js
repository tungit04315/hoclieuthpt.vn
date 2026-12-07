/**
 * LỚP DỮ LIỆU FIREBASE – KHÔNG DÙNG CLOUD FUNCTIONS.
 * Authentication + Firestore + Storage được gọi thẳng từ trình duyệt; quyền hạn do firestore.rules / storage.rules bảo vệ.
 * Cùng giao diện Api.* với mock-api.js nên app.js dùng được cả hai (đổi dòng import ở đầu app.js).
 *
 * Vai trò (STUDENT / TEACHER / ADMIN) và trạng thái khóa lấy từ tài liệu users/{uid} (không dùng custom claims).
 */
import { initializeApp, getApps } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js';
import {
  getAuth, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut, onAuthStateChanged, updatePassword,
  reauthenticateWithCredential, EmailAuthProvider, sendPasswordResetEmail, deleteUser, connectAuthEmulator,
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js';
import {
  getFirestore, collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc, query, where, orderBy, limit as qLimit,
  writeBatch, runTransaction, serverTimestamp, Timestamp, increment, arrayUnion, getCountFromServer, connectFirestoreEmulator,
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';
import { getStorage, ref, uploadBytes, getDownloadURL, deleteObject, connectStorageEmulator } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-storage.js';
import { firebaseConfig, USE_EMULATOR } from './firebase-config.js';
import { derive, rankSearch, popularity, freshness, normalize } from './search-core.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app), db = getFirestore(app), storage = getStorage(app);
if (USE_EMULATOR) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080); connectStorageEmulator(storage, '127.0.0.1', 9199);
}

/* ========== Lỗi: luôn chuẩn hóa thành Error { code, message } để giao diện hiển thị ========== */
const err = (code, message) => Object.assign(new Error(message), { code, message, isApp: true });
const NET = () => ['NETWORK_ERROR', USE_EMULATOR ? 'Không kết nối được Firebase Emulator. Hãy chạy: firebase emulators:start' : 'Không có kết nối mạng tới Firebase'];
const BAD_LOGIN = ['INVALID_CREDENTIALS', 'Tài khoản hoặc mật khẩu không đúng'];
const MAP = {
  'auth/invalid-credential': BAD_LOGIN, 'auth/wrong-password': BAD_LOGIN, 'auth/user-not-found': BAD_LOGIN, 'auth/invalid-email': BAD_LOGIN,
  'auth/user-disabled': ['ACCOUNT_DISABLED', 'Tài khoản đã bị khóa'],
  'auth/email-already-in-use': ['ALREADY_EXISTS', 'Email hoặc số điện thoại này đã được đăng ký'],
  'auth/weak-password': ['VALIDATION_ERROR', 'Mật khẩu phải có ít nhất 6 ký tự'],
  'auth/too-many-requests': ['TOO_MANY_REQUESTS', 'Thử quá nhiều lần, vui lòng đợi'],
  'auth/operation-not-allowed': ['AUTH_NOT_ENABLED', 'Chưa bật đăng nhập Email/Mật khẩu trong Firebase Console (Authentication → Sign-in method)'],
  'auth/requires-recent-login': ['REAUTH_REQUIRED', 'Vui lòng đăng nhập lại rồi thử lại'],
  'auth/network-request-failed': NET(), unavailable: NET(),
  'permission-denied': ['FORBIDDEN', 'Bạn không có quyền thực hiện thao tác này'],
  'storage/unauthorized': ['FORBIDDEN', 'Bạn không có quyền thực hiện thao tác này'],
  'resource-exhausted': ['QUOTA_EXCEEDED', 'Đã vượt hạn mức sử dụng Firebase, vui lòng thử lại sau'],
  unauthenticated: ['UNAUTHENTICATED', 'Vui lòng đăng nhập'],
};
const fail = (e) => {
  if (e && e.isApp) return e;
  const m = MAP[e && e.code];
  return m ? err(m[0], m[1]) : err((e && e.code) || 'UNKNOWN', (e && e.message) || 'Đã có lỗi xảy ra');
};
const run = async (fn) => { try { return await fn(); } catch (e) { throw fail(e); } };

/* ========== Tiện ích ========== */
const DAY = 864e5, INTERNAL = '@hs.thuvien.vn'; // mã học sinh / SĐT -> email nội bộ <mã>@hs.thuvien.vn
const norm = normalize;
const slug = (s) => norm(s).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const strip = (v) => String(v ?? '').replace(/<[^>]*>/g, '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/, PHONE_RE = /^(0|\+?84)(3|5|7|8|9)\d{8}$/;
const normPhone = (v) => { const d = String(v).replace(/[\s.-]/g, ''); return PHONE_RE.test(d) ? '0' + d.replace(/^(0|\+?84)/, '') : null; };
const authEmail = (identifier) => { const t = String(identifier || '').trim(); return t.includes('@') ? t.toLowerCase() : (normPhone(t) || t.toLowerCase()) + INTERNAL; };
const plain = (v) => { // Timestamp -> ISO (đệ quy)
  if (v === null || v === undefined) return v;
  if (typeof v.toDate === 'function') return v.toDate().toISOString();
  if (Array.isArray(v)) return v.map(plain);
  if (typeof v === 'object' && v.constructor === Object) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
};
const page = (list, { page: p = 1, limit: l = 20 } = {}) => {
  p = Math.max(1, +p || 1); l = Math.min(100, Math.max(1, +l || 20));
  return { items: list.slice((p - 1) * l, p * l), pagination: { page: p, limit: l, total: list.length, totalPages: Math.max(1, Math.ceil(list.length / l)) } };
};
const count = async (q) => (await getCountFromServer(q)).data().count;
const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(16); };
const fbStatus = (s) => (s === 'PENDING_REVIEW' || s === 'APPROVED' ? 'PENDING' : s); // giao diện chỉ có 1 trạng thái "Chờ duyệt"
const YT_RE = /^(www\.|m\.|music\.)?(youtube\.com|youtube-nocookie\.com|youtu\.be)$/i;
const FIELD = (v, name, max, required) => {
  if (v !== undefined && v !== null && typeof v !== 'string') throw err('VALIDATION_ERROR', `${name} phải là chuỗi`);
  const c = strip(v);
  if (required && !c) throw err('VALIDATION_ERROR', `${name} là bắt buộc`);
  if (c.length > max) throw err('VALIDATION_ERROR', `${name} tối đa ${max} ký tự`);
  return c;
};
const LINK = (x, name, yt) => {
  const c = FIELD(x, name, 1000); if (!c) return '';
  let u; try { u = new URL(c); } catch { u = null; }
  if (!u || !/^https?:$/.test(u.protocol)) throw err('VALIDATION_ERROR', `${name} phải là đường dẫn http/https hợp lệ`);
  if (yt && !YT_RE.test(u.hostname)) throw err('VALIDATION_ERROR', 'Link video phải là đường dẫn YouTube hợp lệ');
  return c;
};

/* ========== Phiên đăng nhập + bộ nhớ đệm ========== */
let session = null; // hồ sơ người dùng hiện tại
const caches = { published: { at: 0, items: null }, favs: null, catalogs: {}, books: { at: 0, items: null } };
const resetCaches = () => { caches.published = { at: 0, items: null }; caches.favs = null; caches.catalogs = {}; caches.books = { at: 0, items: null }; };
const need = () => { if (!auth.currentUser || !session) throw err('UNAUTHENTICATED', 'Vui lòng đăng nhập'); return session; };
const needRole = (role, msg) => { const u = need(); if (u.role !== role) throw err('FORBIDDEN', msg); return u; };
const adm = () => needRole('ADMIN', 'Chỉ quản trị viên được dùng chức năng này');
const tch = () => needRole('TEACHER', 'Chỉ giáo viên được dùng chức năng này');

function shapeUser(uid, d, lastLoginPrev) {
  const p = plain(d), real = p.contactEmail || (p.email && !p.email.endsWith(INTERNAL) ? p.email : null);
  return { ...p, id: uid, uid, email: real, authEmail: p.email, phone: p.phone || null, lastLoginPrev: lastLoginPrev || null };
}
/** Nạp hồ sơ từ users/{uid}; khóa/chưa cấp quyền thì đăng xuất ngay. */
async function loadMe(touch = true) {
  const u = auth.currentUser; if (!u) throw err('UNAUTHENTICATED', 'Vui lòng đăng nhập');
  const r = doc(db, 'users', u.uid), s = await getDoc(r);
  if (!s.exists()) { await signOut(auth); throw err('ACCOUNT_NOT_FOUND', 'Tài khoản chưa được cấp quyền sử dụng hệ thống'); }
  const d = s.data();
  if (d.status !== 'ACTIVE') { await signOut(auth); throw err('LOCKED', 'Tài khoản đã bị khóa, vui lòng liên hệ quản trị viên'); }
  let prev = d.prevLoginAt ? plain(d.prevLoginAt) : null;
  const last = d.lastLoginAt && d.lastLoginAt.toMillis ? d.lastLoginAt.toMillis() : 0;
  if (touch && Date.now() - last > 5 * 60_000) { // tối đa 1 lần/5 phút
    prev = d.lastLoginAt ? plain(d.lastLoginAt) : null;
    updateDoc(r, { prevLoginAt: d.lastLoginAt || null, lastLoginAt: serverTimestamp() }).catch(() => {});
  }
  session = shapeUser(u.uid, d, prev);
  return { ...session };
}

/* ---------- Nhật ký + thông báo (chỉ admin ghi được; xem firestore.rules) ---------- */
const audit = (action) => {
  const u = session; if (!u || u.role !== 'ADMIN') return;
  addDoc(collection(db, 'audit_logs'), { actorId: u.id, actor: u.fullName || u.email || u.id, action, createdAt: serverTimestamp() }).catch(() => {});
};
const notifyUser = (uid, title, message, type = 'SYSTEM') =>
  addDoc(collection(db, `users/${uid}/notifications`), { title, message, type, isRead: false, createdAt: serverTimestamp() }).catch(() => {});

/* ========== Danh mục, học liệu, yêu thích ========== */
async function catalogOf(name) {
  const c = caches.catalogs[name]; if (c && Date.now() - c.at < 5 * 60_000) return c.items;
  const s = await getDocs(query(collection(db, name), where('status', '==', 'ACTIVE')));
  const items = s.docs.map((d) => ({ id: d.id, ...d.data() })); caches.catalogs[name] = { at: Date.now(), items }; return items;
}
async function loadPublished(force) {
  const c = caches.published; if (!force && c.items && Date.now() - c.at < 60_000) return c.items;
  const s = await getDocs(query(collection(db, 'resources'), where('status', '==', 'PUBLISHED'), where('deleted', '==', false), qLimit(1000)));
  c.items = s.docs.map((d) => { const r = plain({ id: d.id, ...d.data() }); return { ...r, ...derive(r) }; }); c.at = Date.now(); return c.items;
}
const invalidate = () => { caches.published.at = 0; };
async function favSet(force) {
  if (!force && caches.favs) return caches.favs;
  const s = await getDocs(collection(db, `users/${need().id}/bookmarks`)); return (caches.favs = new Set(s.docs.map((d) => d.id)));
}
const toItem = (r, fav = false) => ({
  id: r.id, title: r.title, slug: r.slug || null, thumbnailUrl: r.thumbnailUrl ?? null,
  summary: r.description ? String(r.description).slice(0, 160) : null, author: r.authorName,
  subject: { id: r.subjectId, name: r.subjectName }, grade: { id: r.gradeId, name: r.gradeName },
  topic: r.topicId ? { id: r.topicId, name: r.topicName } : null,
  resourceType: { id: r.resourceTypeId, name: r.resourceTypeName, code: r.resourceTypeCode },
  fileFormat: (r.fileSummaries && r.fileSummaries[0] && r.fileSummaries[0].format) || (r.onlineUrl || r.videoUrl ? 'LINK' : null),
  durationSeconds: r.durationSeconds ?? null, viewCount: r.viewCount || 0, downloadCount: r.downloadCount || 0, favoriteCount: r.favoriteCount || 0,
  isFavorite: fav, publishedAt: r.publishedAt ?? null,
});
const getPublic = async (id) => { // học sinh chỉ thấy học liệu đã đăng; rules cũng chặn đọc bản nháp
  let s; try { s = await getDoc(doc(db, 'resources', String(id))); } catch (e) { if (e.code === 'permission-denied') throw err('RESOURCE_NOT_FOUND', 'Không tìm thấy học liệu'); throw e; }
  if (!s.exists() || s.data().deleted) throw err('RESOURCE_NOT_FOUND', 'Không tìm thấy học liệu');
  return { id: s.id, ...plain(s.data()) };
};
/** Gợi ý theo hành vi: .25 khối + .22 môn hay xem + .18 chủ đề hay xem + .10 liên quan yêu thích + .15 phổ biến + .10 mới. */
function recommend(items, { gradeId, views = [], bookmarks = [], seen = new Set() }) {
  const cnt = (arr, k) => arr.reduce((m, x) => (x[k] ? m.set(x[k], (m.get(x[k]) || 0) + 1) : m), new Map());
  const subj = cnt(views, 'subjectId'), top = cnt(views, 'topicId');
  const aff = (m, id) => (id && m.size ? (m.get(id) || 0) / Math.max(...m.values()) : 0);
  const bmSub = new Set(bookmarks.map((b) => b.subjectId)), bmTop = new Set(bookmarks.map((b) => b.topicId).filter(Boolean));
  return items.map((r) => {
    const grade = gradeId && r.gradeId === gradeId ? 1 : 0, sA = aff(subj, r.subjectId), tA = aff(top, r.topicId);
    const bA = (bmSub.has(r.subjectId) ? 0.5 : 0) + (r.topicId && bmTop.has(r.topicId) ? 0.5 : 0);
    let score = 0.25 * grade + 0.22 * sA + 0.18 * tA + 0.1 * bA + 0.15 * popularity(r) + 0.1 * freshness(r);
    if (seen.has(r.id)) score *= 0.6;
    const reason = tA > 0 ? 'Cùng chủ đề bạn quan tâm' : sA > 0 ? `Bạn thường xem môn ${r.subjectName}` : bA > 0 ? 'Giống học liệu bạn đã lưu'
      : grade ? `Phù hợp với khối ${r.gradeName}` : popularity(r) > freshness(r) ? 'Được nhiều bạn xem' : 'Mới cập nhật';
    return { ...r, _score: score, _reason: reason };
  }).sort((a, b) => b._score - a._score);
}

/* ========== Nội dung trang chủ (admin) ========== */
const GUIDE_TARGETS = ['home', 'search', 'library', 'loans', 'account'];
const DEFAULT_INTRO = { school: 'Thư viện số THPT', tagline: '', about: '', hours: [], address: '', phone: '', email: '', rules: [] };
function normalizeHomeContent(input) {
  const lines = (v, name, maxItems, maxLen) => { const a = (Array.isArray(v) ? v : []).map((x) => FIELD(x, name, maxLen)).filter(Boolean); if (a.length > maxItems) throw err('VALIDATION_ERROR', `${name} tối đa ${maxItems} dòng`); return a; };
  const i = (input && input.introduction) || {}, g = input && input.guide;
  if (typeof i !== 'object' || Array.isArray(i)) throw err('VALIDATION_ERROR', 'Phần giới thiệu không hợp lệ');
  const email = FIELD(i.email, 'Email', 120), phone = FIELD(i.phone, 'Số điện thoại', 30);
  if (email && !EMAIL_RE.test(email)) throw err('VALIDATION_ERROR', 'Email liên hệ không hợp lệ');
  if (phone && !/^[0-9+().\-\s]{6,30}$/.test(phone)) throw err('VALIDATION_ERROR', 'Số điện thoại liên hệ không hợp lệ');
  const introduction = { school: FIELD(i.school, 'Tên trường / thư viện', 120, true), tagline: FIELD(i.tagline, 'Khẩu hiệu', 160), about: FIELD(i.about, 'Giới thiệu chung', 2000),
    hours: lines(i.hours, 'Giờ mở cửa', 10, 120), address: FIELD(i.address, 'Địa chỉ', 250), phone, email, rules: lines(i.rules, 'Nội quy', 20, 300) };
  if (!Array.isArray(g)) throw err('VALIDATION_ERROR', 'Phần hướng dẫn phải là danh sách mục');
  if (g.length > 20) throw err('VALIDATION_ERROR', 'Tối đa 20 mục hướng dẫn');
  const guide = g.map((x, k) => {
    if (!x || typeof x !== 'object') throw err('VALIDATION_ERROR', `Mục hướng dẫn #${k + 1} không hợp lệ`);
    if (x.go && !GUIDE_TARGETS.includes(x.go)) throw err('VALIDATION_ERROR', `Mục hướng dẫn #${k + 1}: màn hình đích không hợp lệ`);
    const it = { title: FIELD(x.title, `Tiêu đề mục #${k + 1}`, 120, true), body: FIELD(x.body, `Nội dung mục #${k + 1}`, 1500, true) };
    if (x.go) { it.go = x.go; it.cta = FIELD(x.cta, `Nhãn nút mục #${k + 1}`, 40) || 'Mở'; }
    return it;
  });
  return { introduction, guide };
}

/* ========== Tài liệu: dựng/kiểm tra dữ liệu dùng chung cho admin và giáo viên ========== */
async function topicIdFor(subjectId, name) { // chủ đề nhập tay -> id trong danh mục (không có thì để trống)
  const t = norm(name); if (!t || !subjectId) return null;
  try { const m = (await catalogOf('topics')).find((x) => x.subjectId === subjectId && norm(x.name) === t); return m ? m.id : null; } catch { return null; }
}
/** v: dữ liệu đã kiểm tra. extra: trường riêng của từng luồng (status, createdBy...). */
function resFields(v, extra = {}) {
  const f = { title: v.title, slug: slug(v.title), authorName: v.author, description: v.description || null, subjectId: v.subjectId || null, subjectName: v.subjectName || '',
    gradeId: v.gradeId || null, gradeName: v.gradeName || '', topicId: v.topicId || null, topicName: v.topic || null, resourceTypeId: v.resourceTypeId || null,
    resourceTypeName: v.resourceTypeName || '', resourceTypeCode: v.typeCode || null, onlineUrl: v.url || null, videoUrl: v.videoUrl || null, updatedAt: serverTimestamp() };
  return { ...f, ...derive(f), ...extra };
}
const newRes = (extra) => ({ thumbnailUrl: null, durationSeconds: null, viewCount: 0, downloadCount: 0, favoriteCount: 0, fileSummaries: [], deleted: false, deletedAt: null, publishedAt: null, createdAt: serverTimestamp(), ...extra });
async function adminCatalogs() {
  const [s, g, t] = await Promise.all(['subjects', 'grades', 'resourceTypes'].map((n) => getDocs(collection(db, n))));
  const m = (x) => x.docs.map((d) => ({ id: d.id, ...d.data() }));
  return { subjects: m(s), grades: m(g), types: m(t) };
}
/** Form admin: cùng quy tắc với bản demo. draft = true thì cho phép thiếu thông tin. */
async function readAdminDoc(d, draft, hasFiles = false) {
  const o = { title: FIELD(d.title, 'Tên tài liệu', 200, true), author: FIELD(d.author, 'Tác giả', 120, !draft), topic: FIELD(d.topic, 'Chủ đề', 100),
    description: FIELD(d.description, 'Mô tả', 5000), url: LINK(d.url, 'Link tài liệu'), videoUrl: LINK(d.videoUrl, 'Link video', true) };
  if (o.title.length < 3) throw err('VALIDATION_ERROR', 'Tên tài liệu phải có ít nhất 3 ký tự');
  const c = await adminCatalogs(), s = c.subjects.find((x) => x.id === d.subjectId), g = c.grades.find((x) => x.id === d.gradeId), ty = c.types.find((x) => x.id === d.resourceTypeId);
  if (!draft || d.subjectId) if (!s) throw err('INVALID_SUBJECT', 'Môn học không hợp lệ');
  if (!draft || d.gradeId) if (!g) throw err('INVALID_GRADE', 'Khối lớp không hợp lệ');
  if (!draft || d.resourceTypeId) if (!ty) throw err('INVALID_RESOURCE_TYPE', 'Loại tài liệu không hợp lệ');
  if (!draft && !o.url && !o.videoUrl && !hasFiles) throw err('VALIDATION_ERROR', 'Vui lòng nhập link tài liệu');
  return { ...o, author: o.author || 'Quản trị viên', subjectId: s && s.id, subjectName: s ? s.name : '', gradeId: g && g.id, gradeName: g ? g.name : '',
    resourceTypeId: ty && ty.id, resourceTypeName: ty ? ty.name : '', typeCode: ty ? ty.code : null, topicId: await topicIdFor(s && s.id, o.topic) };
}
const adminDetail = async (r, ownerName) => ({
  id: r.id, title: r.title, author: r.authorName, subjectId: r.subjectId, subject: r.subjectName, gradeId: r.gradeId, grade: r.gradeName, topic: r.topicName || '',
  resourceTypeId: r.resourceTypeId, type: r.resourceTypeName, description: r.description || '', url: r.onlineUrl || '', videoUrl: r.videoUrl || '', status: fbStatus(r.status),
  rejectReason: r.rejectReason || null, views: r.viewCount || 0, createdAt: r.publishedAt || r.createdAt, updatedAt: r.updatedAt, ownerName: ownerName || r.authorName,
  files: (r.fileSummaries || []).map(({ name, format, size }) => ({ name, format, size })),
});
const getRes = async (id) => {
  const s = await getDoc(doc(db, 'resources', String(id)));
  if (!s.exists() || s.data().deleted) throw err('NOT_FOUND', 'Không tìm thấy tài liệu hoặc đã bị xóa trước đó');
  return { id: s.id, ...s.data() };
};

/* ========== Tải tệp lên (admin): kiểm tra đuôi, MIME, dung lượng, magic bytes ngay trên trình duyệt ========== */
const OOXML = 'application/vnd.openxmlformats-officedocument';
const ole = (b) => b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0, zip = (b) => b[0] === 0x50 && b[1] === 0x4b;
const asc = (b, a, z) => String.fromCharCode(...b.slice(a, z));
const FILE_RULES = {
  pdf: { mimes: ['application/pdf'], maxMb: 50, magic: (b) => asc(b, 0, 4) === '%PDF' }, doc: { mimes: ['application/msword'], maxMb: 50, magic: ole },
  docx: { mimes: [`${OOXML}.wordprocessingml.document`], maxMb: 50, magic: zip }, ppt: { mimes: ['application/vnd.ms-powerpoint'], maxMb: 50, magic: ole },
  pptx: { mimes: [`${OOXML}.presentationml.presentation`], maxMb: 50, magic: zip }, mp4: { mimes: ['video/mp4'], maxMb: 100, magic: (b) => asc(b, 4, 8) === 'ftyp' },
  mp3: { mimes: ['audio/mpeg'], maxMb: 30, magic: (b) => asc(b, 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) },
  jpg: { mimes: ['image/jpeg'], maxMb: 10, magic: (b) => b[0] === 0xff && b[1] === 0xd8 }, jpeg: { mimes: ['image/jpeg'], maxMb: 10, magic: (b) => b[0] === 0xff && b[1] === 0xd8 },
  png: { mimes: ['image/png'], maxMb: 10, magic: (b) => asc(b, 1, 4) === 'PNG' },
};
async function validateFile(file) {
  const ext = String(file.name).split('.').pop().toLowerCase(), rule = FILE_RULES[ext];
  if (!rule || !String(file.name).includes('.')) throw err('FILE_TYPE_NOT_ALLOWED', `Không hỗ trợ định dạng .${ext}`);
  if (!rule.mimes.includes(file.type)) throw err('FILE_MIME_MISMATCH', 'MIME type không khớp với đuôi file');
  if (!(file.size > 0) || file.size > rule.maxMb * 1048576) throw err('FILE_TOO_LARGE', `File .${ext} tối đa ${rule.maxMb}MB`);
  if (!rule.magic(new Uint8Array(await file.slice(0, 16).arrayBuffer()))) throw err('FILE_CONTENT_INVALID', 'Nội dung file không đúng định dạng khai báo');
  return ext;
}

/* ========== Api ========== */
const SETTING_KEYS = ['remind', 'notify', 'notifyPending', 'autoQueue'];
let secAuth = null; // Auth riêng để admin tạo tài khoản mà không bị đăng xuất khỏi phiên của mình
const secondaryAuth = () => {
  if (secAuth) return secAuth;
  const sec = getApps().find((a) => a.name === 'secondary') || initializeApp(firebaseConfig, 'secondary');
  secAuth = getAuth(sec); if (USE_EMULATOR) connectAuthEmulator(secAuth, 'http://127.0.0.1:9099', { disableWarnings: true });
  return secAuth;
};
const BORROWING = (l) => l.status === 'BORROWING';
const isOver = (l) => new Date(l.dueDate) < Date.now();

export const Api = {
  isDemo: false,

  /* ---------- Tài khoản ---------- */
  /** identifier: email, số điện thoại hoặc mã học sinh (vd HS0001) */
  async login(identifier, password) {
    try { await signInWithEmailAndPassword(auth, authEmail(identifier), password); } catch (e) { throw fail(e); }
    return run(() => loadMe());
  },
  /** Đăng ký học sinh: Email hoặc SĐT + mật khẩu, không OTP, không cần duyệt, đăng nhập luôn. */
  async register({ identifier, password } = {}) {
    const raw = String(identifier || '').trim(), phone = normPhone(raw), email = EMAIL_RE.test(raw) ? raw.toLowerCase() : null;
    if (!phone && !email) throw err('VALIDATION_ERROR', 'Email hoặc số điện thoại không hợp lệ');
    if (String(password || '').length < 6) throw err('VALIDATION_ERROR', 'Mật khẩu phải có ít nhất 6 ký tự');
    const aEmail = email || phone + INTERNAL; let cred;
    try { cred = await createUserWithEmailAndPassword(auth, aEmail, password); }
    catch (e) { throw e.code === 'auth/email-already-in-use' ? err('ALREADY_EXISTS', phone ? 'Số điện thoại này đã được đăng ký' : 'Email này đã được đăng ký') : fail(e); }
    try {
      await setDoc(doc(db, 'users', cred.user.uid), { email: aEmail, contactEmail: email, phone: phone || null, studentCode: null, fullName: email ? email.split('@')[0] : phone,
        role: 'STUDENT', status: 'ACTIVE', avatarUrl: null, createdAt: serverTimestamp(), updatedAt: serverTimestamp(), lastLoginAt: serverTimestamp() });
    } catch (e) { await deleteUser(cred.user).catch(() => {}); await signOut(auth).catch(() => {}); throw fail(e); }
    return run(() => loadMe(false));
  },
  async logout() { session = null; resetCaches(); await signOut(auth); },
  onAuth: (cb) => onAuthStateChanged(auth, (u) => cb(u ? { uid: u.uid } : null)),
  me: () => run(() => loadMe()),
  async updateProfile(data = {}) {
    return run(async () => {
      const cur = need(), p = {};
      for (const k of ['fullName', 'phone', 'email', 'className', 'school']) if (data[k] !== undefined) p[k] = strip(data[k]);
      if (p.fullName !== undefined && p.fullName.length < 2) throw err('VALIDATION_ERROR', 'Họ tên phải có ít nhất 2 ký tự');
      if (p.phone && !normPhone(p.phone)) throw err('VALIDATION_ERROR', 'Số điện thoại không hợp lệ');
      if (p.email && !EMAIL_RE.test(p.email)) throw err('VALIDATION_ERROR', 'Email không hợp lệ');
      const upd = { updatedAt: serverTimestamp() };
      if (p.fullName !== undefined) upd.fullName = p.fullName;
      if (p.phone !== undefined) upd.phone = p.phone ? normPhone(p.phone) : null;
      if (p.email !== undefined) upd.contactEmail = p.email ? p.email.toLowerCase() : null;
      if (p.className !== undefined) upd.className = p.className || null;
      if (p.school !== undefined) upd.school = p.school || null;
      if (data.gender !== undefined) { if (!['MALE', 'FEMALE', 'OTHER'].includes(data.gender)) throw err('VALIDATION_ERROR', 'Giới tính không hợp lệ'); upd.gender = data.gender; }
      if (data.gradeId) { const g = await getDoc(doc(db, 'grades', String(data.gradeId))); if (!g.exists() || g.data().status !== 'ACTIVE') throw err('INVALID_GRADE', 'Khối lớp không hợp lệ'); upd.gradeId = g.id; upd.gradeName = g.data().name; }
      await updateDoc(doc(db, 'users', cur.id), upd);
      return loadMe(false);
    });
  },
  /** Đổi mật khẩu: xác thực lại bằng mật khẩu cũ rồi cập nhật (hoàn toàn phía client, Firebase Auth kiểm tra). */
  async changePassword(oldPw, newPw) {
    return run(async () => {
      need(); const u = auth.currentUser;
      if (String(newPw || '').length < 6) throw err('VALIDATION_ERROR', 'Mật khẩu mới phải có ít nhất 6 ký tự');
      if (newPw === oldPw) throw err('VALIDATION_ERROR', 'Mật khẩu mới phải khác mật khẩu cũ');
      try { await reauthenticateWithCredential(u, EmailAuthProvider.credential(u.email, oldPw)); }
      catch (e) { if (e.code === 'auth/wrong-password' || e.code === 'auth/invalid-credential') throw err('INVALID_CREDENTIALS', 'Mật khẩu hiện tại không đúng'); throw e; }
      await updatePassword(u, newPw);
      return { message: 'Đã đổi mật khẩu' };
    });
  },
  async getSettings() {
    return run(async () => {
      const u = need(), s = await getDoc(doc(db, `users/${u.id}/settings/prefs`));
      return { remind: true, notify: true, notifyPending: true, autoQueue: false, ...(s.exists() ? s.data() : {}), lastLogin: u.lastLoginPrev || null };
    });
  },
  async saveSettings(v = {}) {
    return run(async () => {
      const u = need(), clean = {};
      for (const k of SETTING_KEYS) if (typeof v[k] === 'boolean') clean[k] = v[k];
      await setDoc(doc(db, `users/${u.id}/settings/prefs`), clean, { merge: true });
      return Api.getSettings();
    });
  },
  async accountStats() {
    return run(async () => {
      const u = need(), ls = await Api.loans(), cur = ls.filter(BORROWING);
      const [saved, viewed] = await Promise.all([count(collection(db, `users/${u.id}/bookmarks`)), count(collection(db, `users/${u.id}/viewHistory`))]);
      return { borrowing: cur.length, overdue: cur.filter(isOver).length, totalBorrowed: ls.length, saved, viewed };
    });
  },

  /* ---------- Học sinh: trang chủ, tìm kiếm, học liệu ---------- */
  async home() {
    return run(async () => {
      const u = need(), uid = u.id;
      const [all, favs, hist, bms, unread, subjects, grades, hs, books] = await Promise.all([
        loadPublished(), favSet(), getDocs(query(collection(db, `users/${uid}/viewHistory`), orderBy('viewedAt', 'desc'), qLimit(100))),
        getDocs(query(collection(db, `users/${uid}/bookmarks`), qLimit(200))), count(query(collection(db, `users/${uid}/notifications`), where('isRead', '==', false))),
        catalogOf('subjects'), catalogOf('grades'), getDoc(doc(db, 'settings/home')), Api.books().catch(() => []),
      ]);
      const views = hist.docs.map((d) => d.data());
      const rec = recommend(all, { gradeId: u.gradeId, views, bookmarks: bms.docs.map((d) => d.data()), seen: new Set(views.map((v) => v.resourceId)) }).slice(0, 6);
      const popular = [...all].sort((a, b) => (b.viewCount || 0) - (a.viewCount || 0)).slice(0, 6);
      const latest = [...all].sort((a, b) => String(b.publishedAt || '').localeCompare(String(a.publishedAt || ''))).slice(0, 6);
      const it = (r) => toItem(r, favs.has(r.id)), name = String(u.fullName || '').trim().split(/\s+/).slice(-2).join(' '), h = hs.exists() ? plain(hs.data()) : {};
      return {
        greeting: `Chào ${name} 👋`, subtitle: 'Học tốt hôm nay, vững vàng tương lai!',
        user: { id: uid, fullName: u.fullName, avatarUrl: u.avatarUrl ?? null, school: u.school ?? null, className: u.className ?? null, grade: u.gradeId ? { id: u.gradeId, name: u.gradeName } : null, unreadNotifications: unread },
        recommended: rec.map((r) => ({ ...it(r), reason: r._reason })), popular: popular.map(it), latest: latest.map(it),
        subjects: subjects.map(({ id, name }) => ({ id, name })), grades: grades.map(({ id, name }) => ({ id, name })),
        introduction: { ...DEFAULT_INTRO, ...(h.introduction || {}), stats: [{ n: books.length, l: 'Đầu sách' }, { n: all.length, l: 'Học liệu số' }, { n: subjects.length, l: 'Môn học' }] },
        guide: Array.isArray(h.guide) ? h.guide : [],
      };
    });
  },
  async recommendations() { return (await Api.home()).recommended; },
  /** Tìm kiếm trên danh sách học liệu đã đăng (nạp 1 lần, đệm 60s) bằng đúng thuật toán search-core.js. */
  async search({ q = '', subjectId, gradeId, topicId, resourceTypeId, author, sort, page: p = 1, limit: l = 20 } = {}) {
    return run(async () => {
      need(); q = String(q || '').slice(0, 200);
      const [all, favs] = await Promise.all([loadPublished(), favSet()]);
      const rows = rankSearch(all, { q, filters: { subjectId, gradeId, topicId, resourceTypeId, author }, sort });
      const out = page(rows.map((r) => ({ ...toItem(r, favs.has(r.id)), ...(q ? { score: r._score } : {}) })), { page: p, limit: l });
      const qn = norm(q);
      if (qn && p === 1) setDoc(doc(db, `users/${session.id}/searchHistory/${hash(qn)}`), { query: q.trim(), createdAt: serverTimestamp() }).catch(() => {});
      return out;
    });
  },
  async resource(id) {
    return run(async () => {
      need(); const r = await getPublic(id), fav = (await favSet()).has(r.id);
      return { ...toItem(r, fav), description: r.description ?? null, onlineUrl: r.onlineUrl ?? null, videoUrl: r.videoUrl ?? null, createdAt: r.createdAt, updatedAt: r.updatedAt,
        files: (r.fileSummaries || []).map(({ id: fid, name, format, size }) => ({ id: fid, name, format, size })) };
    });
  },
  /** Ghi lượt xem: cùng người + học liệu trong 30 phút chỉ tính 1 lượt. Bộ đếm là thống kê "mềm", lỗi không làm hỏng việc xem. */
  async view(id) {
    return run(async () => {
      const u = need(), r = await getPublic(id), stRef = doc(db, `users/${u.id}/viewState/${r.id}`), st = await getDoc(stRef);
      if (st.exists() && st.data().lastAt && Date.now() - st.data().lastAt.toMillis() < 30 * 60_000) return { ok: true, counted: false, title: r.title };
      const h = doc(collection(db, `users/${u.id}/viewHistory`)), b = writeBatch(db);
      b.set(h, { resourceId: r.id, viewedAt: serverTimestamp(), durationSeconds: null, subjectId: r.subjectId ?? null, topicId: r.topicId ?? null });
      b.set(stRef, { lastAt: serverTimestamp(), historyId: h.id });
      await b.commit();
      updateDoc(doc(db, 'resources', r.id), { viewCount: increment(1) }).catch(() => {});
      return { ok: true, counted: true, title: r.title };
    });
  },
  /** Tải tệp: lấy đường dẫn trong Storage rồi xin URL tải (Storage Rules chỉ cho đọc khi học liệu đã đăng). */
  async download(id, fileId) {
    return run(async () => {
      need(); const r = await getPublic(id), fs = await getDocs(collection(db, `resources/${r.id}/files`));
      const f = fs.docs.find((d) => d.id === fileId) || fs.docs[0];
      if (!f) throw err('FILE_NOT_FOUND', 'Học liệu này không có file để tải xuống');
      const d = f.data(), url = await getDownloadURL(ref(storage, d.storagePath));
      updateDoc(doc(db, 'resources', r.id), { downloadCount: increment(1) }).catch(() => {});
      return { url, expiresIn: null, fileName: d.originalName, fileFormat: d.fileFormat, fileSize: d.fileSize };
    });
  },
  async addBookmark(id) {
    return run(async () => {
      const u = need(), r = await getPublic(id), b = doc(db, `users/${u.id}/bookmarks/${r.id}`), had = (await getDoc(b)).exists();
      if (!had) {
        await setDoc(b, { createdAt: serverTimestamp(), subjectId: r.subjectId ?? null, topicId: r.topicId ?? null });
        updateDoc(doc(db, 'resources', r.id), { favoriteCount: increment(1) }).catch(() => {});
      }
      (await favSet()).add(r.id); return { ok: true, isFavorite: true };
    });
  },
  async removeBookmark(id) {
    return run(async () => {
      const u = need(), b = doc(db, `users/${u.id}/bookmarks/${id}`), had = (await getDoc(b)).exists();
      if (had) { await deleteDoc(b); updateDoc(doc(db, 'resources', String(id)), { favoriteCount: increment(-1) }).catch(() => {}); }
      (await favSet()).delete(String(id)); return { ok: true, isFavorite: false };
    });
  },
  async bookmarks({ page: p = 1, limit: l = 20 } = {}) {
    return run(async () => {
      const u = need(), [s, all] = await Promise.all([getDocs(query(collection(db, `users/${u.id}/bookmarks`), orderBy('createdAt', 'desc'), qLimit(500))), loadPublished()]);
      const map = new Map(all.map((r) => [r.id, r]));
      return page(s.docs.map((d) => map.get(d.id)).filter(Boolean).map((r) => toItem(r, true)), { page: p, limit: l });
    });
  },
  async viewHistory({ page: p = 1, limit: l = 20 } = {}) {
    return run(async () => {
      const u = need(), [s, all, favs] = await Promise.all([getDocs(query(collection(db, `users/${u.id}/viewHistory`), orderBy('viewedAt', 'desc'), qLimit(200))), loadPublished(), favSet()]);
      const map = new Map(all.map((r) => [r.id, r]));
      return page(s.docs.filter((d) => map.has(d.data().resourceId)).map((d) => ({ id: d.id, viewedAt: plain(d.data().viewedAt), resource: toItem(map.get(d.data().resourceId), favs.has(d.data().resourceId)) })), { page: p, limit: l });
    });
  },
  deleteViewHistory: (id) => run(async () => { await deleteDoc(doc(db, `users/${need().id}/viewHistory/${id}`)); }),

  /* ---------- Sách giấy: mượn / trả / gia hạn (Firestore transaction) ---------- */
  async books({ q = '' } = {}) {
    return run(async () => {
      need(); const c = caches.books;
      if (!c.items || Date.now() - c.at > 60_000) { const s = await getDocs(collection(db, 'books')); c.items = s.docs.map((d) => ({ id: d.id, ...d.data() })); c.at = Date.now(); }
      const w = norm(q).split(/\s+/).filter(Boolean);
      return c.items.filter((b) => w.every((x) => norm(`${b.title} ${b.author} ${b.category}`).includes(x)))
        .map((b) => ({ id: b.id, title: b.title, author: b.author, category: b.category, copies: b.copies, color: b.color, available: Math.max(0, (b.copies || 0) - (b.borrowedCount || 0)) }));
    });
  },
  async loans() {
    return run(async () => {
      const s = await getDocs(collection(db, `users/${need().id}/loans`));
      return s.docs.map((d) => ({ id: d.id, ...plain(d.data()) })).sort((a, b) => String(b.borrowedAt || '').localeCompare(String(a.borrowedAt || '')));
    });
  },
  async borrow(bookId) {
    return run(async () => {
      const u = need(), cur = (await Api.loans()).filter(BORROWING);
      if (cur.length >= 3) throw err('LIMIT', 'Bạn đã mượn tối đa 3 cuốn');
      if (cur.some(isOver)) throw err('OVERDUE', 'Bạn có sách quá hạn, vui lòng trả trước khi mượn thêm');
      if (cur.some((l) => l.bookId === bookId)) throw err('DUPLICATE', 'Bạn đang mượn cuốn này rồi');
      const bRef = doc(db, 'books', String(bookId)), lRef = doc(collection(db, `users/${u.id}/loans`)), dueMs = Date.now() + 14 * DAY; let title = '';
      await runTransaction(db, async (tx) => {
        const s = await tx.get(bRef); if (!s.exists()) throw err('NOT_FOUND', 'Không tìm thấy sách');
        const b = s.data(), used = b.borrowedCount || 0; title = b.title;
        if (used >= (b.copies || 0)) throw err('OUT_OF_STOCK', 'Sách đã hết, vui lòng quay lại sau');
        tx.update(bRef, { borrowedCount: used + 1 });
        tx.set(lRef, { bookId: s.id, title: b.title, author: b.author, category: b.category ?? null, color: b.color ?? null, borrowedAt: serverTimestamp(),
          dueDate: Timestamp.fromMillis(dueMs), renewCount: 0, status: 'BORROWING', returnedAt: null });
      });
      caches.books.at = 0;
      return { message: `Đã mượn "${title}". Hạn trả: ${new Date(dueMs).toLocaleDateString('vi-VN')}` };
    });
  },
  async returnBook(loanId) {
    return run(async () => {
      const u = need(), lRef = doc(db, `users/${u.id}/loans/${loanId}`); let title = '';
      await runTransaction(db, async (tx) => {
        const l = await tx.get(lRef); if (!l.exists() || l.data().status !== 'BORROWING') throw err('NOT_FOUND', 'Không tìm thấy lượt mượn');
        const bRef = doc(db, 'books', l.data().bookId), b = await tx.get(bRef); title = l.data().title;
        tx.update(lRef, { status: 'RETURNED', returnedAt: serverTimestamp() });
        if (b.exists()) tx.update(bRef, { borrowedCount: Math.max(0, (b.data().borrowedCount || 0) - 1) });
      });
      caches.books.at = 0;
      return { message: `Đã trả "${title}"` };
    });
  },
  async renew(loanId) {
    return run(async () => {
      const u = need(), lRef = doc(db, `users/${u.id}/loans/${loanId}`), s = await getDoc(lRef);
      if (!s.exists() || s.data().status !== 'BORROWING') throw err('NOT_FOUND', 'Không tìm thấy lượt mượn');
      const l = s.data();
      if ((l.renewCount || 0) >= 1) throw err('RENEW_LIMIT', 'Mỗi cuốn chỉ được gia hạn 1 lần');
      if (l.dueDate.toMillis() < Date.now()) throw err('OVERDUE', 'Sách đã quá hạn, không thể gia hạn');
      const due = l.dueDate.toMillis() + 7 * DAY;
      await updateDoc(lRef, { dueDate: Timestamp.fromMillis(due), renewCount: 1 });
      return { message: `Đã gia hạn đến ${new Date(due).toLocaleDateString('vi-VN')}` };
    });
  },

  /* ---------- Danh mục, lịch sử tìm kiếm, thông báo ---------- */
  catalog: (name) => run(async () => { need(); return catalogOf(name); }),
  searchHistory: (n = 20) => run(async () => (await getDocs(query(collection(db, `users/${need().id}/searchHistory`), orderBy('createdAt', 'desc'), qLimit(n)))).docs.map((d) => ({ id: d.id, ...plain(d.data()) }))),
  clearSearchHistory: () => run(async () => { const s = await getDocs(collection(db, `users/${need().id}/searchHistory`)), b = writeBatch(db); s.docs.forEach((d) => b.delete(d.ref)); await b.commit(); }),
  notifications: (n = 30) => run(async () => (await getDocs(query(collection(db, `users/${need().id}/notifications`), orderBy('createdAt', 'desc'), qLimit(n)))).docs.map((d) => ({ id: d.id, ...plain(d.data()) }))),
  unreadCount: () => run(() => count(query(collection(db, `users/${need().id}/notifications`), where('isRead', '==', false)))),
  markRead: (id) => run(async () => { await updateDoc(doc(db, `users/${need().id}/notifications/${id}`), { isRead: true }); }),
  markAllRead: () => run(async () => {
    const s = await getDocs(query(collection(db, `users/${need().id}/notifications`), where('isRead', '==', false))), b = writeBatch(db);
    s.docs.forEach((d) => b.update(d.ref, { isRead: true })); await b.commit();
  }),
  /** Gửi yêu cầu bổ sung học liệu khi tìm không thấy. Gửi trùng nội dung đang chờ → { duplicate: true }. */
  async createRequest(data = {}) {
    return run(async () => {
      const u = need(), text = strip(data.text);
      if (text.length < 5) throw err('VALIDATION_ERROR', 'Hãy mô tả học liệu cần tìm (tối thiểu 5 ký tự)');
      if (text.length > 300) throw err('VALIDATION_ERROR', 'Nội dung yêu cầu tối đa 300 ký tự');
      const mine = await getDocs(query(collection(db, 'resource_requests'), where('userId', '==', u.id), where('status', '==', 'NEW')));
      if (mine.docs.some((d) => norm(d.data().text) === norm(text))) return { duplicate: true };
      const r = await addDoc(collection(db, 'resource_requests'), { userId: u.id, userName: u.fullName || u.email || u.id, text, subjectId: data.subjectId || null,
        gradeId: data.gradeId || null, resourceTypeId: data.resourceTypeId || null, status: 'NEW', createdAt: serverTimestamp() });
      return { id: r.id, status: 'NEW' };
    });
  },

  /* ---------- Giáo viên: đăng học liệu bằng link, chờ admin duyệt ---------- */
  teacher: {
    async list() {
      return run(async () => {
        const u = tch(), s = await getDocs(query(collection(db, 'resources'), where('createdBy', '==', u.id), where('deleted', '==', false)));
        return s.docs.map((d) => { const r = plain({ id: d.id, ...d.data() });
          return { id: r.id, ownerId: r.createdBy, title: r.title, author: r.authorName, subject: r.subjectName, grade: r.gradeName, topic: r.topicName || '', type: r.resourceTypeCode,
            url: r.onlineUrl || '', videoUrl: r.videoUrl || '', description: r.description || '', status: fbStatus(r.status), rejectReason: r.rejectReason || null,
            publishedAt: r.publishedAt || null, updatedAt: r.updatedAt, views: r.viewCount || 0 }; })
          .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
      });
    },
    async dashboard() {
      const l = await Api.teacher.list(), n = (st) => l.filter((d) => d.status === st).length;
      return { total: l.length, pending: n('PENDING'), published: n('PUBLISHED'), draft: n('DRAFT'), rejected: n('REJECTED') };
    },
    async save(d = {}) {
      return run(async () => {
        const u = tch(), draft = !!d.draft, v = (k) => String(d[k] ?? '').trim();
        if (v('title').length < 3) throw err('VALIDATION_ERROR', 'Tên tài liệu phải có ít nhất 3 ký tự');
        const videoUrl = LINK(v('videoUrl'), 'Link video', true), url = v('url');
        if (url || !draft) { let ok = false; try { ok = /^https?:$/.test(new URL(url).protocol); } catch { ok = false; } if (!ok) throw err('VALIDATION_ERROR', 'Link không hợp lệ, cần bắt đầu bằng http:// hoặc https://'); }
        if (!draft) for (const [k, n] of [['author', 'tác giả'], ['subject', 'môn học'], ['grade', 'khối lớp'], ['topic', 'chủ đề'], ['type', 'loại tài liệu']]) if (!v(k)) throw err('VALIDATION_ERROR', 'Vui lòng nhập ' + n);
        const [subs, grs, tys] = await Promise.all([catalogOf('subjects'), catalogOf('grades'), catalogOf('resourceTypes')]);
        const s = subs.find((x) => norm(x.name) === norm(v('subject'))), g = grs.find((x) => norm(x.name) === norm(v('grade'))), ty = tys.find((x) => x.code === v('type'));
        if (!draft) { if (!s) throw err('INVALID_SUBJECT', 'Môn học không hợp lệ'); if (!g) throw err('INVALID_GRADE', 'Khối lớp không hợp lệ'); if (!ty) throw err('INVALID_RESOURCE_TYPE', 'Loại tài liệu không hợp lệ'); }
        const fields = resFields({ title: FIELD(v('title'), 'Tên tài liệu', 200, true), author: FIELD(v('author'), 'Tác giả', 120) || u.fullName, topic: FIELD(v('topic'), 'Chủ đề', 100),
          description: FIELD(v('description'), 'Mô tả', 5000), url: LINK(url, 'Link tài liệu'), videoUrl, subjectId: s && s.id, subjectName: s ? s.name : '', gradeId: g && g.id, gradeName: g ? g.name : '',
          resourceTypeId: ty && ty.id, resourceTypeName: ty ? ty.name : '', typeCode: ty ? ty.code : v('type') || null, topicId: await topicIdFor(s && s.id, v('topic')) },
          { status: draft ? 'DRAFT' : 'PENDING_REVIEW', rejectReason: null });
        if (d.id) {
          const r = doc(db, 'resources', String(d.id)), old = await getDoc(r);
          if (!old.exists() || old.data().createdBy !== u.id || old.data().deleted) throw err('NOT_FOUND', 'Không tìm thấy tài liệu');
          if (!['DRAFT', 'REJECTED'].includes(old.data().status)) throw err('LOCKED', old.data().status === 'PUBLISHED' ? 'Tài liệu đã đăng, không thể sửa' : 'Tài liệu đang chờ duyệt, không thể sửa');
          await updateDoc(r, fields); return { id: r.id, status: fbStatus(fields.status) };
        }
        const r = await addDoc(collection(db, 'resources'), { ...fields, ...newRes({ createdBy: u.id }) });
        return { id: r.id, status: fbStatus(fields.status) };
      });
    },
    async remove(id) {
      return run(async () => {
        const u = tch(), r = doc(db, 'resources', String(id)), s = await getDoc(r);
        if (!s.exists() || s.data().createdBy !== u.id || s.data().deleted) throw err('NOT_FOUND', 'Không tìm thấy tài liệu');
        if (s.data().status === 'PUBLISHED') throw err('LOCKED', 'Tài liệu đã đăng, hãy liên hệ quản trị viên để gỡ');
        await deleteDoc(r); return { ok: true };
      });
    },
    async stats() {
      const l = await Api.teacher.list(), pub = l.filter((d) => d.status === 'PUBLISHED');
      return { ...(await Api.teacher.dashboard()), views: pub.reduce((s, d) => s + d.views, 0), top: [...pub].sort((a, b) => b.views - a.views).slice(0, 5).map((d) => ({ title: d.title, views: d.views })) };
    },
  },

  /* ---------- Quản trị ---------- */
  admin: {
    async dashboard() {
      return run(async () => {
        adm(); const c = collection(db, 'resources'), u = collection(db, 'users');
        const [published, students, teachers, admins, pending, all] = await Promise.all([
          count(query(c, where('status', '==', 'PUBLISHED'), where('deleted', '==', false))), count(query(u, where('role', '==', 'STUDENT'))),
          count(query(u, where('role', '==', 'TEACHER'))), count(query(u, where('role', '==', 'ADMIN'))),
          count(query(c, where('status', '==', 'PENDING_REVIEW'), where('deleted', '==', false))), loadPublished(true)]);
        return { totalResources: published, totalStudents: students, totalTeachers: teachers, totalAdmins: admins, pendingResources: pending, totalViews: all.reduce((s, r) => s + (r.viewCount || 0), 0) };
      });
    },
    async moderationQueue() {
      return run(async () => {
        adm(); const s = await getDocs(query(collection(db, 'resources'), where('status', '==', 'PENDING_REVIEW'), where('deleted', '==', false)));
        const items = s.docs.map((d) => { const r = d.data(); return { id: d.id, title: r.title, author: r.authorName, subject: r.subjectName, grade: r.gradeName,
          fileCount: (r.fileSummaries || []).length, hasUrl: !!r.onlineUrl, hasVideo: !!r.videoUrl }; });
        return { items, pagination: { page: 1, limit: 50, total: items.length, totalPages: 1 } };
      });
    },
    async approve({ id } = {}) {
      return run(async () => {
        adm(); const r = await getRes(id);
        if (r.status !== 'PENDING_REVIEW') throw err('NOT_PENDING_REVIEW', 'Tài liệu không ở trạng thái chờ duyệt');
        if (!r.onlineUrl && !r.videoUrl && !(r.fileSummaries || []).length) throw err('RESOURCE_NO_CONTENT', 'Tài liệu cần có link tài liệu hoặc video trước khi duyệt');
        await updateDoc(doc(db, 'resources', r.id), { status: 'PUBLISHED', publishedAt: serverTimestamp(), rejectReason: null, updatedAt: serverTimestamp() });
        invalidate(); audit('Duyệt tài liệu ' + r.title);
        if (r.createdBy && r.createdBy !== session.id) notifyUser(r.createdBy, 'Tài liệu đã được duyệt', `“${r.title}” đã được đăng cho học sinh.`);
        return { ok: true, message: 'Đã duyệt tài liệu' };
      });
    },
    async reject({ id, reason } = {}) {
      return run(async () => {
        adm(); const why = strip(reason);
        if (why.length < 5) throw err('VALIDATION_ERROR', 'Lý do từ chối tối thiểu 5 ký tự');
        const r = await getRes(id);
        if (r.status !== 'PENDING_REVIEW') throw err('NOT_PENDING_REVIEW', 'Tài liệu không ở trạng thái chờ duyệt');
        await updateDoc(doc(db, 'resources', r.id), { status: 'REJECTED', rejectReason: why, updatedAt: serverTimestamp() });
        audit(`Từ chối tài liệu ${r.title}: ${why}`);
        if (r.createdBy && r.createdBy !== session.id) notifyUser(r.createdBy, 'Tài liệu bị từ chối', `“${r.title}”: ${why}`);
        return { ok: true, message: 'Đã từ chối tài liệu' };
      });
    },

    async users({ q = '', role = '' } = {}) {
      return run(async () => {
        adm(); const w = norm(q), s = await getDocs(query(collection(db, 'users'), qLimit(2000)));
        const items = s.docs.map((d) => shapeUser(d.id, d.data())).filter((u) => (!role || u.role === role) && (!w || norm([u.fullName, u.email, u.phone, u.studentCode, u.className].join(' ')).includes(w)))
          .sort((a, b) => String(a.fullName || '').localeCompare(String(b.fullName || ''), 'vi'));
        return { items };
      });
    },
    /** Tạo tài khoản bằng một Auth phụ (admin không bị đăng xuất), rồi ghi hồ sơ users/{uid}. */
    async createUser({ fullName, identifier, role, password } = {}) {
      return run(async () => {
        adm(); const raw = String(identifier || '').trim(), phone = normPhone(raw), email = EMAIL_RE.test(raw) ? raw.toLowerCase() : null;
        const code = !phone && !email && /^[A-Za-z]{1,4}\d{2,10}$/.test(raw) ? raw.toUpperCase() : null, name = strip(fullName);
        if (name.length < 2) throw err('VALIDATION_ERROR', 'Họ tên phải có ít nhất 2 ký tự');
        if (!phone && !email && !code) throw err('VALIDATION_ERROR', 'Email hoặc số điện thoại không hợp lệ');
        if (!['STUDENT', 'TEACHER', 'ADMIN'].includes(role)) throw err('VALIDATION_ERROR', 'Vai trò không hợp lệ');
        if (String(password || '').length < 6) throw err('VALIDATION_ERROR', 'Mật khẩu phải có ít nhất 6 ký tự');
        const aEmail = email || (phone || code.toLowerCase()) + INTERNAL, sAuth = secondaryAuth(); let cred;
        try { cred = await createUserWithEmailAndPassword(sAuth, aEmail, password); }
        catch (e) { throw e.code === 'auth/email-already-in-use' ? err('ALREADY_EXISTS', 'Email hoặc số điện thoại đã tồn tại') : e; }
        try {
          await setDoc(doc(db, 'users', cred.user.uid), { email: aEmail, contactEmail: email, phone: phone || null, studentCode: code, fullName: name, role, status: 'ACTIVE', avatarUrl: null,
            createdAt: serverTimestamp(), updatedAt: serverTimestamp(), lastLoginAt: null, createdBy: session.id });
        } catch (e) { await deleteUser(cred.user).catch(() => {}); throw e; } finally { await signOut(sAuth).catch(() => {}); }
        audit(`Tạo tài khoản ${name} (${role})`);
        return { message: 'Đã tạo tài khoản ' + name };
      });
    },
    async setUserStatus(id, status) {
      return run(async () => {
        const me_ = adm(); if (!['ACTIVE', 'LOCKED'].includes(status)) throw err('VALIDATION_ERROR', 'Trạng thái không hợp lệ');
        if (id === me_.id) throw err('FORBIDDEN', 'Bạn không thể khóa chính mình');
        const r = doc(db, 'users', String(id)), s = await getDoc(r); if (!s.exists()) throw err('NOT_FOUND', 'Không tìm thấy tài khoản');
        await updateDoc(r, { status, updatedAt: serverTimestamp() });
        audit(`${status === 'LOCKED' ? 'Khóa' : 'Mở khóa'} tài khoản ${s.data().fullName}`);
        return { message: status === 'LOCKED' ? 'Đã khóa tài khoản' : 'Đã mở khóa tài khoản' };
      });
    },
    async setUserRole(id, role) {
      return run(async () => {
        const me_ = adm(); if (!['STUDENT', 'TEACHER', 'ADMIN'].includes(role)) throw err('VALIDATION_ERROR', 'Vai trò không hợp lệ');
        if (id === me_.id) throw err('FORBIDDEN', 'Bạn không thể đổi vai trò của chính mình');
        const r = doc(db, 'users', String(id)), s = await getDoc(r); if (!s.exists()) throw err('NOT_FOUND', 'Không tìm thấy tài khoản');
        await updateDoc(r, { role, updatedAt: serverTimestamp() });
        audit(`Đổi vai trò ${s.data().fullName} thành ${role}`);
        return { message: 'Đã đổi vai trò' };
      });
    },
    /** Không có Cloud Functions nên admin không thể tự đặt mật khẩu của người khác: gửi email đặt lại mật khẩu của Firebase. */
    async resetPassword(id) {
      return run(async () => {
        adm(); const s = await getDoc(doc(db, 'users', String(id))); if (!s.exists()) throw err('NOT_FOUND', 'Không tìm thấy tài khoản');
        const u = shapeUser(s.id, s.data());
        if (!u.email) throw err('NO_EMAIL', 'Tài khoản này chưa có email thật nên không gửi được thư đặt lại. Hãy nhờ người dùng cập nhật email trong Thông tin cá nhân, hoặc đặt lại mật khẩu trong Firebase Console → Authentication.');
        await sendPasswordResetEmail(auth, u.email); audit('Gửi email đặt lại mật khẩu cho ' + u.fullName);
        return { message: `Đã gửi email đặt lại mật khẩu tới ${u.email}` };
      });
    },

    async resources({ q = '', status = '' } = {}) {
      return run(async () => {
        const u = adm(), w = norm(q), s = await getDocs(query(collection(db, 'resources'), where('deleted', '==', false), qLimit(2000)));
        const items = s.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => r.status !== 'DRAFT' || r.createdBy === u.id)
          .map((r) => ({ id: r.id, title: r.title, subject: r.subjectName, grade: r.gradeName, author: r.authorName, status: fbStatus(r.status), views: r.viewCount || 0 }))
          .filter((r) => (!status || r.status === status) && (!w || norm(`${r.title} ${r.author} ${r.subject}`).includes(w)));
        return { items };
      });
    },
    /** Chi tiết 1 tài liệu (mọi trạng thái). */
    async resource(id) {
      return run(async () => {
        adm(); const r = plain(await getRes(id)); let owner = '';
        if (r.createdBy) { try { const o = await getDoc(doc(db, 'users', r.createdBy)); owner = o.exists() ? o.data().fullName : ''; } catch { owner = ''; } }
        return adminDetail(r, owner);
      });
    },
    async createResource(data = {}) {
      return run(async () => {
        const u = adm(), publish = !!data.publish, v = await readAdminDoc(data, !publish);
        const r = await addDoc(collection(db, 'resources'), { ...resFields(v, { status: publish ? 'PUBLISHED' : 'DRAFT', rejectReason: null }), ...newRes({ createdBy: u.id, publishedAt: publish ? serverTimestamp() : null }) });
        invalidate(); audit((publish ? 'Đăng' : 'Lưu nháp') + ' tài liệu ' + v.title);
        return { id: r.id, message: publish ? 'Đã đăng tài liệu' : 'Đã lưu bản nháp' };
      });
    },
    async updateResource(id, data = {}) {
      return run(async () => {
        adm(); const old = await getRes(id), publish = !!data.publish && old.status !== 'PUBLISHED', willPublish = publish || old.status === 'PUBLISHED';
        const v = await readAdminDoc(data, !willPublish, (old.fileSummaries || []).length > 0);
        await updateDoc(doc(db, 'resources', old.id), resFields(v, publish ? { status: 'PUBLISHED', publishedAt: serverTimestamp(), rejectReason: null } : {}));
        invalidate(); audit('Sửa tài liệu ' + v.title);
        return { message: publish ? 'Đã lưu và đăng tài liệu' : 'Đã lưu thay đổi' };
      });
    },
    async setResourceVisible(id, visible) {
      return run(async () => {
        adm(); const r = await getRes(id);
        if (!['PUBLISHED', 'HIDDEN'].includes(r.status)) throw err('INVALID_STATE', 'Chỉ ẩn/hiện được tài liệu đã đăng');
        await updateDoc(doc(db, 'resources', r.id), { status: visible ? 'PUBLISHED' : 'HIDDEN', updatedAt: serverTimestamp() });
        invalidate(); audit((visible ? 'Hiện' : 'Ẩn') + ' tài liệu ' + r.title);
        return { message: visible ? 'Đã hiện tài liệu' : 'Đã ẩn tài liệu khỏi học sinh' };
      });
    },
    async deleteResource(id) { // xóa mềm: học sinh không còn thấy, dữ liệu vẫn nằm trong Firestore
      return run(async () => {
        adm(); const r = await getRes(id);
        await updateDoc(doc(db, 'resources', r.id), { deleted: true, deletedAt: serverTimestamp(), updatedAt: serverTimestamp() });
        invalidate(); audit('Xóa tài liệu ' + r.title);
        return { message: 'Đã xóa tài liệu' };
      });
    },
    /** Tải tệp lên Storage (đã kiểm tra đuôi/MIME/dung lượng/magic bytes) rồi ghi nhận vào resources/{id}/files. */
    async uploadFile(resourceId, file) {
      return run(async () => {
        adm(); const ext = await validateFile(file), r = await getRes(resourceId);
        const fileId = crypto.randomUUID().replace(/-/g, ''), path = `resources/${r.id}/${fileId}.${ext}`;
        await uploadBytes(ref(storage, path), file, { contentType: file.type });
        await setDoc(doc(db, `resources/${r.id}/files/${fileId}`), { originalName: file.name, storagePath: path, fileFormat: ext.toUpperCase(), mimeType: file.type, fileSize: file.size, createdAt: serverTimestamp() });
        await updateDoc(doc(db, 'resources', r.id), { fileSummaries: arrayUnion({ id: fileId, name: file.name, format: ext.toUpperCase(), size: file.size }), updatedAt: serverTimestamp() });
        invalidate(); audit(`Tải tệp ${file.name} lên ${r.title}`);
        return { id: fileId, name: file.name };
      });
    },
    async removeFile(resourceId, fileId) {
      return run(async () => {
        adm(); const r = await getRes(resourceId), fRef = doc(db, `resources/${r.id}/files/${fileId}`), f = await getDoc(fRef);
        if (!f.exists()) throw err('FILE_NOT_FOUND', 'Không tìm thấy tệp');
        await deleteObject(ref(storage, f.data().storagePath)).catch(() => {}); await deleteDoc(fRef);
        await updateDoc(doc(db, 'resources', r.id), { fileSummaries: (r.fileSummaries || []).filter((x) => x.id !== fileId), updatedAt: serverTimestamp() });
        invalidate(); return { message: 'Đã xóa tệp' };
      });
    },

    /* Danh mục: name = 'subjects' | 'grades' | 'resourceTypes' */
    async catalogList(name) {
      return run(async () => {
        adm(); if (!['subjects', 'grades', 'resourceTypes'].includes(name)) throw err('VALIDATION_ERROR', 'Danh mục không hợp lệ');
        const s = await getDocs(collection(db, name));
        return { items: s.docs.map((d) => ({ id: d.id, ...d.data(), status: d.data().status || 'ACTIVE' })).sort((a, b) => String(a.name).localeCompare(String(b.name), 'vi', { numeric: true })) };
      });
    },
    async catalogAdd(name, label) {
      return run(async () => {
        adm(); if (!['subjects', 'grades', 'resourceTypes'].includes(name)) throw err('VALIDATION_ERROR', 'Danh mục không hợp lệ');
        const t = strip(label); if (t.length < 1 || t.length > 40) throw err('VALIDATION_ERROR', 'Tên danh mục từ 1 đến 40 ký tự');
        const cur = (await getDocs(collection(db, name))).docs;
        if (cur.some((d) => norm(d.data().name) === norm(t))) throw err('ALREADY_EXISTS', 'Danh mục này đã tồn tại');
        const id = name === 'grades' ? t : slug(t); if (!id) throw err('VALIDATION_ERROR', 'Tên danh mục không hợp lệ');
        if (cur.some((d) => d.id === id)) throw err('ALREADY_EXISTS', 'Danh mục này đã tồn tại');
        const data = name === 'subjects' ? { name: t, slug: id, description: null, status: 'ACTIVE' }
          : name === 'resourceTypes' ? { code: id.toUpperCase().replace(/-/g, '_'), name: t, description: null, status: 'ACTIVE' } : { name: t, status: 'ACTIVE' };
        await setDoc(doc(db, name, id), data); caches.catalogs = {}; audit(`Thêm danh mục "${t}"`);
        return { message: 'Đã thêm "' + t + '"' };
      });
    },
    async catalogToggle(name, id) {
      return run(async () => {
        adm(); if (!['subjects', 'grades', 'resourceTypes'].includes(name)) throw err('VALIDATION_ERROR', 'Danh mục không hợp lệ');
        const r = doc(db, name, String(id)), s = await getDoc(r); if (!s.exists()) throw err('NOT_FOUND', 'Không tìm thấy mục danh mục');
        const off = (s.data().status || 'ACTIVE') !== 'INACTIVE';
        await updateDoc(r, { status: off ? 'INACTIVE' : 'ACTIVE' }); caches.catalogs = {}; audit((off ? 'Tắt' : 'Bật') + ' danh mục ' + s.data().name);
        return { message: off ? 'Đã tắt, học sinh không còn thấy mục này' : 'Đã bật lại' };
      });
    },

    async homeContent() {
      return run(async () => {
        adm(); const s = await getDoc(doc(db, 'settings/home')), h = s.exists() ? plain(s.data()) : {};
        return { introduction: { ...DEFAULT_INTRO, ...(h.introduction || {}) }, guide: Array.isArray(h.guide) ? h.guide : [], updatedAt: h.updatedAt || null };
      });
    },
    async saveHomeContent(data) {
      return run(async () => {
        const u = adm(), next = normalizeHomeContent(data);
        await setDoc(doc(db, 'settings/home'), { ...next, updatedAt: serverTimestamp(), updatedBy: u.id });
        audit('Cập nhật nội dung trang chủ (Giới thiệu & Hướng dẫn)');
        return { message: 'Đã lưu nội dung trang chủ', ...next };
      });
    },

    async statistics() {
      return run(async () => {
        adm();
        const [rs, us] = await Promise.all([getDocs(query(collection(db, 'resources'), where('deleted', '==', false), qLimit(2000))), getDocs(query(collection(db, 'users'), qLimit(5000)))]);
        const R = rs.docs.map((d) => ({ id: d.id, ...d.data() })), U = us.docs.map((d) => d.data()), pub = R.filter((r) => r.status === 'PUBLISHED');
        const by = (k) => Object.entries(pub.reduce((m, r) => { const x = (m[r[k] || '—'] ||= { count: 0, views: 0 }); x.count++; x.views += r.viewCount || 0; return m; }, {}))
          .map(([name, v]) => ({ name, ...v })).sort((a, b) => b.count - a.count || b.views - a.views);
        const n = (role) => U.filter((u) => u.role === role).length, st = (s) => R.filter((r) => r.status === s).length;
        return { users: { students: n('STUDENT'), teachers: n('TEACHER'), admins: n('ADMIN'), locked: U.filter((u) => u.status === 'LOCKED').length },
          resources: { published: pub.length, hidden: st('HIDDEN'), pending: st('PENDING_REVIEW'), rejected: st('REJECTED') }, totalViews: pub.reduce((s, r) => s + (r.viewCount || 0), 0),
          bySubject: by('subjectName'), byType: by('resourceTypeName'), top: [...pub].sort((a, b) => (b.viewCount || 0) - (a.viewCount || 0)).slice(0, 5).map((r) => ({ title: r.title, views: r.viewCount || 0 })) };
      });
    },
    async auditLogs() {
      return run(async () => {
        adm(); const s = await getDocs(query(collection(db, 'audit_logs'), orderBy('createdAt', 'desc'), qLimit(60)));
        return { items: s.docs.map((d) => { const x = plain(d.data()); return { id: d.id, at: x.createdAt, actor: x.actor || '—', action: x.action }; }) };
      });
    },

    /** Yêu cầu học liệu từ học sinh. */
    async requests({ status, page: p = 1, limit: l = 20 } = {}) {
      return run(async () => {
        adm(); const s = await getDocs(query(collection(db, 'resource_requests'), orderBy('createdAt', 'desc'), qLimit(300)));
        return page(s.docs.map((d) => ({ id: d.id, ...plain(d.data()) })).filter((x) => !status || x.status === status), { page: p, limit: l });
      });
    },
    async updateRequest({ id, status, note } = {}) {
      return run(async () => {
        const u = adm(); if (!['DONE', 'REJECTED'].includes(status)) throw err('VALIDATION_ERROR', 'status phải là DONE hoặc REJECTED');
        const r = doc(db, 'resource_requests', String(id)), s = await getDoc(r);
        if (!s.exists()) throw err('REQUEST_NOT_FOUND', 'Không tìm thấy yêu cầu');
        const q = s.data(); if (q.status !== 'NEW') throw err('REQUEST_ALREADY_HANDLED', 'Yêu cầu này đã được xử lý');
        const n = strip(note).slice(0, 300);
        await updateDoc(r, { status, note: n, handledAt: serverTimestamp(), handledBy: u.id });
        notifyUser(q.userId, status === 'DONE' ? 'Yêu cầu tài liệu đã được xử lý' : 'Yêu cầu tài liệu chưa thể đáp ứng', `“${q.text}”${n ? ' — ' + n : ''}`);
        audit((status === 'DONE' ? 'Đã xử lý' : 'Từ chối') + ' yêu cầu tài liệu của ' + q.userName);
        return { message: 'Đã cập nhật yêu cầu' };
      });
    },
    /** Gửi thông báo: userId (một người) hoặc để trống = tất cả học sinh đang hoạt động. */
    async notify({ title, message, userId } = {}) {
      return run(async () => {
        adm(); const t = FIELD(title, 'Tiêu đề', 120, true), m = FIELD(message, 'Nội dung', 1000, true);
        const ids = userId ? [String(userId)] : (await getDocs(query(collection(db, 'users'), where('role', '==', 'STUDENT'), where('status', '==', 'ACTIVE')))).docs.map((d) => d.id);
        for (let i = 0; i < ids.length; i += 400) {
          const b = writeBatch(db);
          ids.slice(i, i + 400).forEach((x) => b.set(doc(collection(db, `users/${x}/notifications`)), { title: t, message: m, type: 'ANNOUNCEMENT', isRead: false, createdAt: serverTimestamp() }));
          await b.commit();
        }
        audit(`Gửi thông báo "${t}" tới ${ids.length} người`);
        return { ok: true, sent: ids.length };
      });
    },
  },
};
