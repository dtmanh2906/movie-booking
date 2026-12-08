using CinemaBooking.Application.Exceptions;
using Microsoft.EntityFrameworkCore;

namespace CinemaBooking.Infrastructure.Persistence;

internal static class ShowtimeTransactionLock
{
    public static async Task AcquireAsync(AppDbContext db, int showtimeId, bool exclusive, CancellationToken ct)
    {
        if (db.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Khóa suất chiếu phải nằm trong transaction.");

        var resource = $"CinemaBooking:Showtime:{showtimeId}";
        var mode = exclusive ? "Exclusive" : "Shared";
        // SQL Server giữ khóa theo transaction, dùng chung giữa các API instance.
        // Lấy khóa này trước khi đọc suất và trước mọi thao tác ghi Booking/Detail.
        // Shared cho phép đặt nhiều ghế đồng thời; Exclusive chặn sửa/hủy cho đến commit/rollback.
        var results = await db.Database.SqlQuery<int>($"""
            DECLARE @result int;
            EXEC @result = sys.sp_getapplock
                @Resource = {resource}, @LockMode = {mode},
                @LockOwner = N'Transaction', @LockTimeout = 15000;
            SELECT @result AS [Value];
            """).ToListAsync(ct);
        ct.ThrowIfCancellationRequested();
        // Mã âm gồm timeout/deadlock: thoát bằng exception để transaction được rollback và nhả khóa.
        if (results.Single() < 0)
            throw new ConflictException("Suất chiếu đang được xử lý, vui lòng thử lại.");
    }
}
