import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// https://vite.dev/config/
export default defineConfig({
  // Dùng gốc '/' để đường dẫn /assets/* luôn hợp lệ khi refresh các route lồng nhau như /bookings/:id, /payment/result
  base: '/',
  plugins: [react()],
  server: {
    port: 5173,
    // Không tự nhảy sang cổng khác để tránh lệch cấu hình CORS ở Backend
    strictPort: true,
    // Dự phòng khi chạy npm run dev (5173) với VITE_API_URL rỗng:
    // proxy /api về API local theo tài liệu (5080). Nếu dùng API Docker (8080) hoặc launch profile (5076), đặt VITE_API_URL trong .env.
    proxy: {
      '/api': {
        target: 'http://localhost:5080',
        changeOrigin: true,
      },
    },
  },
});
