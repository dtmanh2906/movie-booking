# Hướng dẫn Docker Compose — MovieBooking

Tài liệu kỹ thuật mô tả kiến trúc container, cấu hình bảo mật, cách khởi chạy, quản lý dữ liệu, kết nối database và kết quả nghiệm thu cho stack Docker Compose của **MovieBooking**.

> **Lưu ý môi trường:** Cấu hình Docker Compose hiện tại phục vụ **local Development**. Không sử dụng nguyên cấu hình này làm bản triển khai Production (xem mục [Giới hạn còn tồn tại](#9-giới-hạn-còn-tồn-tại)).

---

## 1. Kiến trúc và các services

Hệ thống gồm 3 services được điều phối qua `docker-compose.yml`:

| Service | Container / Runtime | Địa chỉ nội bộ Docker | Truy cập từ máy host | Vai trò |
|---|---|---|---|---|
| `sqlserver` | SQL Server 2022 Developer (`mcr.microsoft.com/mssql/server:2022-latest`) | `sqlserver,1433` | `127.0.0.1,1433` (DB `CinemaBookingDb`) | Lưu trữ dữ liệu nghiệp vụ, Identity, đặt vé và thanh toán |
| `api` | ASP.NET Core 10 Runtime (`mcr.microsoft.com/dotnet/aspnet:10.0`) | `http://api:8080` | `http://localhost:8080` (`/health`, `/scalar/v1`) | Web API, xác thực JWT, đặt ghế, expiry worker, thanh toán VNPay |
| `web` | Nginx Alpine (`nginx:alpine`) + static bundle React/Vite | `http://web:80` (IP tĩnh `DOCKER_WEB_IP`) | `http://localhost:3000` | Phục vụ SPA và reverse proxy `/api/` tới `api` |

**Luồng xử lý request:**

```text
Browser ──► web (Nginx :80 ◄── 127.0.0.1:3000) ──► api (ASP.NET Core :8080) ──► sqlserver (:1433)
```

- Ba cổng publish ra máy host đều bind về `127.0.0.1` để giới hạn truy cập cục bộ.
- `api` kết nối tới database qua hostname service `sqlserver` trong mạng nội bộ Compose, không dùng `localhost` trong connection string của container.
- Frontend được build với `ARG VITE_API_URL=""` để trình duyệt gọi đường dẫn tương đối `/api/...` cùng origin qua Nginx, không đưa hostname nội bộ `api` vào JavaScript bundle.
- Trong `frontend/nginx.conf`:
  - `location ^~ /api/` dùng `proxy_pass http://api:8080;` (không có dấu `/` ở cuối) để giữ nguyên prefix `/api/` và raw query string (cần thiết để bảo toàn chữ ký và kiểm tra khóa lặp trên callback VNPay).
  - `location ^~ /assets/` đặt `Cache-Control: public, max-age=31536000, immutable` cho phản hồi thành công (không dùng `always` để tránh cache lỗi 404/5xx) và trả 404 trực tiếp nếu thiếu file.
  - `location = /index.html` và `location /` đặt `Cache-Control: no-cache` cùng `try_files $uri $uri/ /index.html` để hỗ trợ React Router SPA fallback (kể cả khi tải lại trực tiếp `/payment/result?vnp_...`).

---

## 2. Thiết kế kỹ thuật

### 2.1. Multi-stage build và Non-root

- **Backend (`Dockerfile`):**
  - Stage `build` dùng `mcr.microsoft.com/dotnet/sdk:10.0`, copy riêng các file `.csproj` và chạy `dotnet restore` trước khi copy toàn bộ `src/` nhằm tận dụng Docker layer cache, sau đó chạy `dotnet publish -c Release --no-restore`.
  - Stage `final` dùng `mcr.microsoft.com/dotnet/aspnet:10.0` (không chứa SDK), chỉ cài bổ sung `curl` bằng `apt-get install -y --no-install-recommends curl` và xóa `/var/lib/apt/lists/*` trong cùng một layer để phục vụ healthcheck.
  - Container chạy dưới quyền non-root `USER $APP_UID` (UID `1654` của image .NET) sau bước cài gói.
- **Frontend (`frontend/Dockerfile`):**
  - Stage `build` dùng `node:24-alpine`, copy `package.json` và `package-lock.json` trước source để cache `npm ci`, sau đó build bằng `npm run build`.
  - Stage `runtime` dùng `nginx:alpine`, chỉ chứa cấu hình `nginx.conf` và thư mục build tĩnh `/usr/share/nginx/html` (thuộc `root:root`, chỉ cấp quyền đọc cho `nginx`), đặt PID và thư mục tạm dưới `/tmp`, và chạy dưới quyền non-root `USER nginx`.
  - Container vẫn lắng nghe cổng `80` trong network namespace của container nhờ cơ chế `net.ipv4.ip_unprivileged_port_start=0` mặc định trên Docker Engine >= 20.10.

### 2.2. Healthcheck và thứ tự khởi động

- **`sqlserver`:** Healthcheck chạy `/opt/mssql-tools18/bin/sqlcmd` thực hiện `SELECT 1` với `interval: 5s`, `timeout: 5s`, `retries: 12`, `start_period: 20s`.
- **`api`:**
  - Chờ `sqlserver` đạt `condition: service_healthy`.
  - Healthcheck gọi `curl --fail --silent --show-error --max-time 3 --output /dev/null http://127.0.0.1:8080/health` với `interval: 10s`, `timeout: 5s`, `retries: 6`, `start_period: 120s`.
  - Khoảng `start_period` 120 giây dành thời gian cho bước tự động migrate và seed khi khởi động database mới; nếu API sẵn sàng sớm hơn, trạng thái vẫn chuyển `healthy` ngay. Với database lớn hoặc migration phức tạp, cần đo thực tế để điều chỉnh `start_period`.
  - Endpoint `GET /health` là **liveness check**: cho phép truy cập anonymous, trả HTTP 200 với nội dung `Healthy`, không trả thông tin cấu hình và không truy vấn SQL Server hay cổng thanh toán. Do đó, `healthy` không đồng nghĩa mọi phụ thuộc ngoài (SQL/VNPay) vẫn sẵn sàng về sau.
- **`web`:**
  - Khai báo `depends_on.api` với `condition: service_healthy` và `restart: true`.
  - Theo [Docker — Control startup and shutdown order](https://docs.docker.com/compose/how-tos/startup-order/), `depends_on.restart: true` chỉ kích hoạt khi dependency được cập nhật hoặc khởi động lại qua thao tác Compose rõ ràng. Nó **không** tự restart `web` khi Docker Engine tự restart `api` do crash, và `restart: unless-stopped` cũng không tự restart container chỉ vì healthcheck chuyển `unhealthy`.

### 2.3. Networking và Forwarded Headers

- **Phân tách mạng:**
  - `api` tham gia cả mạng `default` (giao tiếp với `sqlserver`) và mạng `proxy` (nhận lưu lượng từ `web`).
  - `web` chỉ tham gia mạng `proxy` với địa chỉ IP cố định `${DOCKER_WEB_IP:-172.30.19.10}` thuộc subnet `${DOCKER_PROXY_SUBNET:-172.30.19.0/24}`, không có đường kết nối trực tiếp tới `sqlserver`.
- **Chống giả mạo header tại Nginx:**
  - Nginx ghi đè hoàn toàn `X-Real-IP`, `X-Forwarded-For` bằng `$remote_addr`, `X-Forwarded-Proto` bằng `$scheme`, đồng thời xóa trắng `X-Forwarded-Host` và `Forwarded`. Không nối tiếp header do trình duyệt tự gửi lên.
- **Tin cậy có chọn lọc tại ASP.NET Core:**
  - Thực hiện theo khuyến nghị [Microsoft Learn — Configure ASP.NET Core to work with proxy servers (.NET 10)](https://learn.microsoft.com/en-us/aspnet/core/host-and-deploy/proxy-load-balancer?view=aspnetcore-10.0).
  - API chỉ nhận `X-Forwarded-For` và `X-Forwarded-Proto` từ đúng `ForwardedHeaders:KnownProxies:0` (`DOCKER_WEB_IP`), giới hạn `ForwardLimit = 1`, không nhận `X-Forwarded-Host`, không bật `ASPNETCORE_FORWARDEDHEADERS_ENABLED=true` hoặc chế độ trust-all.
  - Nếu cấu hình IP proxy không hợp lệ, ứng dụng từ chối khởi động sớm và chỉ báo tên key cấu hình (không in giá trị).
- **HTTPS:**
  - Môi trường Development/Testing chạy HTTP cục bộ và không bật `UseHttpsRedirection`.
  - Môi trường Production vẫn giữ `UseHttpsRedirection`, ẩn Scalar/OpenAPI và giữ nguyên chính sách xác thực JWT; khi triển khai thật cần terminate TLS ở reverse proxy và khai báo danh sách `KnownProxies` chính xác của hạ tầng Production.

### 2.4. Khởi tạo Database (Migration & Seed)

| Môi trường | `Database:AutoMigrate` | `Database:Seed` | Ghi chú |
|---|---|---|---|
| Development chạy trực tiếp (`dotnet run`) | `false` | `true` | Không tự áp migration; giữ nguyên cấu hình `appsettings.Development.json` |
| Testing (`WebApplicationFactory`) | Luôn chạy | Luôn chạy | Luôn migrate + seed kèm guard bắt buộc database `CinemaBookingTest` trên SQL local |
| Production / môi trường khác | `false` | `false` | Chỉ chạy khi chủ động bật từng cờ |
| Docker Compose local Development | `true` | `true` | Tự động migrate rồi seed khi khởi động database sạch |

- Hai cờ hoạt động độc lập: `Seed=true` không tự tạo schema; nếu `AutoMigrate=false`, schema cần được áp migration trước.
- Seeder kiểm tra dữ liệu tồn tại trước khi chèn (thể loại, rạp, phòng, ghế, phim, suất chiếu, role và tài khoản Admin) để chạy lại tuần tự không sinh bản ghi trùng và không ghi đè mật khẩu Admin đã có. Tuy nhiên, quá trình seed thực hiện nhiều lần lưu nên không cam kết an toàn nếu nhiều instance API chạy seed đồng thời (stack Compose hiện chạy một instance `api`).
- Với chế độ chạy API trực tiếp trên máy local, có thể tạm bật/tắt bằng `dotnet user-secrets` mà không sửa file cấu hình chung:

```powershell
dotnet user-secrets set 'Database:AutoMigrate' 'true' --project .\src\CinemaBooking.Api
dotnet user-secrets set 'Database:Seed' 'true' --project .\src\CinemaBooking.Api

# Xóa override khi không còn cần
dotnet user-secrets remove 'Database:AutoMigrate' --project .\src\CinemaBooking.Api
dotnet user-secrets remove 'Database:Seed' --project .\src\CinemaBooking.Api
```

- Không mount User Secrets của máy host vào container. Đăng ký `DbContext` giữ nguyên `UseSqlServer(connectionString)` (chưa bật `EnableRetryOnFailure` mặc định); các transaction đặt ghế và thanh toán vẫn được bọc trong execution strategy theo thiết kế nghiệp vụ.

### 2.5. Bảo mật cấu hình và Logging

- **Bí mật & Build context:**
  - Toàn bộ bí mật local đặt trong file `.env` (chỉ tồn tại cục bộ). Không lưu mật khẩu, JWT key hay bí mật merchant trong `appsettings*.json`, `Dockerfile`, build `ARG` hoặc biến `VITE_*`.
  - `.gitignore`, `.dockerignore` và `frontend/.dockerignore` loại trừ `.env`, `.env.*`, `secrets.json`, khóa/chứng chỉ (`*.key`, `*.pem`, `*.pfx`, `*.p12`), thư mục build (`bin/`, `obj/`, `node_modules/`, `dist/`) và các tài liệu/artifacts cục bộ.
  - Luôn kiểm tra cú pháp Compose bằng `docker compose config --quiet`; không in toàn bộ kết quả `docker compose config` đã nội suy hoặc `docker inspect` chứa biến môi trường nhạy cảm vào log/issue.
- **Xác thực cấu hình lúc khởi động:**
  - `JWT_KEY` bị từ chối nếu rỗng, ngắn hơn **32 byte UTF-8** hoặc trùng giá trị placeholder cũ.
  - `ADMIN_PASSWORD` phải đáp ứng chính sách mật khẩu ASP.NET Core Identity (tối thiểu 8 ký tự, gồm chữ hoa, chữ thường, chữ số và ký tự đặc biệt).
  - `VNPAY_TMN_CODE` và `VNPAY_HASH_SECRET` được kiểm tra hợp lệ lúc khởi động, không chấp nhận placeholder.
- **Bảo vệ log:**
  - Nginx bật `server_tokens off`, đặt `Referrer-Policy: no-referrer` (khai báo đầy đủ trong từng `location` có `add_header`) và dùng `log_format safe_main` chỉ ghi `$uri` trong `access_log` (không ghi `$request`, `$request_uri`, `$args` hay `$http_referer`) nhằm giảm nguy cơ lộ tham số `vnp_*`.
  - Backend không bật HTTP header/body logging và không bật EF Core sensitive data logging; mức log `Microsoft.AspNetCore` ở `Warning` giúp tránh ghi URL request mặc định vào application log.
  - Quy tắc thanh toán được giữ nguyên: chỉ IPN hợp lệ mới được chuyển đơn sang `Paid`; Return URL chỉ phục vụ hiển thị phía trình duyệt.

---

## 3. Chuẩn bị môi trường và `.env`

**Yêu cầu:**
- Docker Desktop (chế độ Linux containers / WSL 2 trên Windows).
- Windows PowerShell 5.1 (hoặc terminal tương thích).

Tạo file `.env` từ mẫu tại thư mục gốc repository `C:\dev\MovieBooking` (không ghi đè nếu `.env` đã tồn tại):

```powershell
if (-not (Test-Path -LiteralPath .env)) {
    Copy-Item -LiteralPath .env.example -Destination .env
}
```

Mở `.env` bằng editor trên máy và điền các giá trị bí mật thực tế:

| Biến `.env` | Cấu hình tương ứng trong API / Compose | Yêu cầu & mặc định |
|---|---|---|
| `MSSQL_SA_PASSWORD` | Mật khẩu `sa` của SQL Server và `ConnectionStrings:DefaultConnection` | Bắt buộc; đáp ứng chính sách mật khẩu mạnh SQL Server |
| `JWT_KEY` | `Jwt:Key` | Bắt buộc; khóa ngẫu nhiên tối thiểu **32 byte UTF-8**, không dùng placeholder |
| `ADMIN_PASSWORD` | `Seed:AdminPassword` | Bắt buộc; tối thiểu 8 ký tự (hoa, thường, số, ký tự đặc biệt) |
| `Database__AutoMigrate` | `Database:AutoMigrate` | Mặc định `true` trong Compose local |
| `Database__Seed` | `Database:Seed` | Mặc định `true` trong Compose local |
| `Booking__ExpiryScanSeconds` | `Booking:ExpiryScanSeconds` | Mặc định `30` (tối thiểu `1` giây) |
| `CORS_WEB_ORIGIN` | `Cors:AllowedOrigins:0` | Mặc định `http://localhost:3000` (origin `http://localhost:5173` vẫn được giữ ở index `1`) |
| `DOCKER_PROXY_SUBNET` | Subnet của network `proxy` | Mặc định `172.30.19.0/24` |
| `DOCKER_WEB_IP` | IP tĩnh của `web` và `ForwardedHeaders:KnownProxies:0` | Mặc định `172.30.19.10` (phải nằm trong `DOCKER_PROXY_SUBNET`) |
| `VNPAY_TMN_CODE` | `Payment:VnPay:TmnCode` | Bắt buộc; mã merchant 8 ký tự chữ/số |
| `VNPAY_HASH_SECRET` | `Payment:VnPay:HashSecret` | Bắt buộc; khóa bí mật merchant hợp lệ |
| `VNPAY_PAY_URL` | `Payment:VnPay:PayUrl` | Mặc định `https://sandbox.vnpayment.vn/paymentv2/vpcpay.html` |
| `VNPAY_RETURN_URL` | `Payment:VnPay:ReturnUrl` | Mặc định `http://localhost:3000/payment/result` |

**Lưu ý khi điền `.env`:**
- Nếu mật khẩu có ký tự `$`, `#` hoặc khoảng trắng, bọc giá trị trong dấu nháy đơn (`'...'`) để tránh lỗi nội suy dotenv. Tránh ký tự `;` chưa được quote đúng trong mật khẩu SQL vì `MSSQL_SA_PASSWORD` được ghép trực tiếp vào connection string.
- Nếu nâng cấp từ `.env` cũ đang đặt `VNPAY_RETURN_URL=http://localhost:5173/payment/result`, hãy đổi sang `http://localhost:3000/payment/result` khi kiểm thử qua Nginx Docker.
- VNPay Sandbox trên Internet không thể gọi IPN trực tiếp về `localhost`; môi trường Docker local chỉ phục vụ kiểm thử Return URL và mô phỏng IPN nội bộ.

---

## 4. Khởi động, theo dõi và dừng hệ thống

### Khởi động toàn bộ stack

```powershell
# 1. Kiểm tra cú pháp docker-compose.yml và biến bắt buộc (không in secret)
docker compose config --quiet

# 2. Build image mới nhất và khởi chạy cả 3 services ở chế độ nền
docker compose up -d --build

# 3. Kiểm tra trạng thái container và healthcheck
docker compose ps

# 4. Kiểm tra nhanh endpoint liveness của API
Invoke-WebRequest -UseBasicParsing http://localhost:8080/health
```

### Địa chỉ truy cập local

- **Frontend (qua Nginx):** `http://localhost:3000`
- **Backend API trực tiếp:** `http://localhost:8080/api/movies`
- **API Liveness:** `http://localhost:8080/health`
- **Scalar API Docs (chỉ Development):** `http://localhost:8080/scalar/v1`
- **OpenAPI JSON (chỉ Development):** `http://localhost:8080/openapi/v1.json`

### Xem log

```powershell
# Xem 100 dòng log gần nhất của cả 3 services
docker compose logs --tail 100 web api sqlserver

# Theo dõi log API theo thời gian thực (Ctrl+C để thoát)
docker compose logs -f --tail 100 api
```

> Luôn rà soát và che dữ liệu nhạy cảm trước khi chia sẻ log ra ngoài.

### Dừng và khởi động lại

```powershell
# Tạm dừng container (giữ nguyên container, network và volume)
docker compose stop

# Khởi động lại container đã dừng (không rebuild)
docker compose start

# Xóa container và network nhưng GIỮ NGUYÊN volume dữ liệu SQL Server
docker compose down
```

> **Cảnh báo:** Lệnh `docker compose down -v` sẽ xóa luôn named volume `sqlserver_data` và làm **mất toàn bộ database**. Không chạy cờ `-v` trên project chính nếu bạn muốn giữ dữ liệu.

---

## 5. Quản lý Volume và Bootstrap Database sạch

### 5.1. Nguyên tắc bảo toàn volume

- Dịch vụ `sqlserver` gắn named volume `sqlserver_data` vào `/var/opt/mssql`.
- Với thư mục checkout mặc định `MovieBooking`, tên volume Docker thực tế là `moviebooking_sqlserver_data`.
- Tên volume phụ thuộc vào **Compose Project name** (mặc định lấy từ tên thư mục gốc, hoặc bị ghi đè bởi `-p` / biến `COMPOSE_PROJECT_NAME`). Đổi tên project sẽ khiến Docker tạo volume mới trống và trông như mất dữ liệu cũ.
- Trước khi áp dụng migration thay đổi cấu trúc quan trọng lên database có dữ liệu cần giữ, cần sao lưu dữ liệu trước.

### 5.2. Kiểm thử bootstrap database sạch bằng Compose Project riêng

Để kiểm tra khả năng tự động tạo database mới, chạy migration và seed dữ liệu từ đầu **mà vẫn bảo toàn tuyệt đối volume hiện có**, hãy chạy một Compose Project độc lập tên `moviebooking-bootstrap` (sử dụng volume riêng `moviebooking-bootstrap_sqlserver_data`).

Vì `docker-compose.yml` dùng `container_name`, cổng host (`1433`, `8080`, `3000`) và subnet proxy cố định, cần kiểm tra tên volume mới trước khi chạy và dừng project chính **không kèm `-v`** trước khi khởi chạy project kiểm thử:

```powershell
# Bước 1: Xác nhận volume chính đang tồn tại (moviebooking_sqlserver_data)
docker volume ls

# Bước 2: Kiểm tra tên volume của project kiểm thử trước khi khởi động
# Chỉ lấy trường tên volume từ JSON, KHÔNG in toàn bộ kết quả config vì có chứa secret
(docker compose -p moviebooking-bootstrap config --format json | ConvertFrom-Json).volumes.sqlserver_data.name
# Kết quả kỳ vọng: moviebooking-bootstrap_sqlserver_data

# Bước 3: Dừng stack chính để nhả cổng/container nhưng GIỮ NGUYÊN volume cũ (KHÔNG dùng -v)
docker compose down

# Bước 4: Khởi chạy Compose Project riêng để tạo volume sạch moviebooking-bootstrap_sqlserver_data
docker compose -p moviebooking-bootstrap up -d --build

# Bước 5: Chờ và kiểm tra healthcheck + log migrate/seed của project sạch
docker compose -p moviebooking-bootstrap ps
docker compose -p moviebooking-bootstrap logs --tail 100 api
```

Sau khi xác minh API/UI và dữ liệu seed trên database sạch (6 phim mẫu mặc định), dừng project kiểm thử bằng lệnh `down` thông thường (không dùng `-v`) để **giữ nguyên cả hai volume** sau nghiệm thu rồi khôi phục lại stack chính:

```powershell
# Bước 6: Dừng và gỡ container/network của project kiểm thử (KHÔNG dùng -v)
docker compose -p moviebooking-bootstrap down

# Bước 7: Khởi động lại stack chính (gắn lại volume cũ moviebooking_sqlserver_data)
docker compose up -d
docker compose ps

# Bước 8: Xác nhận cả hai volume vẫn được giữ nguyên
# (moviebooking_sqlserver_data và moviebooking-bootstrap_sqlserver_data)
docker volume ls
```

---

## 6. Kiểm tra Database bằng SQL Server (mssql) trong VS Code

Ngoài SSMS hoặc Azure Data Studio, developer có thể kết nối trực tiếp tới SQL Server trong Docker ngay trong VS Code bằng extension chính thức của Microsoft:

1. Mở tab **Extensions** trong VS Code (`Ctrl+Shift+X`), tìm và cài đặt **SQL Server (mssql)** (nhà phát hành *Microsoft*).
2. Mở biểu tượng **SQL Server** trên thanh sidebar → nhấn **Add Connection** (`+`).
3. Điền thông tin kết nối cho môi trường Docker local:
   - **Server name:** `127.0.0.1,1433`
   - **Authentication Type:** `SQL Login`
   - **User name:** `sa`
   - **Password:** nhập giá trị `MSSQL_SA_PASSWORD` trong file `.env` cục bộ
   - **Database name:** `CinemaBookingDb` (tùy chọn; có thể chọn sau khi kết nối)
   - **Trust Server Certificate:** `True` (cần thiết cho chứng chỉ tự ký của SQL Server trong Docker local)
   - **Profile Name:** ví dụ `MovieBooking Docker Local`
4. Nhấn **Connect**, sau đó nhấn chuột phải vào database `CinemaBookingDb` → **New Query** để kiểm tra schema và dữ liệu:

```sql
-- Kiểm tra lịch sử EF Core migrations
SELECT MigrationId, ProductVersion
FROM dbo.__EFMigrationsHistory
ORDER BY MigrationId;

-- Kiểm tra số lượng phim và đường dẫn ảnh
SELECT COUNT(*) AS TotalMovies FROM dbo.Movies;
SELECT Id, Title, Slug, PosterUrl, BannerUrl, IsShowing
FROM dbo.Movies
ORDER BY Id;

-- Kiểm tra nhanh các bảng nghiệp vụ chính
SELECT
    (SELECT COUNT(*) FROM dbo.Cinemas) AS Cinemas,
    (SELECT COUNT(*) FROM dbo.Rooms) AS Rooms,
    (SELECT COUNT(*) FROM dbo.Showtimes) AS Showtimes,
    (SELECT COUNT(*) FROM dbo.Bookings) AS Bookings;
```

> **Lưu ý bảo mật:** Tài khoản `sa` và tùy chọn `TrustServerCertificate=True` chỉ dùng cho kiểm thử local. Trên môi trường Production cần dùng tài khoản phân quyền tối thiểu và kết nối mã hóa TLS có chứng chỉ hợp lệ.

---

## 7. Xử lý lỗi thường gặp

| Hiện tượng | Nguyên nhân thường gặp & cách xử lý |
|---|---|
| Báo thiếu biến môi trường khi chạy Compose | Điền đầy đủ key bắt buộc trong `.env`; kiểm tra lại bằng `docker compose config --quiet` |
| API dừng sớm báo lỗi `Jwt:Key` | `JWT_KEY` rỗng, ngắn hơn 32 byte UTF-8 hoặc trùng giá trị placeholder cũ; sinh khóa ngẫu nhiên mới trong `.env` |
| API dừng sớm báo lỗi VNPay options validation | `VNPAY_TMN_CODE` hoặc `VNPAY_HASH_SECRET` sai định dạng hoặc dùng placeholder; cập nhật giá trị hợp lệ |
| Lỗi đã có tiến trình dùng cổng `1433`, `8080` hoặc `3000` | Kiểm tra container hoặc dịch vụ host đang chiếm cổng; dừng đúng dịch vụ xung đột, không xóa volume dữ liệu |
| `sqlserver` ở trạng thái `unhealthy` | Xem `docker compose logs sqlserver`; kiểm tra mật khẩu đáp ứng chuẩn SQL Server. Lưu ý: đổi `MSSQL_SA_PASSWORD` trong `.env` không tự đổi mật khẩu `sa` đã lưu trong volume cũ |
| `Login failed` / `api` liên tục restart | Mật khẩu `.env` không khớp mật khẩu đã khởi tạo trên volume cũ, hoặc mật khẩu chứa ký tự đặc biệt làm lệch connection string |
| Lỗi `Invalid object name` | Kiểm tra `Database__AutoMigrate=true` trong `.env` hoặc áp migration trước khi khởi chạy |
| Lỗi CORS khi gọi trực tiếp cổng `8080` | Kiểm tra `CORS_WEB_ORIGIN` khớp chính xác scheme/host/port; khi truy cập qua Nginx `http://localhost:3000/api/...`, request cùng origin nên không cần CORS |
| Nginx trả về `502 Bad Gateway` | Kiểm tra `docker compose ps` và log `api`, gọi thử `http://localhost:8080/health`. Nếu `api` vừa bị recreate độc lập, chạy `docker compose restart web` |
| Lỗi trùng subnet Docker (`Pool overlaps`) | Đổi `DOCKER_PROXY_SUBNET` sang dải không trùng VPN/WSL và cập nhật `DOCKER_WEB_IP` nằm trong subnet mới |
| Client IP hoặc scheme phía API không đúng | Kiểm tra `DOCKER_WEB_IP`, header Nginx gửi đi và `ForwardLimit = 1`; không xử lý bằng cách bật trust-all |
| Thanh toán xong quay về cổng `5173` | File `.env` cũ vẫn đặt `VNPAY_RETURN_URL` về Vite; đổi thành `http://localhost:3000/payment/result` rồi khởi động lại `api` |

---

## 8. Kết quả nghiệm thu

Trạng thái kiểm chứng trên nhánh `feature/docker-compose`, phân biệt rõ **kết quả tự động / xác nhận bằng log** với **kết quả kiểm thử thủ công**:

### 8.1. Kết quả tự động và xác nhận bằng log

| Hạng mục | Kết quả | Chi tiết xác minh |
|---|---|---|
| Hạ tầng Docker Compose | **Đạt** | 3 services `sqlserver`, `api`, `web`; `sqlserver` và `api` đạt `healthy`; Nginx phục vụ tại `http://localhost:3000` |
| Backend regression | **336/336 PASS** | Suite tự động xUnit + `WebApplicationFactory` trên SQL Server thật `CinemaBookingTest` |
| Frontend regression | **96/96 PASS** | Suite tự động gồm unit tests, Docker/Nginx config tests và movie image URL tests |
| Preflight ảnh poster/banner | **18/18 PASS** | Script kiểm tra tự động tồn tại tập tin ảnh cục bộ theo manifest |
| Volume Persistence | **10/10 PASS** | Xác minh bảo toàn dữ liệu trên `moviebooking_sqlserver_data` qua các chu kỳ dừng/khởi động lại |
| Bootstrap database sạch | **10/10 PASS** | Project `moviebooking-bootstrap` (`moviebooking-bootstrap_sqlserver_data`) tự động migrate và seed **6 phim**; dừng bằng `down` (không `-v`), giữ nguyên cả hai volume |
| Khôi phục & chuẩn hóa dữ liệu ảnh | **Đạt** | Khôi phục database ban đầu trên volume chính với **15 phim**; cập nhật an toàn **13 `PosterUrl`** và **5 `BannerUrl`** bằng SQL transaction; preview sau `COMMIT`: **0 candidates**, **1 URL ngoài manifest** được giữ nguyên |

### 8.2. Kết quả kiểm thử thủ công

| Hạng mục kiểm thử | Kết quả | Ghi chú |
|---|---|---|
| Kiểm thử giao diện (UI) | **7/7** | Kiểm thử thủ công hiển thị và điều hướng SPA trên `http://localhost:3000` |
| Authentication & Authorization | **14/14** | Kiểm thử thủ công luồng đăng nhập, JWT và phân quyền Customer/Admin |
| Booking & Payment | **18/18** | Theo xác nhận của người kiểm thử *(VNPay IPN chưa được xác minh độc lập qua log; xem mục 9)* |

---

## 9. Giới hạn còn tồn tại

Các giới hạn sau được ghi nhận rõ để ưu tiên xử lý ở giai đoạn triển khai Production và hoàn thiện CI/CD:

1. **VNPay IPN chưa được xác minh độc lập qua log:** Môi trường Docker local không thể nhận callback IPN từ Internet của VNPay Sandbox; cần xác minh độc lập trên môi trường có domain công khai và đối chiếu log thực tế khi deploy.
2. **Nginx error log có thể chứa query string thanh toán:** Dù `access_log` đã ẩn query string bằng `safe_main` (`$uri`), lõi Nginx ở mức `error_log ... warn` vẫn có thể ghi URL upstream kèm query string khi xảy ra lỗi kết nối hoặc upstream. Cần kiểm soát quyền truy cập và vòng đời log khi vận hành.
3. **Data Protection keys chưa được lưu bền vững:** Container `api` hiện chưa gắn persistent storage cho ASP.NET Core Data Protection keys; khi container bị tạo mới, các khóa tự sinh trong container sẽ thay đổi.
4. **Static upstream DNS có giới hạn khi API bị recreate độc lập:** Nginx cấu hình `proxy_pass http://api:8080` tĩnh (không gắn DNS resolver động). Nếu container `api` bị recreate độc lập và thay đổi IP ngoài luồng trigger `depends_on.restart: true` của Compose, Nginx có thể giữ IP cũ và trả lỗi `502` cho tới khi `web` được restart/reload.
5. **Database seed sạch chưa gán poster/banner mặc định:** Khi bootstrap database sạch (6 phim mẫu), dữ liệu seed mặc định chưa gắn sẵn đường dẫn ảnh poster/banner cục bộ.
6. **Chưa nghiệm thu HTTPS Production:** Stack hiện tại chỉ xác minh chạy HTTP local cho Development; chưa kiểm thử TLS termination, `UseHttpsRedirection`, `KnownProxies` Production và tài khoản DB không dùng `sa`.
7. **Chưa mô phỏng clone repository trên máy hoàn toàn mới:** Quá trình kiểm thử mới thực hiện trên máy phát triển hiện có (đã cài sẵn Docker Desktop/WSL 2 và có cache cục bộ), chưa diễn tập kịch bản clone mới hoàn toàn trên môi trường sạch.
