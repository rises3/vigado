export type SeatStatus = 'available' | 'reserved' | 'payment_pending' | 'sold';

export interface SeatRecord {
  movieId: string;
  seatId: string;
  status: SeatStatus;
  blocked?: boolean;
}

export const seatRows = Array.from({ length: 8 }, (_, rowIndex) => ({
  label: String.fromCharCode(65 + rowIndex),
  seatNumbers: Array.from({ length: 10 }, (_, seatIndex) => seatIndex + 1),
}));

export function hasCompleteSeatMap(seats: SeatRecord[], movieId: string): boolean {
  if (!Array.isArray(seats)) {
    return false;
  }
  const seatIds = new Set(seats.map((seat) => seat.seatId));
  return (
    seats.length === 80 &&
    seatIds.size === 80 &&
    seatRows.every((row) =>
      row.seatNumbers.every((seatNumber) => seatIds.has(`${row.label}${seatNumber}`)),
    ) &&
    seats.every(
      (seat) =>
        seat.movieId === movieId &&
        ['available', 'reserved', 'payment_pending', 'sold'].includes(seat.status) &&
        (seat.blocked === undefined || typeof seat.blocked === 'boolean'),
    )
  );
}
