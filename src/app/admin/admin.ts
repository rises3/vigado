import { HttpClient } from '@angular/common/http';
import { Component, computed, inject, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { forkJoin } from 'rxjs';
import { hasCompleteSeatMap, seatRows, SeatRecord } from '../seat-map';
import { Accounts } from './accounts';
import { Logout } from '../logout';

interface Movie {
  id: string;
  title: string;
}

interface Booking {
  id: string;
  movieId: string;
  movieTitle: string | null;
  seatIds: string[];
  type: 'reserve' | 'purchase';
  status: string;
  channel: string | null;
  createdAt: string | null;
}

@Component({
  imports: [RouterLink, Accounts, Logout],
  selector: 'app-admin',
  styleUrl: './admin.css',
  templateUrl: './admin.html',
})
export class Admin implements OnInit {
  private readonly http = inject(HttpClient);
  private loadVersion = 0;

  readonly movies = signal<Movie[]>([]);
  readonly bookings = signal<Booking[]>([]);
  readonly bookingMovieSearch = signal('');
  readonly bookingStatusFilter = signal('');
  readonly bookingStatusOptions = computed(() => {
    const options = new Set(this.bookings().map((booking) => this.bookingStatus(booking.status)));
    if (this.bookingStatusFilter()) {
      options.add(this.bookingStatusFilter());
    }
    return [...options].sort((a, b) => a.localeCompare(b, 'hu'));
  });
  readonly filteredBookings = computed(() => {
    const search = this.bookingMovieSearch().trim().toLocaleLowerCase('hu');
    const status = this.bookingStatusFilter();
    return this.bookings().filter((booking) =>
      (booking.movieTitle ?? booking.movieId).toLocaleLowerCase('hu').includes(search) &&
      (!status || this.bookingStatus(booking.status) === status),
    );
  });
  readonly isLoadingBookings = signal(false);
  readonly bookingsError = signal('');
  readonly selectedMovieId = signal('');
  readonly seats = signal<Record<string, SeatRecord>>({});
  readonly ticketPriceHuf = signal<number | null>(null);
  readonly priceInput = signal('');
  readonly isLoading = signal(true);
  readonly isLoadingDetails = signal(false);
  readonly isSaving = signal(false);
  readonly isUpdatingSeat = signal(false);
  readonly errorMessage = signal('');
  readonly successMessage = signal('');
  readonly rows = seatRows;

  ngOnInit(): void {
    this.loadBookings();
    this.http.get<Movie[]>('http://localhost:3000/movies').subscribe({
      next: (movies) => {
        this.movies.set(movies);
        this.isLoading.set(false);
      },
      error: () => {
        this.errorMessage.set('Nem sikerült betölteni a filmeket. Ellenőrizd, hogy fut-e az API.');
        this.isLoading.set(false);
      },
    });
  }

  loadBookings(): void {
    if (this.isLoadingBookings()) {
      return;
    }
    this.isLoadingBookings.set(true);
    this.bookingsError.set('');
    this.http.get<Booking[]>('http://localhost:3000/admin/bookings').subscribe({
      next: (bookings) => {
        this.bookings.set(bookings);
        this.isLoadingBookings.set(false);
      },
      error: () => {
        this.bookingsError.set('Nem sikerült betölteni a foglalásokat. Ellenőrizd, hogy fut-e az API, majd próbáld újra.');
        this.isLoadingBookings.set(false);
      },
    });
  }

  bookingStatus(status: string): string {
    const labels: Record<string, string> = {
      reserved: 'Foglalt',
      issued: 'Jegy kiadva',
      sold: 'Megvásárolt',
      starting: 'Fizetés indítása',
      pending: 'Fizetés folyamatban',
      paid: 'Megvásárolt',
      cancelled: 'Fizetés megszakítva',
      timeout: 'Fizetés lejárt',
      not_authorized: 'Sikertelen fizetés',
      failed: 'Fizetésindítás sikertelen',
      conflict: 'Fizetési eltérés – ellenőrizendő',
    };
    return labels[status] ?? status;
  }

  updateBookingMovieSearch(event: Event): void {
    if (event.target instanceof HTMLInputElement) {
      this.bookingMovieSearch.set(event.target.value);
    }
  }

  updateBookingStatusFilter(event: Event): void {
    if (event.target instanceof HTMLSelectElement) {
      this.bookingStatusFilter.set(event.target.value);
    }
  }

  selectMovie(event: Event): void {
    if (!(event.target instanceof HTMLSelectElement)) {
      return;
    }

    const movieId = event.target.value;
    const version = ++this.loadVersion;
    this.selectedMovieId.set(movieId);
    this.ticketPriceHuf.set(null);
    this.priceInput.set('');
    this.seats.set({});
    this.errorMessage.set('');
    this.successMessage.set('');
    this.isLoadingDetails.set(!!movieId);
    if (!movieId) {
      return;
    }

    forkJoin({
      price: this.http.get<{ ticketPriceHuf: number }>(
        `http://localhost:3000/movie-prices/${encodeURIComponent(movieId)}`,
      ),
      seats: this.http.get<SeatRecord[]>('http://localhost:3000/seats', {
        params: { movieId },
      }),
    }).subscribe({
      next: ({ price, seats }) => {
        if (version !== this.loadVersion) {
          return;
        }
        if (!hasCompleteSeatMap(seats, movieId)) {
          this.errorMessage.set('Az API nem adta vissza mind a 80 ülőhelyet.');
        } else {
          this.ticketPriceHuf.set(price.ticketPriceHuf);
          this.priceInput.set(String(price.ticketPriceHuf));
          this.seats.set(Object.fromEntries(seats.map((seat) => [seat.seatId, seat])));
        }
        this.isLoadingDetails.set(false);
      },
      error: () => {
        if (version === this.loadVersion) {
          this.errorMessage.set('Nem sikerült betölteni a film árát és ülőhelyeit.');
          this.isLoadingDetails.set(false);
        }
      },
    });
  }

  updatePriceInput(event: Event): void {
    if (event.target instanceof HTMLInputElement) {
      this.priceInput.set(event.target.value);
    }
  }

  savePrice(): void {
    const movieId = this.selectedMovieId();
    const ticketPriceHuf = Number(this.priceInput());
    if (!movieId || this.ticketPriceHuf() === null || this.isSaving() || this.isUpdatingSeat()) {
      return;
    }
    if (!Number.isSafeInteger(ticketPriceHuf) || ticketPriceHuf < 1 || ticketPriceHuf > 1000000) {
      this.errorMessage.set('Az ár 1 és 1 000 000 Ft közötti egész szám legyen.');
      this.successMessage.set('');
      return;
    }

    this.errorMessage.set('');
    this.successMessage.set('');
    this.isSaving.set(true);
    this.http.put<{ ticketPriceHuf: number }>(
      `http://localhost:3000/movie-prices/${encodeURIComponent(movieId)}`,
      { ticketPriceHuf },
    ).subscribe({
      next: (price) => {
        this.ticketPriceHuf.set(price.ticketPriceHuf);
        this.priceInput.set(String(price.ticketPriceHuf));
        this.successMessage.set('A film jegyárának mentése sikerült.');
        this.isSaving.set(false);
      },
      error: () => {
        this.errorMessage.set('Nem sikerült elmenteni az árat. Próbáld újra.');
        this.isSaving.set(false);
      },
    });
  }

  toggleSeatBlock(seatId: string): void {
    const movieId = this.selectedMovieId();
    const seat = this.seats()[seatId];
    if (!movieId || !seat || this.isUpdatingSeat() || this.isSaving()) {
      return;
    }

    this.errorMessage.set('');
    this.successMessage.set('');
    this.isUpdatingSeat.set(true);
    this.http.post<SeatRecord>('http://localhost:3000/seat-blocks', {
      movieId,
      seatId,
      blocked: !seat.blocked,
    }).subscribe({
      next: (updatedSeat) => {
        this.seats.update((seats) => ({ ...seats, [seatId]: updatedSeat }));
        this.successMessage.set(
          updatedSeat.blocked ? `${seatId} letiltva.` : `${seatId} letiltása feloldva.`,
        );
        this.isUpdatingSeat.set(false);
      },
      error: () => {
        this.errorMessage.set('Nem sikerült módosítani a szék letiltását. Próbáld újra.');
        this.isUpdatingSeat.set(false);
      },
    });
  }

  seatLabel(seatId: string): string {
    const seat = this.seats()[seatId];
    const statuses = {
      available: 'szabad',
      reserved: 'foglalt',
      payment_pending: 'fizetés alatt',
      sold: 'eladott',
    };
    return `${seatId}: ${statuses[seat.status]}${seat.blocked ? ', letiltva' : ''}`;
  }
}
