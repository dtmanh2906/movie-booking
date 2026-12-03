import { Seat } from './Seat';

/**
 * Một hàng ghế với nhãn tên hàng ở hai đầu và danh sách ghế sắp xếp theo số ghế.
 */
export function SeatRow({ row, seats, selectedSeatIdSet, disabled, onToggleSeat }) {
  return (
    <div className="mb-seat-row" role="group" aria-label={`Hàng ${row}`}>
      <span className="mb-seat-row__label" aria-hidden="true">
        {row}
      </span>

      <div className="mb-seat-row__seats">
        {seats.map((seat) => (
          <Seat
            key={seat.id}
            seat={seat}
            isSelected={selectedSeatIdSet.has(seat.id)}
            disabled={disabled}
            onToggle={onToggleSeat}
          />
        ))}
      </div>

      <span className="mb-seat-row__label" aria-hidden="true">
        {row}
      </span>
    </div>
  );
}
