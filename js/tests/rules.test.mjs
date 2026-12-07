// Kiểm thử Firestore Security Rules (cần Firebase Emulator + Java). Chạy: npm run test:rules
import { before, after, beforeEach, describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc, collection, query, where, increment, serverTimestamp, Timestamp } from 'firebase/firestore';

let env;
const DAY = 864e5;
const profile = (role, extra = {}) => ({ email: `${role.toLowerCase()}@x.vn`, contactEmail: null, phone: null, studentCode: null, fullName: `User ${role}`, role, status: 'ACTIVE', avatarUrl: null, ...extra });
const res = (id, extra = {}) => ({ title: `Tài liệu ${id}`, authorName: 'A', status: 'PUBLISHED', deleted: false, createdBy: 'admin1', viewCount: 5, downloadCount: 0, favoriteCount: 2, publishedAt: Timestamp.now(), ...extra });

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-thpt', firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') } });
});
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (c) => {
    const d = c.firestore();
    await setDoc(doc(d, 'users/admin1'), profile('ADMIN')); await setDoc(doc(d, 'users/teacher1'), profile('TEACHER')); await setDoc(doc(d, 'users/teacher2'), profile('TEACHER'));
    await setDoc(doc(d, 'users/stu1'), profile('STUDENT')); await setDoc(doc(d, 'users/stu2'), profile('STUDENT')); await setDoc(doc(d, 'users/locked1'), profile('STUDENT', { status: 'LOCKED' }));
    await setDoc(doc(d, 'resources/pub'), res('pub')); await setDoc(doc(d, 'resources/hid'), res('hid', { status: 'HIDDEN' }));
    await setDoc(doc(d, 'resources/tdraft'), res('tdraft', { status: 'DRAFT', createdBy: 'teacher1', viewCount: 0, favoriteCount: 0, publishedAt: null }));
    await setDoc(doc(d, 'resources/tpend'), res('tpend', { status: 'PENDING_REVIEW', createdBy: 'teacher1', viewCount: 0, favoriteCount: 0, publishedAt: null }));
    await setDoc(doc(d, 'resources/trej'), res('trej', { status: 'REJECTED', createdBy: 'teacher1', viewCount: 0, favoriteCount: 0, publishedAt: null }));
    await setDoc(doc(d, 'subjects/toan'), { name: 'Toán', status: 'ACTIVE' }); await setDoc(doc(d, 'subjects/cu'), { name: 'Cũ', status: 'INACTIVE' });
    await setDoc(doc(d, 'books/b1'), { title: 'Sách 1', copies: 2, borrowedCount: 1 });
    await setDoc(doc(d, 'users/stu1/loans/l1'), { bookId: 'b1', status: 'BORROWING', renewCount: 0, borrowedAt: Timestamp.now(), dueDate: Timestamp.fromMillis(Date.now() + 5 * DAY), returnedAt: null });
    await setDoc(doc(d, 'settings/home'), { introduction: { school: 'X' }, guide: [] });
    await setDoc(doc(d, 'resource_requests/r1'), { userId: 'stu1', userName: 'S', text: 'Cần tài liệu', status: 'NEW' });
  });
});
const as = (uid, claims) => env.authenticatedContext(uid, claims).firestore();
const anon = () => env.unauthenticatedContext().firestore();

