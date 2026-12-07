/**
 * Seed dữ liệu mẫu (chạy lại nhiều lần không bị nhân đôi). KHÔNG phải Cloud Function: chạy bằng Node trên máy bạn.
 *
 *  - Emulator:  `npm run emulators` ở một cửa sổ, cửa sổ khác `npm run seed:emulator`
 *  - Dự án thật: tải khóa service account (Firebase Console → Project settings → Service accounts), rồi
 *      GOOGLE_APPLICATION_CREDENTIALS=khoa.json SEED_ADMIN_PASSWORD=... SEED_STUDENT_PASSWORD=... SEED_TEACHER_PASSWORD=... npm run seed
 *    (Dự án thật bắt buộc đặt mật khẩu qua biến môi trường, không có mật khẩu mặc định.)
 */
import admin from 'firebase-admin';
import { derive } from '../search-core.js';

const emulator = !!process.env.FIRESTORE_EMULATOR_HOST;
const project = process.env.GCLOUD_PROJECT || (emulator ? 'demo-thpt' : 'thpt-9fa17'); // thpt-9fa17 = projectId trong firebase-config.js
admin.initializeApp({ projectId: project });
const db = admin.firestore(), auth = admin.auth(), now = admin.firestore.FieldValue.serverTimestamp();
const norm = (s) => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd');
const slug = (s) => norm(s).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

