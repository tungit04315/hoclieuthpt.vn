# Thư viện số THPT (hoclieuthpt.vn)

Website tĩnh (HTML/CSS/JS) dùng **Firebase Authentication + Firestore + Storage**. **Không dùng Cloud Functions**:
trình duyệt ghi thẳng vào Firestore và được bảo vệ bằng Security Rules (`js/firestore.rules`, `js/storage.rules`).

## Cấu trúc
- `index.html`, `css/`, `js/app.js`: giao diện.
- `js/firebase-api.js`: toàn bộ truy cập dữ liệu thật (đang được `app.js` dùng).
- `js/mock-api.js`: bản chạy thử không cần Firebase (đổi dòng import đầu `js/app.js` để dùng).
- `js/firestore.rules`, `js/storage.rules`, `js/firebase.json`: quy tắc bảo mật.
- `js/scripts/seed.mjs`: nạp dữ liệu mẫu + tài khoản mẫu. `js/tests/`: kiểm thử.

## Triển khai lần đầu
1. Firebase Console (project `thpt-9fa17`): **Authentication → Sign-in method → bật Email/Password**; tạo **Firestore** (và Storage nếu muốn tải tệp lên).
2. `cd js && npm install`, đăng nhập `npx firebase login`.
3. Đưa quy tắc lên: `npx firebase deploy --only firestore:rules,firestore:indexes,storage --project thpt-9fa17`.
4. Nạp dữ liệu và tạo tài khoản đầu tiên (cần khóa service account tải ở *Project settings → Service accounts*):
   ```
   GOOGLE_APPLICATION_CREDENTIALS=khoa.json SEED_ADMIN_PASSWORD=... SEED_TEACHER_PASSWORD=... SEED_STUDENT_PASSWORD=... npm run seed
   ```
5. Đăng nhập: `admin@thuvien.vn` (quản trị), `gv01@thuvien.vn` (giáo viên), mã `HS0001`/`HS0002` hoặc `student01@thuvien.vn` (học sinh).

## Chạy thử trên máy với Emulator (cần Java)
```
cd js && npm install
npm run emulators            # cửa sổ 1
npm run seed:emulator        # cửa sổ 2 (mật khẩu mẫu: Admin@12345, Teacher@12345, Student@12345)
npm run test:rules           # kiểm thử Security Rules
```
Đặt `FORCE_EMULATOR = true` trong `js/firebase-config.js`, rồi mở trang bằng `localhost`.

## Khác biệt do không có Cloud Functions
- Admin **không đặt mật khẩu tạm** cho người khác được: nút "Đặt lại MK" gửi email đặt lại mật khẩu của Firebase (tài khoản chỉ có mã học sinh, không có email thật thì phải đặt lại trong Firebase Console).
- Lượt xem/tải/yêu thích và số sách đang mượn là bộ đếm do trình duyệt cộng, rules chỉ cho đổi đúng ±1; đủ cho thống kê, không phải dữ liệu chống gian lận tuyệt đối.
- Tìm kiếm nạp tối đa 1000 học liệu đã đăng về trình duyệt rồi xếp hạng tại chỗ (đệm 60 giây).
- Tài khoản bị khóa bị chặn ở Firestore/Storage Rules; Firebase Auth vẫn cho đăng nhập nhưng app thoát ngay.
