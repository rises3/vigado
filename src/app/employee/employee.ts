import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Component, computed, inject, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { forkJoin } from 'rxjs';
import { Logout } from '../logout';
import { hasCompleteSeatMap, seatRows, SeatRecord } from '../seat-map';

interface Movie {
  id: string;
  title: string;
  isActive?: boolean;
}

interface Reservation {
  id: string;
  seatIds: string[];
  ticketPriceHuf: number;
  total: number;
  priceLocked: boolean;
}

interface ActionResponse {
  transaction: { id: string; total: number };
}

@Component({
  imports: [RouterLink, Logout],
  selector: 'app-employee',
  styleUrls: ['./employee.css', '../seat-selection/seat-selection.css'],
  templateUrl: './employee.html',
})
export class Employee implements OnInit {
  private readonly http = inject(HttpClient);
  private loadVersion = 0;
  readonly rows = seatRows;
  readonly movies = signal<Movie[]>([]);
  readonly selectedMovieId = signal('');
  readonly seats = signal<Record<string, SeatRecord>>({});
  readonly selectedSeats = signal<ReadonlySet<string>>(new Set());
  readonly selectedSeatLabel = computed(() => [...this.selectedSeats()].join(', ') || 'nincs');
  readonly ticketPriceHuf = signal<number | null>(null);
  readonly reservations = signal<Reservation[]>([]);
  readonly selectedReservationId = signal('');
  readonly selectedReservation = computed(() =>
    this.reservations().find((reservation) => reservation.id === this.selectedReservationId()),
  );
  readonly total = computed(() => (this.ticketPriceHuf() ?? 0) * this.selectedSeats().size);
  readonly loadingMovies = signal(true);
  readonly loadingDetails = signal(false);
  readonly submitting = signal(false);
  readonly moviesError = signal('');
  readonly detailsError = signal('');
  readonly actionError = signal('');
  readonly success = signal('');

  ngOnInit(): void {
    this.loadMovies();
  }

  loadMovies(): void {
    this.loadingMovies.set(true);
    this.moviesError.set('');
    this.http.get<Movie[]>('http://localhost:3000/movies').subscribe({
      next: (movies) => {
        this.movies.set(movies.filter((movie) => movie.isActive !== false));
        this.loadingMovies.set(false);
      },
      error: () => {
        this.moviesError.set('Nem sikerült betölteni a filmeket. Ellenőrizd az API-t.');
        this.loadingMovies.set(false);
      },
    });
  }

  selectMovie(event: Event): void {
    if (!(event.target instanceof HTMLSelectElement) || this.submitting()) return;
    this.selectedMovieId.set(event.target.value);
    this.actionError.set('');
    this.success.set('');
    this.loadDetails();
  }

  loadDetails(): void {
    const movieId = this.selectedMovieId();
    const version = ++this.loadVersion;
    this.seats.set({});
    this.selectedSeats.set(new Set());
    this.reservations.set([]);
    this.selectedReservationId.set('');
    this.ticketPriceHuf.set(null);
    this.detailsError.set('');
    this.loadingDetails.set(!!movieId);
    if (!movieId) return;

    forkJoin({
      seats: this.http.get<SeatRecord[]>('http://localhost:3000/seats', { params: { movieId } }),
      price: this.http.get<{ ticketPriceHuf: number }>(`http://localhost:3000/movie-prices/${encodeURIComponent(movieId)}`),
      reservations: this.http.get<Reservation[]>('http://localhost:3000/employee/reservations', { params: { movieId } }),
    }).subscribe({
      next: ({ seats, price, reservations }) => {
        if (version !== this.loadVersion) return;
        if (!hasCompleteSeatMap(seats, movieId)) {
          this.detailsError.set('Az API nem adta vissza mind a 80 ülőhelyet.');
        } else {
          this.seats.set(Object.fromEntries(seats.map((seat) => [seat.seatId, seat])));
          this.ticketPriceHuf.set(price.ticketPriceHuf);
          this.reservations.set(reservations);
        }
        this.loadingDetails.set(false);
      },
      error: (error: HttpErrorResponse) => {
        if (version !== this.loadVersion) return;
        this.detailsError.set(error.status === 401
          ? 'A bejelentkezés lejárt. Jelentkezz be újra.'
          : 'Nem sikerült betölteni a székeket, árat és foglalásokat. Próbáld újra.');
        this.loadingDetails.set(false);
      },
    });
  }

  isAvailable(seatId: string): boolean {
    const seat = this.seats()[seatId];
    return !!seat && seat.status === 'available' && !seat.blocked;
  }

  toggleSeat(seatId: string): void {
    if (!this.isAvailable(seatId) || this.submitting() || this.loadingDetails()) return;
    this.selectedSeats.update((selected) => {
      const next = new Set(selected);
      if (next.has(seatId)) next.delete(seatId);
      else next.add(seatId);
      return next;
    });
  }

  selectReservation(event: Event): void {
    if (event.target instanceof HTMLSelectElement) {
      this.selectedReservationId.set(event.target.value);
    }
  }

  submit(action: 'reserve' | 'purchase'): void {
    const movieId = this.selectedMovieId();
    const price = this.ticketPriceHuf();
    const seatIds = [...this.selectedSeats()];
    if (!movieId || !price || !seatIds.length || this.submitting() || this.loadingDetails()) return;
    this.actionError.set('');
    this.success.set('');
    this.submitting.set(true);
    this.http.post<ActionResponse>('http://localhost:3000/employee/seat-actions', {
      movieId, seatIds, action, expectedTicketPriceHuf: price,
    }).subscribe({
      next: (response) => {
        this.submitting.set(false);
        this.success.set(`${action === 'reserve' ? 'Foglalás rögzítve' : 'Jegyeladás rögzítve'}. Azonosító: ${response.transaction.id}. Végösszeg: ${this.formatPrice(response.transaction.total)} Ft.`);
        this.loadDetails();
      },
      error: (error: HttpErrorResponse) => this.handleActionError(error),
    });
  }

  issue(): void {
    const reservation = this.selectedReservation();
    if (!reservation || this.submitting() || this.loadingDetails()) return;
    this.actionError.set('');
    this.success.set('');
    this.submitting.set(true);
    this.http.post<ActionResponse>(
      `http://localhost:3000/employee/reservations/${encodeURIComponent(reservation.id)}/issue`,
      { expectedTicketPriceHuf: reservation.ticketPriceHuf },
    ).subscribe({
      next: (response) => {
        this.submitting.set(false);
        this.success.set(`A foglalás minden jegye kiadva. Eladás azonosítója: ${response.transaction.id}. Végösszeg: ${this.formatPrice(response.transaction.total)} Ft.`);
        this.loadDetails();
      },
      error: (error: HttpErrorResponse) => this.handleActionError(error),
    });
  }

  formatPrice(amount: number): string {
    return new Intl.NumberFormat('hu-HU').format(amount);
  }

  private handleActionError(error: HttpErrorResponse): void {
    this.submitting.set(false);
    if (error.status === 409) {
      this.actionError.set(error.error?.code === 'PRICE_CHANGED'
        ? 'Az ár megváltozott. Ellenőrizd a friss árat, majd próbáld újra.'
        : 'A székek vagy a foglalás állapota megváltozott, illetve nem ellenőrizhető. Az adatokat frissítettük.');
      this.loadDetails();
    } else {
      this.actionError.set(error.status === 401
        ? 'A bejelentkezés lejárt. Jelentkezz be újra.'
        : 'Nem sikerült visszaigazolni a műveletet. Újrapróbálás előtt frissítsd és ellenőrizd az adatokat.');
    }
  }
}