async function main() {
  const pw = { admin: process.env.SEED_ADMIN_PASSWORD, teacher: process.env.SEED_TEACHER_PASSWORD, student: process.env.SEED_STUDENT_PASSWORD };
  if (!emulator && !(pw.admin && pw.teacher && pw.student)) throw new Error('Dự án thật: phải đặt SEED_ADMIN_PASSWORD, SEED_TEACHER_PASSWORD, SEED_STUDENT_PASSWORD');
  const A = pw.admin || 'Admin@12345', T = pw.teacher || 'Teacher@12345', S = pw.student || 'Student@12345'; // mật khẩu DEMO chỉ dùng cho emulator

  /* ---- Danh mục ---- */
  for (const n of ['10', '11', '12']) await db.doc(`grades/${n}`).set({ name: n, status: 'ACTIVE' }, { merge: true });
  const SUBJECTS = ['Toán', 'Vật lý', 'Hóa học', 'Sinh học', 'Tin học', 'Ngữ văn', 'Tiếng Anh'];
  for (const name of SUBJECTS) await db.doc(`subjects/${slug(name)}`).set({ name, slug: slug(name), description: null, status: 'ACTIVE' }, { merge: true });
  for (const [sid, name] of [['tin-hoc', 'Vòng lặp'], ['tin-hoc', 'Biến và kiểu dữ liệu'], ['vat-ly', 'Dao động & Sóng điện từ'], ['toan', 'Hàm số và đồ thị'], ['tieng-anh', 'Ôn thi THPT Quốc gia']])
    await db.doc(`topics/${sid}-${slug(name)}`).set({ subjectId: sid, name, slug: slug(name), description: null, status: 'ACTIVE' }, { merge: true });
  const TYPES = [['VIDEO', 'Video bài giảng'], ['EXERCISE', 'Bài tập'], ['EXAM', 'Đề thi'], ['SUMMARY', 'Tài liệu tóm tắt'], ['DOCUMENT', 'Tài liệu học tập']];
  for (const [code, name] of TYPES) await db.doc(`resourceTypes/${code.toLowerCase()}`).set({ code, name, description: null, status: 'ACTIVE' }, { merge: true });

  /* ---- Nội dung trang chủ ---- */
  await db.doc('settings/home').set({
    introduction: { school: 'Thư viện Trường THPT Nguyễn Thị Minh Khai', tagline: 'Tri thức hôm nay – Kiến tạo tương lai',
      about: 'Thư viện số THPT kết nối tri thức, đồng hành cùng học sinh trong học tập và ôn thi.',
      hours: ['Thứ 2 – Thứ 6: 7:00 – 17:00', 'Thứ 7: 7:00 – 11:30'], address: 'Tầng 1, Nhà A', phone: '028 1234 5678', email: 'thuvien@example.edu.vn',
      rules: ['Mang theo thẻ khi đến thư viện.', 'Mỗi bạn mượn tối đa 3 cuốn, thời hạn 14 ngày, gia hạn 1 lần thêm 7 ngày.', 'Giữ trật tự trong phòng đọc.'] },
    guide: [
      { title: 'Tìm học liệu', body: 'Vào tab Tìm kiếm, gõ tên bài, môn học hoặc tác giả (có dấu hay không dấu đều được) rồi dùng bộ lọc.', go: 'search', cta: 'Tìm ngay' },
      { title: 'Xem, tải và lưu học liệu', body: 'Mở học liệu để xem mô tả; bấm Xem học liệu để mở video, bấm Tải xuống để mở tài liệu, hoặc chạm dấu trang để lưu.', go: 'library', cta: 'Mở Học liệu số' },
      { title: 'Mượn sách giấy', body: 'Vào Mượn/Trả, chọn cuốn cần mượn rồi bấm Mượn. Tối đa 3 cuốn cùng lúc, thời hạn 14 ngày.', go: 'loans', cta: 'Mượn sách' },
    ], updatedAt: now,
  }, { merge: true });

  /* ---- Sách giấy ---- */
  const COLORS = ['#5B4FD8', '#2FA56E', '#FFA447', '#4A7BE8', '#E5484D'];
  const BOOKS = [['Dế Mèn phiêu lưu ký', 'Tô Hoài', 'Văn học', 3], ['Tắt đèn', 'Ngô Tất Tố', 'Văn học', 2], ['Số đỏ', 'Vũ Trọng Phụng', 'Văn học', 2],
    ['Lược sử thời gian', 'Stephen Hawking', 'Khoa học', 2], ['Nhà giả kim', 'Paulo Coelho', 'Văn học nước ngoài', 4], ['Sách giáo khoa Toán 10', 'Bộ GD&ĐT', 'Giáo khoa', 5],
    ['Sách giáo khoa Vật lý 11', 'Bộ GD&ĐT', 'Giáo khoa', 5], ['Lập trình Python cơ bản', 'Nguyễn Văn An', 'Tin học', 3], ['Đắc nhân tâm', 'Dale Carnegie', 'Kỹ năng', 3], ['Hóa học vui', 'Lê Thị Mai', 'Khoa học', 1]];
  for (const [i, [title, author, category, copies]] of BOOKS.entries()) {
    const ref = db.doc(`books/b${i + 1}`), s = await ref.get();
    await ref.set({ title, author, category, copies, color: COLORS[i % 5], borrowedCount: s.exists ? (s.data().borrowedCount || 0) : 0 }, { merge: true });
  }

  /* ---- Người dùng (Auth + hồ sơ users/{uid}; vai trò nằm trong hồ sơ, không dùng custom claims) ---- */
  async function user(email, password, role, fullName, extra = {}) {
    let rec; try { rec = await auth.getUserByEmail(email); } catch { rec = await auth.createUser({ email, password, displayName: fullName }); }
    await db.doc(`users/${rec.uid}`).set({ email, contactEmail: email.endsWith('@hs.thuvien.vn') ? null : email, phone: null, studentCode: null, fullName, role, status: 'ACTIVE',
      avatarUrl: null, createdAt: now, updatedAt: now, lastLoginAt: null, ...extra }, { merge: true });
    return rec.uid;
  }
  const adminUid = await user('admin@thuvien.vn', A, 'ADMIN', 'Quản trị viên');
  const teacherUid = await user('gv01@thuvien.vn', T, 'TEACHER', 'Lê Thu Hà');
  await user('student01@thuvien.vn', S, 'STUDENT', 'Nguyễn Như Ý', { studentCode: 'HS0001', school: 'THPT Nguyễn Thị Minh Khai', gradeId: '10', gradeName: '10', className: '10A2' });
  await user('hs0002@hs.thuvien.vn', S, 'STUDENT', 'Trần Minh Khang', { studentCode: 'HS0002', school: 'THPT Nguyễn Thị Minh Khai', gradeId: '12', gradeName: '12', className: '12A1' });

  /* ---- Học liệu (dạng link; tệp tải lên thật thêm qua trang quản trị) ---- */
  const subj = Object.fromEntries(SUBJECTS.map((n) => [slug(n), n])), type = Object.fromEntries(TYPES.map(([c, n]) => [c.toLowerCase(), { code: c, name: n }]));
  const topicName = { 'tin-hoc-vong-lap': 'Vòng lặp', 'tin-hoc-bien-va-kieu-du-lieu': 'Biến và kiểu dữ liệu', 'vat-ly-dao-dong-song-dien-tu': 'Dao động & Sóng điện từ',
    'toan-ham-so-va-do-thi': 'Hàm số và đồ thị', 'tieng-anh-on-thi-thpt-quoc-gia': 'Ôn thi THPT Quốc gia' };
  const ROWS = [ // [tiêu đề, tác giả, môn, khối, chủ đề, loại, link tài liệu, link video, lượt xem, lượt tải]
    ['Bài giảng Python - Vòng lặp (for, while)', 'Cô Lê Minh Anh', 'tin-hoc', '10', 'tin-hoc-vong-lap', 'video', null, 'https://www.youtube.com/watch?v=demo-python-loop', 980, 120],
    ['Video bài giảng Vật lý 12: Giao thoa ánh sáng', 'PGS. TS. Vũ Văn Hùng', 'vat-ly', '12', 'vat-ly-dao-dong-song-dien-tu', 'video', null, 'https://www.youtube.com/watch?v=demo-giao-thoa', 1200, 150],
    ['Bài tập Python cơ bản về vòng lặp', 'Thầy Trần Quốc Bảo', 'tin-hoc', '10', 'tin-hoc-vong-lap', 'exercise', 'https://example.com/bai-tap-vong-lap', null, 640, 210],
    ['Python cơ bản - Lý thuyết và ví dụ', 'Cô Lê Minh Anh', 'tin-hoc', '10', 'tin-hoc-bien-va-kieu-du-lieu', 'document', 'https://example.com/python-co-ban', null, 512, 90],
    ['Tóm tắt hàm số và đồ thị', 'Thầy Nguyễn Văn Nam', 'toan', '11', 'toan-ham-so-va-do-thi', 'summary', 'https://example.com/tom-tat-ham-so', null, 856, 300],
    ['Đề thi thử THPT Quốc gia môn Tiếng Anh', 'Tổ Tiếng Anh', 'tieng-anh', '12', 'tieng-anh-on-thi-thpt-quoc-gia', 'exam', 'https://example.com/de-thi-tieng-anh', null, 2100, 800],
  ];
  const mk = (title, authorName, sid, gid, tid, ty, onlineUrl, videoUrl, extra) => {
    const r = { title, slug: slug(title), authorName, description: `${title}. Tài liệu ${subj[sid]} lớp ${gid}${tid ? ', chủ đề ' + topicName[tid] : ''}, do ${authorName} biên soạn.`,
      subjectId: sid, subjectName: subj[sid], gradeId: gid, gradeName: gid, topicId: tid, topicName: tid ? topicName[tid] : null, resourceTypeId: ty, resourceTypeName: type[ty].name,
      resourceTypeCode: type[ty].code, thumbnailUrl: null, onlineUrl, videoUrl, durationSeconds: null, viewCount: 0, downloadCount: 0, favoriteCount: 0, fileSummaries: [],
      deleted: false, deletedAt: null, rejectReason: null, createdAt: now, updatedAt: now, ...extra };
    return { ...r, ...derive(r) };
  };
  for (const [i, [title, author, sid, gid, tid, ty, url, video, views, dl]] of ROWS.entries()) {
    await db.doc(`resources/${slug(title).slice(0, 60)}`).set(mk(title, author, sid, gid, tid, ty, url, video, { status: 'PUBLISHED', createdBy: adminUid, viewCount: views, downloadCount: dl,
      publishedAt: admin.firestore.Timestamp.fromMillis(Date.now() - i * 3 * 864e5) }), { merge: true });
  }
  // Tài liệu của giáo viên đang chờ duyệt: để thử luồng kiểm duyệt (học sinh không thấy)
  await db.doc('resources/de-cuong-on-tap-toan-11-cho-duyet').set(mk('Đề cương ôn tập Toán 11 (chờ duyệt)', 'Cô Lê Thu Hà', 'toan', '11', 'toan-ham-so-va-do-thi', 'document',
    'https://example.com/de-cuong', null, { status: 'PENDING_REVIEW', createdBy: teacherUid, publishedAt: null }), { merge: true });

  console.log('Seed OK', { project, emulator, admin: 'admin@thuvien.vn', teacher: 'gv01@thuvien.vn', students: 'student01@thuvien.vn / HS0002', books: BOOKS.length, resources: ROWS.length + 1 });
}
main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
