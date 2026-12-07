/**
 * Tạo/cập nhật hồ sơ Firestore users/{uid} cho một tài khoản ĐÃ CÓ trong Firebase Authentication.
 * Dùng cho admin đầu tiên (tạo trong Console nhưng chưa có hồ sơ). Không phải Cloud Function, chạy bằng Node trên máy bạn.
 *
 *   cd js && npm install
 *   GOOGLE_APPLICATION_CREDENTIALS=khoa.json npm run make-admin -- admin@thpt.vn            (mặc định vai trò ADMIN)
 *   GOOGLE_APPLICATION_CREDENTIALS=khoa.json npm run make-admin -- gv@thpt.vn TEACHER "Nguyễn Văn A"
 *
 * Khóa service account: Firebase Console → Project settings → Service accounts → Generate new private key.
 * (Hoặc dùng `gcloud auth application-default login` rồi bỏ biến GOOGLE_APPLICATION_CREDENTIALS.)
 */
import admin from 'firebase-admin';

const [email, role = 'ADMIN', ...nameParts] = process.argv.slice(2);
if (!email || !['ADMIN', 'TEACHER', 'STUDENT'].includes(role)) {
  console.error('Cách dùng: npm run make-admin -- <email> [ADMIN|TEACHER|STUDENT] ["Họ tên"]'); process.exit(1);
}
admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'thpt-9fa17' }); // thpt-9fa17 = projectId trong firebase-config.js
const now = admin.firestore.FieldValue.serverTimestamp();

try {
  const u = await admin.auth().getUserByEmail(email);
  const fullName = nameParts.join(' ') || (role === 'ADMIN' ? 'Quản trị viên' : u.displayName || email.split('@')[0]);
  await admin.firestore().doc(`users/${u.uid}`).set({
    email: u.email, contactEmail: u.email, phone: null, studentCode: null, fullName, role, status: 'ACTIVE', avatarUrl: null,
    createdAt: now, updatedAt: now, lastLoginAt: null,
  }, { merge: true });
  console.log(`OK: ${u.email} (uid ${u.uid}) → role ${role}, status ACTIVE`);
  process.exit(0);
} catch (e) { console.error('Lỗi:', e.message); process.exit(1); }
