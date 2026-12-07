using System.Globalization;
using System.Security.Cryptography;
using CinemaBooking.Application.Exceptions;
using CinemaBooking.Application.Payments;
using CinemaBooking.Domain.Entities;
using CinemaBooking.Domain.Enums;
using CinemaBooking.Infrastructure.Persistence;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;

namespace CinemaBooking.Infrastructure.Services;

public class PaymentService(AppDbContext db, IPaymentGateway gateway, TimeProvider clock) : IPaymentService
{
    private const string PendingIndex = "UX_Payments_Booking_Pending";
    private const string TxnRefIndex = "IX_Payments_TxnRef";

    public async Task<PaymentLinkDto> CreateAsync(
        int bookingId, int userId, string clientIp, CancellationToken ct = default)
    {
        for (var attempt = 0; attempt < 3; attempt++)
        {
            var booking = await GetPayableBookingAsync(bookingId, userId, ct);
            var payment = await db.Payments.AsNoTracking().SingleOrDefaultAsync(p =>
                p.BookingId == bookingId && p.PaymentStatus == PaymentStatus.Pending, ct);

            if (payment is null)
            {
                var now = clock.GetUtcNow().UtcDateTime;
                payment = new Payment
                {
                    BookingId = booking.Id,
                    PaymentMethod = gateway.Name,
                    TxnRef = booking.BookingCode + now.ToString("yyyyMMddHHmmss", CultureInfo.InvariantCulture)
                        + Convert.ToHexString(RandomNumberGenerator.GetBytes(12)),
                    Amount = booking.TotalAmount,
                    PaymentStatus = PaymentStatus.Pending,
                    CreatedAt = now
                };

                // Kiểm tra dữ liệu gateway trước INSERT, tránh lưu giao dịch không tạo được URL.
                CreateLink(payment, booking, clientIp);
                db.Payments.Add(payment);
                try
                {
                    await db.SaveChangesAsync(ct);
                }
                catch (DbUpdateException ex) when (IsUniqueViolation(ex, PendingIndex))
                {
                    // INSERT đơn lẻ đã rollback. Bỏ entity lỗi trước khi đọc payment của request thắng.
                    db.Entry(payment).State = EntityState.Detached;
                    payment = await db.Payments.AsNoTracking().SingleOrDefaultAsync(p =>
                        p.BookingId == bookingId && p.PaymentStatus == PaymentStatus.Pending, ct);
                    if (payment is null) continue;
                }
                catch (DbUpdateException ex) when (IsUniqueViolation(ex, TxnRefIndex))
                {
                    db.Entry(payment).State = EntityState.Detached;
                    continue; // Trùng TxnRef thực sự: sinh mã mới, tối đa ba lần.
                }
            }

            // Idempotency: giữ Amount/TxnRef/CreatedAt; đọc lại đơn sau INSERT hoặc chờ request thắng.
            booking = await GetPayableBookingAsync(bookingId, userId, ct);
            return CreateLink(payment, booking, clientIp);
        }

        throw new ConflictException("Chưa thể tạo giao dịch thanh toán, vui lòng thử lại.");
    }

    private async Task<Booking> GetPayableBookingAsync(int bookingId, int userId, CancellationToken ct)
    {
        // Quyền sở hữu luôn lấy từ sub của JWT đã xác thực, lọc ngay trong SQL.
        var booking = await db.Bookings.AsNoTracking()
            .SingleOrDefaultAsync(b => b.Id == bookingId && b.UserId == userId, ct)
            ?? throw new NotFoundException("Không tìm thấy đơn đặt vé.");
        if (booking.Status != BookingStatus.Pending
            || booking.ExpiresAt <= clock.GetUtcNow().UtcDateTime.AddSeconds(60))
            throw new ConflictException("Đơn phải đang Pending và còn hơn 60 giây để thanh toán.");
        return booking;
    }

    private PaymentLinkDto CreateLink(Payment payment, Booking booking, string clientIp)
    {
        try
        {
            var url = gateway.CreatePaymentUrl(new PaymentRequest(payment.TxnRef, payment.Amount,
                booking.BookingCode, clientIp, payment.CreatedAt, booking.ExpiresAt));
            return new PaymentLinkDto(url, payment.TxnRef, booking.ExpiresAt);
        }
        catch (ArgumentException)
        {
            throw new ConflictException("Dữ liệu giao dịch không phù hợp để tạo URL thanh toán.");
        }
    }

    private static bool IsUniqueViolation(DbUpdateException exception, string index)
        => exception.InnerException is SqlException sql && sql.Errors.Cast<SqlError>().Any(error =>
            error.Number is 2601 or 2627 && error.Message.Contains($"'{index}'", StringComparison.Ordinal));
}
