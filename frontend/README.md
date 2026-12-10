# MovieBooking Frontend

Giao diện web khách hàng cho hệ thống tra cứu phim, lịch chiếu đa chi nhánh và đặt vé xem phim MovieBooking.

## Công nghệ sử dụng

- React 19 (JavaScript) + Vite
- React Router DOM
- Axios
- Ant Design 6 (`ConfigProvider` hỗ trợ Light/Dark Mode)
- CSS thuần + CSS Variables (`src/styles/tokens.css`)

## Yêu cầu môi trường và cổng phát triển

- Node.js (khuyến nghị bản LTS, Dockerfile dùng `node:24-alpine`)
- Quy ước các cổng trong dự án:

| Cổng / URL | Thành phần | Ghi chú |
|---|---|---|
| `http://localhost:5173` | Frontend Vite dev server | Chạy `npm run dev` (`strictPort: true`, khớp CORS backend). |
| `http://localhost:5080` | Backend API chạy local (theo tài liệu) | Chạy `dotnet run --project .\src\CinemaBooking.Api --no-launch-profile --urls http://localhost:5080`. Đây là giá trị mặc định trong `.env.example` và proxy dự phòng của `vite.config.js`. |
| `http://localhost:8080` | Backend API chạy trong Docker Compose | Được publish tại `127.0.0.1:8080:8080` bởi `docker-compose.yml`. Nếu dùng Vite `5173` gọi API Docker, đặt `VITE_API_URL=http://localhost:8080` trong `frontend/.env`. |
| `http://localhost:5076` | Backend API theo `launchSettings.json` | Cổng HTTP của launch profile mặc định hiện tại nếu chạy `dotnet run` không kèm `--no-launch-profile --urls`. |
| `http://localhost:3000` | Frontend trong Docker Compose (Nginx) | Build với `VITE_API_URL=""`, Nginx lắng nghe cổng `80` (`127.0.0.1:3000:80`) và reverse proxy `/api/` tới `http://api:8080`. |

## Cấu hình biến môi trường

Sao chép `.env.example` thành `.env` trong thư mục `frontend/` (chỉ dùng cho phát triển local; `.dockerignore` loại `.env` và `.env.*` khỏi Docker build):

```powershell
Copy-Item .env.example .env
```

Biến môi trường mặc định cho API local (cổng `5080`):

```env
VITE_API_URL=http://localhost:5080
```

> Lưu ý: Không đặt bất kỳ khóa bí mật nào vào biến `VITE_*` vì giá trị sẽ lộ ra trình duyệt. Khi chạy qua Docker Compose tại `http://localhost:3000`, `VITE_API_URL` mặc định rỗng để Axios dùng đường dẫn tương đối `/api/...` qua Nginx.

## Lệnh phát triển và kiểm tra

Chạy từ thư mục `frontend/`:

```powershell
# Cài đặt thư viện
npm ci

# Chạy máy chủ phát triển tại http://localhost:5173
npm run dev

# Kiểm tra lint và unit tests
npm run lint
npm test

# Build production
npm run build
```

## Cấu trúc thư mục chính

- `src/api/` — Axios client và các hàm gọi Public Catalog API (`movies`, `genres`, `cinemas`).
- `src/components/` — Các component dùng chung (`BrandLogo`, `ThemeToggle`, `MoviePoster`, `MovieCard`).
- `src/layouts/` — Khung trang công khai (`MainLayout` với Header, Mobile Navigation và Footer).
- `src/pages/` — Các trang (`HomePage`, `MovieDetailPage`, `NotFoundPage`).
- `src/styles/` — Design tokens (`tokens.css`), cấu hình Ant Design (`themeConfig.js`) và `ThemeContext.jsx`.
- `src/utils/` — Tiện ích xử lý ngày/giờ theo múi giờ Việt Nam (`Asia/Ho_Chi_Minh`), tiền tệ VND và kiểm tra URL an toàn.