describe('Hồ sơ người dùng', () => {
  it('chưa đăng nhập không đọc được gì', async () => { await assertFails(getDoc(doc(anon(), 'users/stu1'))); await assertFails(getDoc(doc(anon(), 'resources/pub'))); });
  it('đọc hồ sơ của mình; không đọc của người khác; admin đọc được tất cả', async () => {
    await assertSucceeds(getDoc(doc(as('stu1'), 'users/stu1'))); await assertFails(getDoc(doc(as('stu1'), 'users/stu2'))); await assertSucceeds(getDoc(doc(as('admin1'), 'users/stu2')));
    await assertFails(getDocs(collection(as('stu1'), 'users'))); await assertSucceeds(getDocs(collection(as('admin1'), 'users')));
  });
  it('tự đăng ký chỉ được làm STUDENT/ACTIVE của chính mình', async () => {
    const mk = (extra = {}) => ({ email: 'new@x.vn', contactEmail: 'new@x.vn', phone: null, studentCode: null, fullName: 'new', role: 'STUDENT', status: 'ACTIVE', avatarUrl: null, createdAt: serverTimestamp(), updatedAt: serverTimestamp(), lastLoginAt: serverTimestamp(), ...extra });
    const ctx = () => as('newbie', { email: 'new@x.vn' });
    await assertFails(setDoc(doc(ctx(), 'users/newbie'), mk({ role: 'ADMIN' })));
    await assertFails(setDoc(doc(ctx(), 'users/newbie'), mk({ role: 'TEACHER' })));
    await assertFails(setDoc(doc(ctx(), 'users/newbie'), mk({ studentCode: 'HS9999' })));
    await assertFails(setDoc(doc(ctx(), 'users/newbie'), mk({ email: 'khac@x.vn' })));
    await assertFails(setDoc(doc(as('newbie2', { email: 'new@x.vn' }), 'users/newbie'), mk())); // tạo hộ uid khác
    await assertSucceeds(setDoc(doc(ctx(), 'users/newbie'), mk()));
    await assertFails(setDoc(doc(ctx(), 'users/newbie'), mk())); // đã có hồ sơ: không tạo lại để leo quyền
  });
  it('chủ tài khoản sửa thông tin cá nhân nhưng không tự đổi vai trò/trạng thái', async () => {
    await assertSucceeds(updateDoc(doc(as('stu1'), 'users/stu1'), { fullName: 'Tên mới', className: '10A1', updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(as('stu1'), 'users/stu1'), { role: 'ADMIN' })); await assertFails(updateDoc(doc(as('stu1'), 'users/stu1'), { status: 'ACTIVE', studentCode: 'HS1' }));
    await assertFails(updateDoc(doc(as('stu1'), 'users/stu2'), { fullName: 'Hack' }));
  });
  it('admin đổi vai trò người khác nhưng không tự đổi của mình', async () => {
    await assertSucceeds(updateDoc(doc(as('admin1'), 'users/stu1'), { role: 'TEACHER' })); await assertSucceeds(updateDoc(doc(as('admin1'), 'users/stu1'), { status: 'LOCKED' }));
    await assertFails(updateDoc(doc(as('admin1'), 'users/admin1'), { role: 'STUDENT' })); await assertFails(updateDoc(doc(as('admin1'), 'users/admin1'), { status: 'LOCKED' }));
  });
  it('tài khoản bị khóa không đọc/ghi được dữ liệu', async () => { await assertFails(getDoc(doc(as('locked1'), 'resources/pub'))); await assertFails(getDoc(doc(as('locked1'), 'subjects/toan'))); });
});

describe('Học liệu', () => {
  it('học sinh chỉ thấy bản đã đăng', async () => {
    await assertSucceeds(getDoc(doc(as('stu1'), 'resources/pub'))); await assertFails(getDoc(doc(as('stu1'), 'resources/hid'))); await assertFails(getDoc(doc(as('stu1'), 'resources/tdraft')));
    await assertSucceeds(getDocs(query(collection(as('stu1'), 'resources'), where('status', '==', 'PUBLISHED'), where('deleted', '==', false))));
    await assertFails(getDocs(collection(as('stu1'), 'resources')));
  });
  it('học sinh không sửa nội dung, chỉ tăng bộ đếm đúng 1', async () => {
    const r = () => doc(as('stu1'), 'resources/pub');
    await assertSucceeds(updateDoc(r(), { viewCount: increment(1) })); await assertFails(updateDoc(r(), { viewCount: increment(2) })); await assertFails(updateDoc(r(), { viewCount: increment(-1) }));
    await assertFails(updateDoc(r(), { title: 'Hack' })); await assertFails(updateDoc(r(), { status: 'HIDDEN' })); await assertFails(updateDoc(r(), { viewCount: increment(1), title: 'x' }));
    await assertSucceeds(updateDoc(r(), { favoriteCount: increment(1) })); await assertSucceeds(updateDoc(r(), { favoriteCount: increment(-1) })); await assertFails(deleteDoc(r()));
  });
  it('giáo viên tạo bản nháp/chờ duyệt của mình, không tự đăng được', async () => {
    const t = () => as('teacher1'), base = { title: 'Bài giảng mới', authorName: 'GV', deleted: false, createdBy: 'teacher1', viewCount: 0, downloadCount: 0, favoriteCount: 0, publishedAt: null };
    await assertSucceeds(addDoc(collection(t(), 'resources'), { ...base, status: 'DRAFT' })); await assertSucceeds(addDoc(collection(t(), 'resources'), { ...base, status: 'PENDING_REVIEW' }));
    await assertFails(addDoc(collection(t(), 'resources'), { ...base, status: 'PUBLISHED' })); await assertFails(addDoc(collection(t(), 'resources'), { ...base, status: 'DRAFT', createdBy: 'teacher2' }));
    await assertFails(addDoc(collection(t(), 'resources'), { ...base, status: 'DRAFT', viewCount: 999 })); await assertFails(addDoc(as('stu1'), 'resources'), { ...base, status: 'DRAFT' });
  });
  it('giáo viên chỉ sửa/xóa bản nháp hoặc bị từ chối của mình', async () => {
    const t = (id) => doc(as('teacher1'), `resources/${id}`);
    await assertSucceeds(updateDoc(t('tdraft'), { title: 'Sửa tên', status: 'PENDING_REVIEW', updatedAt: serverTimestamp() })); await assertSucceeds(updateDoc(t('trej'), { status: 'PENDING_REVIEW' }));
    await assertFails(updateDoc(t('tdraft'), { status: 'PUBLISHED' })); await assertFails(updateDoc(t('tdraft'), { viewCount: 100 })); await assertFails(updateDoc(t('tdraft'), { createdBy: 'teacher2' }));
    await assertFails(updateDoc(t('tpend'), { title: 'Đang chờ duyệt không được sửa' })); await assertFails(updateDoc(t('pub'), { title: 'Của admin' }));
    await assertFails(updateDoc(doc(as('teacher2'), 'resources/tdraft'), { title: 'Của người khác' }));
    await assertSucceeds(deleteDoc(t('tdraft'))); await assertSucceeds(deleteDoc(t('tpend'))); await assertFails(deleteDoc(t('pub')));
  });
  it('giáo viên đọc được bản nháp của mình nhưng không đọc bản nháp người khác', async () => {
    await assertSucceeds(getDoc(doc(as('teacher1'), 'resources/tdraft'))); await assertFails(getDoc(doc(as('teacher2'), 'resources/tdraft')));
    await assertSucceeds(getDocs(query(collection(as('teacher1'), 'resources'), where('createdBy', '==', 'teacher1'), where('deleted', '==', false))));
  });
  it('admin duyệt, ẩn, xóa mềm mọi học liệu', async () => {
    const a = (id) => doc(as('admin1'), `resources/${id}`);
    await assertSucceeds(updateDoc(a('tpend'), { status: 'PUBLISHED', publishedAt: serverTimestamp() })); await assertSucceeds(updateDoc(a('pub'), { status: 'HIDDEN' }));
    await assertSucceeds(updateDoc(a('pub'), { deleted: true })); await assertSucceeds(getDocs(collection(as('admin1'), 'resources')));
  });
});

describe('Danh mục, trang chủ, thông báo, nhật ký', () => {
  it('danh mục: học sinh chỉ đọc mục ACTIVE, chỉ admin ghi', async () => {
    await assertSucceeds(getDoc(doc(as('stu1'), 'subjects/toan'))); await assertFails(getDoc(doc(as('stu1'), 'subjects/cu')));
    await assertSucceeds(getDocs(query(collection(as('stu1'), 'subjects'), where('status', '==', 'ACTIVE')))); await assertFails(getDocs(collection(as('stu1'), 'subjects')));
    await assertSucceeds(getDocs(collection(as('admin1'), 'subjects'))); await assertSucceeds(setDoc(doc(as('admin1'), 'subjects/ly'), { name: 'Lý', status: 'ACTIVE' }));
    await assertFails(setDoc(doc(as('stu1'), 'subjects/hack'), { name: 'Hack', status: 'ACTIVE' })); await assertFails(updateDoc(doc(as('teacher1'), 'subjects/toan'), { name: 'X' }));
  });
  it('nội dung trang chủ: mọi người đọc, chỉ admin ghi', async () => {
    await assertSucceeds(getDoc(doc(as('stu1'), 'settings/home'))); await assertFails(setDoc(doc(as('stu1'), 'settings/home'), { introduction: { school: 'Hack' } }));
    await assertFails(setDoc(doc(as('teacher1'), 'settings/home'), { introduction: { school: 'Hack' } })); await assertSucceeds(setDoc(doc(as('admin1'), 'settings/home'), { introduction: { school: 'OK' }, guide: [] }));
  });
  it('thông báo: admin gửi, chủ nhân chỉ đánh dấu đã đọc', async () => {
    await assertSucceeds(addDoc(collection(as('admin1'), 'users/stu1/notifications'), { title: 'T', message: 'M', isRead: false, createdAt: serverTimestamp() }));
    await assertFails(addDoc(collection(as('stu2'), 'users/stu1/notifications'), { title: 'Giả mạo', isRead: false }));
    await env.withSecurityRulesDisabled(async (c) => { await setDoc(doc(c.firestore(), 'users/stu1/notifications/n1'), { title: 'T', message: 'M', isRead: false }); });
    await assertSucceeds(updateDoc(doc(as('stu1'), 'users/stu1/notifications/n1'), { isRead: true })); await assertFails(updateDoc(doc(as('stu1'), 'users/stu1/notifications/n1'), { title: 'Sửa' }));
    await assertFails(getDoc(doc(as('stu2'), 'users/stu1/notifications/n1')));
  });
  it('nhật ký: admin ghi thêm/đọc, không ai sửa/xóa', async () => {
    const log = { actorId: 'admin1', actor: 'A', action: 'Làm gì đó', createdAt: serverTimestamp() };
    const r = await assertSucceeds(addDoc(collection(as('admin1'), 'audit_logs'), log));
    await assertFails(addDoc(collection(as('admin1'), 'audit_logs'), { ...log, actorId: 'khac' })); await assertFails(addDoc(collection(as('stu1'), 'audit_logs'), { ...log, actorId: 'stu1' }));
    await assertFails(updateDoc(r, { action: 'Sửa' })); await assertFails(deleteDoc(r)); await assertFails(getDocs(collection(as('stu1'), 'audit_logs')));
  });
  it('yêu cầu học liệu: học sinh gửi của mình, admin xử lý', async () => {
    const req = (extra = {}) => ({ userId: 'stu1', userName: 'S', text: 'Cần đề thi Hóa 11', status: 'NEW', createdAt: serverTimestamp(), ...extra });
    await assertSucceeds(addDoc(collection(as('stu1'), 'resource_requests'), req())); await assertFails(addDoc(collection(as('stu1'), 'resource_requests'), req({ userId: 'stu2' })));
    await assertFails(addDoc(collection(as('stu1'), 'resource_requests'), req({ text: 'ngắn' }))); await assertFails(addDoc(collection(as('stu1'), 'resource_requests'), req({ status: 'DONE' })));
    await assertSucceeds(getDocs(query(collection(as('stu1'), 'resource_requests'), where('userId', '==', 'stu1')))); await assertFails(getDocs(collection(as('stu1'), 'resource_requests')));
    await assertFails(updateDoc(doc(as('stu1'), 'resource_requests/r1'), { status: 'DONE' })); await assertSucceeds(updateDoc(doc(as('admin1'), 'resource_requests/r1'), { status: 'DONE' }));
    await assertSucceeds(getDocs(collection(as('admin1'), 'resource_requests')));
  });
});

describe('Mượn / trả sách', () => {
  const loan = (extra = {}) => ({ bookId: 'b1', title: 'Sách 1', author: 'A', category: null, color: null, borrowedAt: serverTimestamp(), dueDate: Timestamp.fromMillis(Date.now() + 14 * DAY), renewCount: 0, status: 'BORROWING', returnedAt: null, ...extra });
  it('bộ đếm sách chỉ đổi ±1 và không vượt số bản', async () => {
    const b = () => doc(as('stu2'), 'books/b1');
    await assertSucceeds(updateDoc(b(), { borrowedCount: 2 })); await assertFails(updateDoc(b(), { borrowedCount: 3 })); await assertFails(updateDoc(b(), { borrowedCount: 5 }));
    await assertSucceeds(updateDoc(b(), { borrowedCount: 0 })); await assertFails(updateDoc(b(), { copies: 99 })); await assertFails(updateDoc(b(), { borrowedCount: -1 }));
  });
  it('tạo lượt mượn hợp lệ cho chính mình', async () => {
    await assertSucceeds(addDoc(collection(as('stu2'), 'users/stu2/loans'), loan())); await assertFails(addDoc(collection(as('stu2'), 'users/stu1/loans'), loan()));
    await assertFails(addDoc(collection(as('stu2'), 'users/stu2/loans'), loan({ dueDate: Timestamp.fromMillis(Date.now() + 90 * DAY) }))); await assertFails(addDoc(collection(as('stu2'), 'users/stu2/loans'), loan({ status: 'RETURNED' })));
    await assertFails(addDoc(collection(as('stu2'), 'users/stu2/loans'), loan({ renewCount: 1 })));
  });
  it('gia hạn đúng 1 lần (+7 ngày) và trả sách', async () => {
    const l = () => doc(as('stu1'), 'users/stu1/loans/l1'), due = Timestamp.fromMillis(Date.now() + 12 * DAY);
    await assertFails(updateDoc(l(), { dueDate: Timestamp.fromMillis(Date.now() + 60 * DAY), renewCount: 1 })); await assertFails(updateDoc(l(), { dueDate: due, renewCount: 5 }));
    await assertSucceeds(updateDoc(l(), { dueDate: due, renewCount: 1 })); await assertFails(updateDoc(l(), { dueDate: Timestamp.fromMillis(Date.now() + 19 * DAY), renewCount: 1 }));
    await assertSucceeds(updateDoc(l(), { status: 'RETURNED', returnedAt: serverTimestamp() })); await assertFails(updateDoc(l(), { dueDate: due }));
  });
  it('không đọc/sửa lượt mượn của người khác', async () => { await assertFails(getDoc(doc(as('stu2'), 'users/stu1/loans/l1'))); await assertFails(updateDoc(doc(as('stu2'), 'users/stu1/loans/l1'), { status: 'RETURNED', returnedAt: serverTimestamp() })); });
});
