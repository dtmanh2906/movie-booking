# Quyết định UI/UX — Ngày 13 (Xác thực, Sơ đồ ghế và Đặt vé)

Tài liệu này ghi lại các quyết định thiết kế giao diện và trải nghiệm người dùng cho phần xác thực, sơ đồ ghế (`/showtimes/:id/seats`) và chi tiết đơn đặt vé (`/bookings/:id`) trong dự án MovieBooking.

## 1. Cách phối hợp hai skill UI

- **`frontend-design`**:
  - Giữ bản sắc **Cinematic Dark + High-Contrast Light** sẵn có của MovieBooking: nền tối sâu `#0F1014`, bề mặt nâng `#1C1E26` / `#252833`, điểm nhấn đỏ điện ảnh `#E50914` (Dark) và `#D90813` (Light).
  - Duy trì cấu trúc card `.mb-surface`, viền rõ ràng, typography `--font-sans` hỗ trợ tiếng Việt đầy đủ, bỏ qua các chi tiết trang trí thừa để tập trung vào tác vụ chọn ghế và đặt vé.
  - Sử dụng ngôn ngữ giao diện trực tiếp, chủ động bằng tiếng Việt có dấu (`Đặt vé`, `Bỏ chọn tất cả`, `Đăng nhập để đặt vé`).
- **`ui-ux-pro-max`**:
  - Áp dụng hướng dẫn từ các truy vấn tập trung (`accessible authentication form`, `error summary validation`, `dark mode contrast`, `effect cleanup polling`).
  - Bảo đảm xác thực cho phép trình quản lý mật khẩu và thao tác dán (`autoComplete`, không chặn `onPaste`).
  - Lỗi form hiển thị rõ cả thông báo tổng hợp (`role="alert"`, focus tự động khi submit thất bại) lẫn lỗi từng trường nhập liệu.
  - Mọi thành phần tương tác trên sơ đồ ghế dùng `<button type="button">` thật với `aria-label` và `aria-pressed`, không phụ thuộc hoàn toàn vào màu sắc.
  - Tỷ lệ tương phản chữ thông thường giữ tối thiểu **4.5:1** trên cả hai chế độ Sáng và Tối.

## 2. Màu sắc và Design Tokens bổ sung

Toàn bộ token ghế được khai báo tập trung trong `frontend/src/styles/tokens.css` cho cả `:root[data-theme='dark']` và `:root[data-theme='light']`, đồng bộ với Ant Design `ConfigProvider` trong `themeConfig.js`:

| Nhóm trạng thái / loại | Dark Mode (`bg` / `text` / `border`) | Light Mode (`bg` / `text` / `border`) | Ghi chú tiếp cận |
|---|---|---|---|
| Ghế thường — Còn trống | `#252833` / `#F5F5F5` / `#4B5563` | `#FFFFFF` / `#111318` / `#94A3B8` | Viền liền nét |
| Ghế VIP — Còn trống | `#2E2416` / `#FDE68A` / `#D97706` | `#FEF3C7` / `#78350F` / `#D97706` | Có ký hiệu `V` và viền hổ phách |
| Ghế đôi (Couple) — Còn trống | `#311D2C` / `#FBCFE8` / `#DB2777` | `#FCE7F3` / `#831843` / `#DB2777` | Rộng ~2x ghế đơn, gắn nhãn `Đôi`, vẫn là 1 `seatId` |
| Ghế đang chọn (`Selected`) | `#E50914` / `#FFFFFF` / `#FF6B73` | `#D90813` / `#FFFFFF` / `#99050D` | Có biểu tượng dấu tích `✓` và viền dày `2px` |
| Ghế đang giữ (`Held`) | `#3B2A12` / `#FCD34D` / `#D97706` | `#FFEDD5` / `#9A3412` / `#EA580C` | Viền nét đứt (`dashed`), biểu tượng đồng hồ, `disabled` |
| Ghế đã bán (`Sold`) | `#171920` / `#9CA3AF` / `#2E3340` | `#E2E8F0` / `#334155` / `#CBD5E1` | Sọc chéo nền, biểu tượng `×`, `disabled` |
| Thanh màn hình chiếu | `#E50914` + glow `rgba(229, 9, 20, 0.24)` | `#D90813` + glow `rgba(217, 8, 19, 0.16)` | Định hướng phía trên sơ đồ |

### Token chữ nhấn & liên kết (`--color-accent-text` / `--color-accent-text-hover`)

