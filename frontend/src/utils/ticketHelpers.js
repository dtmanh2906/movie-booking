export function groupTickets(items, now) {
  const groups = [
    ['upcoming', 'Sắp chiếu', []], ['pending', 'Chờ thanh toán', []],
    ['past', 'Đã qua', []], ['closed', 'Đã hủy hoặc hết hạn', []],
    ['unknown', 'Cần kiểm tra thông tin', []],
  ];
  for (const booking of items) {
    const start = typeof booking.startTime === 'string' && booking.startTime.trim()
      ? Date.parse(booking.startTime) : NaN;
    let group = 4;
    if (booking.status === 'Pending') group = 1;
    else if (booking.status === 'Cancelled' || booking.status === 'Expired') group = 3;
    else if (booking.status === 'Paid' && Number.isFinite(start)) group = start > now ? 0 : 2;
    groups[group][2].push(booking);
  }
  return groups;
}

export function ticketPageRecovery(data, requestedPage) {
  const totalPages = Math.max(1, Math.ceil(data.totalCount / 50));
  if (requestedPage > totalPages) return totalPages;
  if (data.items.length === 0 && data.totalCount > 0 && requestedPage > 1) return 1;
  return null;
}
