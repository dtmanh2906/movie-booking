import axiosClient from './axiosClient';

export async function verifyPaymentReturn(originalSearch, options = {}) {
  // Giữ nguyên query để backend kiểm tra chữ ký và phát hiện khóa lặp.
  const response = await axiosClient.get(`/api/payments/vnpay-return${originalSearch}`, {
    signal: options.signal,
    timeout: 15000,
  });
  return response.data;
}