Để giữ `--color-primary` (`#E50914` / `#D90813`) cho nút CTA nền đặc mà vẫn bảo đảm tương phản >= 4.5:1 cho chữ nhỏ/liên kết trên bề mặt thẻ (`#1C1E26` Dark / `#FFFFFF` Light) và trạng thái hover nền dịu (`--color-primary-soft`):

| Token / Trạng thái | Dark Mode (`#1C1E26` / `#3C1B23`) | Light Mode (`#FFFFFF` / `#FBE6E7`) | Tỷ lệ tương phản WCAG |
|---|---|---|---|
| `--color-accent-text` (normal) | `#FF6B73` trên `#1C1E26` | `#B80710` trên `#FFFFFF` | **6.02:1** (Dark) · **6.83:1** (Light) |
| `--color-accent-text-hover` (hover/active/focus) | `#FF949A` trên `#3C1B23` / `#1C1E26` | `#99050D` trên `#FBE6E7` / `#FFFFFF` | **7.25:1** / **7.88:1** (Dark) · **7.38:1** / **8.82:1** (Light) |
| Nút `Đăng xuất` hover ở Header (`#310F14` Dark) | `#FF6B73` trên `#310F14` | `#B80710` trên `#FBE6E7` | **6.29:1** (Dark) · **5.71:1** (Light) |
| Badge `Đã thanh toán` (`Paid`) | `#4ADE80` trên `#1D392F` (`rgba(34,197,94,0.16)` / `#1C1E26`) | `#166534` trên `#E3F4E9` (`rgba(22,163,74,0.12)` / `#FFFFFF`) | **7.18:1** (Dark) · **6.24:1** (Light) |

## 3. Typography và Spacing

- Giữ nguyên hệ thống typography trong `tokens.css` (`--font-sans`, `--font-mono` cho mã đặt vé ở `BookingDetailPage`, thang kích thước `--text-xs` đến `--text-2xl`).
- Spacing tuân theo bội số `4px` (`--space-1` đến `--space-8`).
- Kích thước nút ghế: `42px × 42px` trên Desktop/Tablet (`--seat-gap: 8px`) và `40px × 40px` trên Mobile (`--seat-gap: 6px`), giúp thao tác chạm và điều hướng bàn phím dễ dàng.

## 4. Trạng thái ghế và luồng thao tác

- Sơ đồ ghế nhóm động theo `row` và sắp xếp theo `number` tăng dần từ dữ liệu API, không hardcode số hàng hay số ghế.
- Hai đầu mỗi hàng đều hiển thị tên hàng để người dùng dễ đối chiếu khi cuộn ngang ở phòng lớn.
- `Selected` là trạng thái cục bộ trên frontend; chỉ khi `POST /api/bookings` trả HTTP `201`, backend mới giữ ghế trong 10 phút.
- Giới hạn tối đa `8` ghế mỗi đơn: khi chọn ghế thứ 9, hiển thị thông báo nhẹ bằng Ant Design `message.warning` và giữ nguyên 8 ghế đã chọn.
- Lỗi `409 Conflict` tải lại sơ đồ từ backend, loại bỏ các ghế xung đột (ưu tiên `seatIds` nếu có và đối chiếu trạng thái `Available`) và giữ lại các ghế hợp lệ khác.

## 5. Responsive và Accessibility

- **Breakpoints** thống nhất với `Pages.css` và `MainLayout.css`:
  - **Desktop (`>= 1024px`, kiểm thử mục tiêu 1280px+)**: Bố cục 2 cột — sơ đồ ghế bên trái (`minmax(0, 1fr)`), panel `BookingSummary` bám dính (`sticky`) `360px` bên phải.
  - **Tablet & Mobile (`< 1024px`, kiểm thử mục tiêu 768px và 360px)**: Chuyển sang 1 cột dọc; vùng sơ đồ ghế `.mb-seat-map__scroll` cuộn ngang độc lập để toàn trang không bị tràn ngang.
- **Accessibility**:
  - Hỗ trợ đầy đủ `Tab`, `Enter`, `Space`, vòng focus rõ (`--seat-focus-ring`), `aria-label` chi tiết cho từng ghế, `aria-pressed` cho ghế có thể chọn và `disabled` cho ghế `Held`/`Sold`.
  - Tôn trọng `prefers-reduced-motion` đã khai báo ở `index.css`; không lạm dụng animation chuyển cảnh.
