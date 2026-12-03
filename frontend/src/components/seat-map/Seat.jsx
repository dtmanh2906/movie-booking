import { buildSeatAriaLabel, formatSeatCode } from '../../utils/seatHelpers';

function SelectedCheckIcon() {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

function HeldClockIcon() {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

function SoldCrossIcon() {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}

/**
 * Một ghế trên sơ đồ phòng chiếu.
 * Luôn là thẻ <button type="button"> hỗ trợ điều hướng bàn phím, aria-label và aria-pressed.
 */
export function Seat({ seat, isSelected, disabled = false, onToggle }) {
  const isAvailable = seat.status === 'Available';
  const isHeld = seat.status === 'Held';
  const isSold = seat.status === 'Sold';
  const isDisabled = !isAvailable || disabled;

  const typeClass =
    seat.type === 'VIP'
      ? 'mb-seat--vip'
      : seat.type === 'Couple'
        ? 'mb-seat--couple'
        : 'mb-seat--standard';

  let stateClass = 'mb-seat--available';
  if (isSold) {
    stateClass = 'mb-seat--sold';
  } else if (isHeld) {
    stateClass = 'mb-seat--held';
  } else if (isSelected) {
    stateClass = 'mb-seat--selected';
  }

  const seatCode = formatSeatCode(seat);

  return (
    <button
      type="button"
      className={`mb-seat ${typeClass} ${stateClass}`}
      disabled={isDisabled}
      aria-label={buildSeatAriaLabel(seat, isSelected)}
      aria-pressed={isAvailable ? isSelected : undefined}
      onClick={() => {
        if (isAvailable && !disabled) {
          onToggle(seat);
        }
      }}
    >
      <span className="mb-seat__number">{seat.number}</span>

      <span className="mb-seat__marker" aria-hidden="true">
        {isSelected && isAvailable ? (
          <SelectedCheckIcon />
        ) : isHeld ? (
          <HeldClockIcon />
        ) : isSold ? (
          <SoldCrossIcon />
        ) : seat.type === 'VIP' ? (
          <span className="mb-seat__tag">V</span>
        ) : seat.type === 'Couple' ? (
          <span className="mb-seat__tag">Đôi</span>
        ) : null}
      </span>

      <span className="sr-only">{seatCode}</span>
    </button>
  );
}
