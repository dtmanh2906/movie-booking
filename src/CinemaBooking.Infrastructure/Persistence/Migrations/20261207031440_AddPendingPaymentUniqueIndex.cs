using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace CinemaBooking.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddPendingPaymentUniqueIndex : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // Dừng trước khi tạo index nếu dữ liệu cũ bị trùng; không tự xóa lịch sử thanh toán.
            migrationBuilder.Sql("""
                IF EXISTS (
                    SELECT [BookingId] FROM [Payments]
                    WHERE [PaymentStatus] = 'Pending'
                    GROUP BY [BookingId] HAVING COUNT(*) > 1
                )
                    THROW 51000, 'Cannot create UX_Payments_Booking_Pending: duplicate Pending payments exist. Review data before retrying migration.', 1;
                """);

            migrationBuilder.CreateIndex(
                name: "UX_Payments_Booking_Pending",
                table: "Payments",
                column: "BookingId",
                unique: true,
                filter: "[PaymentStatus] = 'Pending'");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "UX_Payments_Booking_Pending",
                table: "Payments");
        }
    }
}
