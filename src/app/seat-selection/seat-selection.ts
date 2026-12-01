import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { concat, exhaustMap, of, Subscription, take, takeWhile, timer } from 'rxjs';
import { hasCompleteSeatMap, seatRows, SeatRecord, SeatStatus } from '../seat-map';

interface PaymentStatusResponse {
  orderRef: string;
  status: string;
}

interface PaymentStartResponse {
  orderRef: string;
  paymentUrl: string;
  total: number;
  currency: 'HUF';
}

interface SeatActionResponse {
  transaction: { id: string };
  seats: SeatRecord[];
}

@Component({
  imports: [RouterLink],
  selector: 'app-seat-selection',
  styleUrl: './seat-selection.css',
  templateUrl: './seat-selection.html',
})
export class SeatSelection implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  private paymentStatusSubscription?: Subscription;

  readonly movieId = this.route.snapshot.queryParamMap.get('movieId');
  readonly movieTitle = this.route.snapshot.queryParamMap.get('movieTitle');
  readonly orderRef = this.route.snapshot.queryParamMap.get('orderRef');
  readonly selectedSeats = signal<ReadonlySet<string>>(new Set());
  readonly selectedSeatCount = computed(() => this.selectedSeats().size);
  readonly ticketPriceHuf = signal<number | null>(null);
  readonly selectedTotalHuf = computed(
    () => (this.ticketPriceHuf() ?? 0) * this.selectedSeatCount(),
  );
  readonly seatStatuses = signal<Record<string, SeatStatus | 'blocked'>>({});
  readonly isLoading = signal(true);
  readonly isSubmitting = signal(false);
  readonly customerEmail = signal('');
  readonly loadError = signal('');
  readonly settingsError = signal('');
  readonly actionError = signal('');
  readonly successMessage = signal('');
  readonly paymentStatusMessage = signal('');
  readonly paymentSucceeded = signal(false);
  readonly canRetryPaymentStatus = signal(false);
  readonly rows = seatRows;

  ngOnInit(): void {
    if (!this.movieId) {
      this.loadError.set('Nincs kiválasztott film. Térj vissza a filmekhez, és válassz egyet.');
      this.isLoading.set(false);
    } else {
      this.loadTicketPrice(this.movieId);
      this.loadSeats();
    }

    if (this.orderRef) {
      this.loadPaymentStatus(this.orderRef);
    }
  }

  isSelected(seat: string): boolean {
    return this.selectedSeats().has(seat);
  }

  isAvailable(seat: string): boolean {
    return this.seatStatuses()[seat] === 'available';
  }

  toggleSeat(seat: string): void {
    if (!this.isAvailable(seat) || this.isLoading() || this.isSubmitting()) {
      return;
    }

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

  submitReservation(): void {
    if (
      !this.movieId ||
      !this.ticketPriceHuf() ||
      this.selectedSeatCount() === 0 ||
      this.isLoading() ||
      this.isSubmitting()
    ) {
      return;
    }

    const seatIds = Array.from(this.selectedSeats());
    this.actionError.set('');
    this.successMessage.set('');
    this.paymentStatusSubscription?.unsubscribe();
    this.paymentStatusMessage.set('');
    this.canRetryPaymentStatus.set(false);
    this.isSubmitting.set(true);

    this.http
      .post<SeatActionResponse>('http://localhost:3000/seat-actions', {
        movieId: this.movieId,
        seatIds,
        action: 'reserve',
        channel: 'online',
        expectedTicketPriceHuf: this.ticketPriceHuf(),
      })
      .subscribe({
        next: (response) => {
          this.setSeatStatuses(response.seats);
          this.selectedSeats.set(new Set());
          this.isSubmitting.set(false);
          this.successMessage.set(`Sikeres foglalás: ${seatIds.join(', ')}. Foglalási azonosító: ${response.transaction.id}.`);
        },
        error: (error: HttpErrorResponse) => {
          this.isSubmitting.set(false);
          if (error.status === 409 && error.error?.code === 'PRICE_CHANGED' && this.movieId) {
            this.actionError.set('A jegyár megváltozott. Ellenőrizd az új összeget, majd próbáld újra.');
            this.loadTicketPrice(this.movieId);
            return;
          }
          if (error.status === 409) {
            this.actionError.set(
              'Egy vagy több választott szék időközben foglalt lett. Frissítettem a terem állapotát.',
            );
            this.loadSeats();
            return;
          }

          this.actionError.set(
            'Nem sikerült rögzíteni a választást. Ellenőrizd a kapcsolatot, majd próbáld újra.',
          );
        },
      });
  }

  updateCustomerEmail(event: Event): void {
    if (event.target instanceof HTMLInputElement) {
      this.customerEmail.set(event.target.value);
    }
  }

  isValidCustomerEmail(): boolean {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(this.customerEmail().trim());
  }

  submitPurchase(): void {
    if (
      !this.movieId ||
      !this.ticketPriceHuf() ||
      !this.isValidCustomerEmail() ||
      this.selectedSeatCount() === 0 ||
      this.isLoading() ||
      this.isSubmitting()
    ) {
      return;
    }

    this.actionError.set('');
    this.successMessage.set('');
    this.paymentStatusSubscription?.unsubscribe();
    this.paymentStatusMessage.set('');
    this.canRetryPaymentStatus.set(false);
    this.isSubmitting.set(true);
    this.http
      .post<PaymentStartResponse>('http://localhost:3000/payments', {
        movieId: this.movieId,
        seatIds: Array.from(this.selectedSeats()),
        customerEmail: this.customerEmail().trim(),
        expectedTicketPriceHuf: this.ticketPriceHuf(),
        channel: 'online',
      })
      .subscribe({
        next: (payment) => {
          window.location.assign(payment.paymentUrl);
        },
        error: (error: HttpErrorResponse) => {
          this.isSubmitting.set(false);
          if (error.status === 409 && error.error?.code === 'PRICE_CHANGED' && this.movieId) {
            this.actionError.set('A jegyár megváltozott. Ellenőrizd az új összeget, majd próbáld újra.');
            this.loadTicketPrice(this.movieId);
            return;
          }
          if (error.status === 409) {
            this.actionError.set(
              'Egy vagy több választott szék időközben foglalt lett. Frissítettem a terem állapotát.',
            );
            this.loadSeats();
            return;
          }

          const backendError =
            typeof error.error?.error === 'string' ? error.error.error : '';
          if (backendError === 'SimplePay sandbox credentials are not configured.') {
            this.actionError.set(
              'Nincs beállítva a SimplePay sandbox titkos kulcsa. Állítsd be a SIMPLEPAY_SECRET_KEY környezeti változót abban a terminálban, ahonnan az API-t indítod, majd indítsd újra az API-t.',
            );
            return;
          }

          const providerErrorCodes = Array.isArray(error.error?.providerErrorCodes)
            ? error.error.providerErrorCodes.filter(
                (code: unknown): code is string => typeof code === 'string',
              )
            : [];
          this.actionError.set(
            backendError
              ? `SimplePay hiba: ${backendError}${
                  providerErrorCodes.length > 0
                    ? ` (${providerErrorCodes.join(', ')})`
                    : ''
                }`
              : 'Nem sikerült elindítani a SimplePay demófizetést. Ellenőrizd a sandbox beállításait, majd próbáld újra.',
          );
        },
      });
  }

  formatPrice(amount: number): string {
    return new Intl.NumberFormat('hu-HU').format(amount);
  }

  private loadTicketPrice(movieId: string): void {
    this.http.get<{ ticketPriceHuf: number }>(
      `http://localhost:3000/movie-prices/${encodeURIComponent(movieId)}`,
    ).subscribe({
      next: (settings) => {
        this.ticketPriceHuf.set(settings.ticketPriceHuf);
        this.settingsError.set('');
      },
      error: () => {
        this.settingsError.set('Nem sikerült betölteni a jegyárat az API-ból.');
      },
    });
  }

  retryPaymentStatus(): void {
    if (this.orderRef) {
      this.loadPaymentStatus(this.orderRef);
    }
  }

  private loadPaymentStatus(orderRef: string): void {
    this.paymentStatusSubscription?.unsubscribe();
    this.paymentStatusSubscription = concat(of(0), timer(3000, 3000))
      .pipe(
        take(21),
        exhaustMap(() =>
          this.http.get<PaymentStatusResponse>(
            `http://localhost:3000/payments/${encodeURIComponent(orderRef)}/status`,
          ),
        ),
        takeWhile((payment) => payment.status === 'pending' || payment.status === 'starting', true),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (payment) => {
          const messages: Record<string, string> = {
            paid: 'Sikeres fizetés! A SimplePay visszaigazolta a vásárlást, a jegyeket megvásároltad.',
            pending: 'A SimplePay még feldolgozza a fizetést; a székek addig foglaltak.',
            starting: 'A fizetés indítása folyamatban van.',
            cancelled: 'A fizetés megszakadt; a székek ismét elérhetők.',
            timeout: 'A fizetés időtúllépés miatt lejárt; a székek ismét elérhetők.',
            not_authorized: 'A fizetés sikertelen volt; a székek ismét elérhetők. Próbáld újra.',
            failed: 'A fizetés indítása nem sikerült; a székek ismét elérhetők.',
            conflict: 'A fizetés sikerült, de a jegyek állapotát ellenőrizni kell az admin felületen.',
          };
          this.paymentStatusMessage.set(
            messages[payment.status] || 'A SimplePay fizetési állapota nem ismert.',
          );
          this.paymentSucceeded.set(payment.status === 'paid');
          const waiting = payment.status === 'pending' || payment.status === 'starting';
          this.canRetryPaymentStatus.set(waiting);
          if (!waiting) {
            this.loadSeats();
          }
        },
        error: () => {
          this.canRetryPaymentStatus.set(true);
          this.paymentStatusMessage.set(
            'A fizetés állapotát most nem sikerült ellenőrizni. A jegyeket ne tekintsd megvásároltnak.',
          );
        },
      });
  }

  private loadSeats(): void {
    const movieId = this.movieId;
    if (!movieId) {
      return;
    }

    this.isLoading.set(true);
    this.loadError.set('');
    this.http
      .get<SeatRecord[]>('http://localhost:3000/seats', {
        params: { movieId },
      })
      .subscribe({
        next: (seats) => {
          if (!hasCompleteSeatMap(seats, movieId)) {
            this.seatStatuses.set({});
            this.selectedSeats.set(new Set());
            this.loadError.set(
              'A háttérszerver nem adta vissza mind a 80 ülőhelyet. Állítsd le a régi szervert, majd indítsd újra: npm run api.',
            );
            this.isLoading.set(false);
            return;
          }

          this.setSeatStatuses(seats);
          this.isLoading.set(false);
        },
        error: () => {
          this.loadError.set(
            'Nem sikerült betölteni az ülőhelyeket. Ellenőrizd, hogy fut-e a JSON Server.',
          );
          this.isLoading.set(false);
        },
      });
  }

  private setSeatStatuses(seats: SeatRecord[]): void {
    const statuses: Record<string, SeatStatus | 'blocked'> = {};
    for (const seat of seats) {
      statuses[seat.seatId] = seat.blocked ? 'blocked' : seat.status;
    }
    this.seatStatuses.set(statuses);
    this.selectedSeats.update(
      (selected) =>
        new Set(Array.from(selected).filter((seatId) => statuses[seatId] === 'available')),
    );
  }
}
