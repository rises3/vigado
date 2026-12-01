import { Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';

@Component({
  imports: [RouterLink],
  selector: 'app-seat-selection',
  styleUrl: './seat-selection.css',
  templateUrl: './seat-selection.html',
})
export class SeatSelection {
  private readonly route = inject(ActivatedRoute);

  readonly movieTitle = this.route.snapshot.queryParamMap.get('movieTitle');
  readonly selectedSeats = signal<ReadonlySet<string>>(new Set());
  readonly selectedSeatCount = computed(() => this.selectedSeats().size);
  readonly rows = Array.from({ length: 8 }, (_, rowIndex) => ({
    label: String.fromCharCode(65 + rowIndex),
    seatNumbers: Array.from({ length: 10 }, (_, seatIndex) => seatIndex + 1),
  }));

  isSelected(seat: string): boolean {
    return this.selectedSeats().has(seat);
  }

  toggleSeat(seat: string): void {
    this.selectedSeats.update((currentSeats) => {
      const nextSeats = new Set(currentSeats);

      if (nextSeats.has(seat)) {
        nextSeats.delete(seat);
      } else {
        nextSeats.add(seat);
      }

      return nextSeats;
    });
  }
}
