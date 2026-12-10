# Stage 1: Build static assets bằng Node 24 Alpine
FROM node:24-alpine AS build

WORKDIR /app

# Copy manifest trước để tận dụng Docker layer cache cho bước cài đặt dependencies
COPY package.json package-lock.json ./
RUN npm ci

# Copy mã nguồn frontend (đã loại .env, node_modules, dist, tests... qua .dockerignore)
COPY . .

# Mặc định rỗng để Axios gọi đường dẫn tương đối /api/... cùng origin qua Nginx reverse proxy.
# Không truyền secret qua ARG hoặc ENV vì mọi biến VITE_* đều được nhúng công khai vào JS bundle.
ARG VITE_API_URL=""
ENV VITE_API_URL=${VITE_API_URL}

RUN npm run build

# Stage 2: Runtime chỉ chứa Nginx và static assets đã build
FROM nginx:alpine AS runtime

# Dọn webroot/config mặc định của image gốc và cấp quyền ghi cần thiết cho user nginx
RUN rm -rf /usr/share/nginx/html/* /etc/nginx/conf.d/default.conf \
    && chown -R nginx:nginx /var/cache/nginx /var/log/nginx

# Copy cấu hình Nginx (non-root, reverse proxy /api/ -> api:8080, React Router fallback)
COPY --chown=root:root nginx.conf /etc/nginx/nginx.conf

# Copy kết quả build tĩnh từ stage build (chỉ cấp quyền đọc cho user nginx)
COPY --from=build --chown=root:root /app/dist /usr/share/nginx/html

RUN chmod 644 /etc/nginx/nginx.conf \
    && chmod -R a+rX /usr/share/nginx/html

EXPOSE 80

# Chạy non-root bằng user nginx có sẵn trong nginx:alpine.
# Vẫn giữ nguyên cổng 80 theo hợp đồng Compose (127.0.0.1:3000:80) nhờ Docker Engine >= 20.10
# bật mặc định net.ipv4.ip_unprivileged_port_start=0 trong network namespace của container.
USER nginx

ENTRYPOINT []
CMD ["nginx", "-g", "daemon off;"]
