import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, ParamMap, provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { SeatSelection } from './seat-selection';

describe('SeatSelection', () => {
  let fixture: ComponentFixture<SeatSelection>;
  let httpTesting: HttpTestingController;
  let routeSnapshot: { queryParamMap: ParamMap };

  const createSeats = (
    statuses: Record<string, 'reserved' | 'payment_pending' | 'sold'> = {},
  ) =>
    Array.from({ length: 8 }, (_, rowIndex) =>
      Array.from({ length: 10 }, (_, seatIndex) => {
        const seatId = `${String.fromCharCode(65 + rowIndex)}${seatIndex + 1}`;
        return {
          movieId: 'movie-001',
          seatId,
          status: statuses[seatId] ?? 'available',
        };
      }),
    ).flat();

  const getSeatButton = (seatId: string): HTMLButtonElement =>
    fixture.nativeElement.querySelector(
      `.seat[aria-label^="${seatId[0]} sor, ${seatId.slice(1)}. szék"]`,
    ) as HTMLButtonElement;

  beforeEach(async () => {
    routeSnapshot = {
      queryParamMap: convertToParamMap({
        movieId: 'movie-001',
        movieTitle: 'Tesztfilm',
      }),
    };
    await TestBed.configureTestingModule({
      imports: [SeatSelection],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: ActivatedRoute,
          useValue: { snapshot: routeSnapshot },
        },
      ],
    }).compileComponents();

    httpTesting = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(SeatSelection);
    fixture.detectChanges();
    httpTesting.expectOne('http://localhost:3000/seats?movieId=movie-001').flush(createSeats());
    httpTesting.expectOne('http://localhost:3000/movie-prices/movie-001').flush({ ticketPriceHuf: 2500 });
    fixture.detectChanges();
  });

  afterEach(() => {
    httpTesting.verify();
  });

  it('should render a screen and 80 available seats', () => {
    expect(fixture.nativeElement.querySelector('.cinema-screen')).toBeTruthy();
    expect(fixture.nativeElement.querySelectorAll('.seat')).toHaveLength(80);
    expect(fixture.nativeElement.querySelectorAll('.seat:disabled')).toHaveLength(0);
  });

  it('should show a server setup error instead of marking missing seats as sold', () => {
    const incompleteFixture = TestBed.createComponent(SeatSelection);
    incompleteFixture.detectChanges();
    httpTesting.expectOne('http://localhost:3000/seats?movieId=movie-001').flush([]);
    httpTesting.expectOne('http://localhost:3000/movie-prices/movie-001').flush({ ticketPriceHuf: 2500 });
    incompleteFixture.detectChanges();

    expect(incompleteFixture.nativeElement.querySelectorAll('.seat')).toHaveLength(0);
    expect(incompleteFixture.nativeElement.querySelector('[role="alert"]').textContent).toContain(
      'npm run api',
    );
  });

  it('should keep reservation and purchase actions disabled until a seat is selected', () => {
    const buttons = fixture.nativeElement.querySelectorAll(
      '.seat-actions button',
    ) as NodeListOf<HTMLButtonElement>;

    expect(Array.from(buttons).map((button) => button.textContent?.trim())).toEqual([
      'Foglalás',
      'Fizetés SimplePay-jel',
    ]);
    expect(Array.from(buttons).every((button) => button.disabled)).toBe(true);
  });

  it('should toggle an available seat selection on and off', () => {
    const seat = getSeatButton('A1');

    seat.click();
    fixture.detectChanges();

    expect(seat.classList).toContain('seat-selected');
    expect(seat.getAttribute('aria-pressed')).toBe('true');

    seat.click();
    fixture.detectChanges();

    expect(seat.classList).not.toContain('seat-selected');
    expect(seat.getAttribute('aria-pressed')).toBe('false');
  });

  it('should prevent selecting a seat blocked by an administrator', () => {
    const blockedFixture = TestBed.createComponent(SeatSelection);
    blockedFixture.detectChanges();
    const seats = createSeats().map((seat) =>
      seat.seatId === 'A1' ? { ...seat, blocked: true } : seat,
    );
    httpTesting.expectOne('http://localhost:3000/seats?movieId=movie-001').flush(seats);
    httpTesting.expectOne('http://localhost:3000/movie-prices/movie-001').flush({
      ticketPriceHuf: 3200,
    });
    blockedFixture.detectChanges();

    const seat = blockedFixture.nativeElement.querySelector('.seat') as HTMLButtonElement;
    expect(seat.disabled).toBe(true);
    expect(seat.classList).toContain('seat-unavailable');
    expect(blockedFixture.nativeElement.textContent).toContain(
      `${new Intl.NumberFormat('hu-HU').format(3200)} Ft`,
    );
  });

  it('should reserve selected seats and mark them unavailable', () => {
    getSeatButton('A1').click();
    fixture.detectChanges();
    (fixture.nativeElement.querySelector('.seat-actions button') as HTMLButtonElement).click();

    const request = httpTesting.expectOne('http://localhost:3000/seat-actions');
    expect(request.request.body).toEqual({
      movieId: 'movie-001',
      seatIds: ['A1'],
      action: 'reserve',
      channel: 'online',
      expectedTicketPriceHuf: 2500,
    });
    request.flush({
      transaction: { id: 'reservation-123', action: 'reserve' },
      seats: createSeats({ A1: 'reserved' }),
    });
    fixture.detectChanges();

    const reservedSeat = getSeatButton('A1');
    expect(reservedSeat.disabled).toBe(true);
    expect(reservedSeat.classList).toContain('seat-unavailable');
    expect(reservedSeat.classList).not.toContain('seat-selected');
    const confirmation = fixture.nativeElement.querySelector('.seat-success[role="status"]');
    expect(confirmation.textContent).toContain('Sikeres foglalás: A1');
    expect(confirmation.textContent).toContain('reservation-123');
  });

  it.each([
    ['paid', 'Sikeres fizetés', true],
    ['pending', 'még feldolgozza', false],
    ['cancelled', 'megszakadt', false],
    ['not_authorized', 'fizetés sikertelen', false],
  ])('should show the correct payment confirmation for %s', (status, message, isSuccess) => {
    routeSnapshot.queryParamMap = convertToParamMap({
      movieId: 'movie-001',
      movieTitle: 'Tesztfilm',
      orderRef: 'order-123',
    });
    const returnFixture = TestBed.createComponent(SeatSelection);
    returnFixture.detectChanges();
    httpTesting.expectOne('http://localhost:3000/movie-prices/movie-001').flush({ ticketPriceHuf: 2500 });
    httpTesting.expectOne('http://localhost:3000/seats?movieId=movie-001').flush(createSeats());
    httpTesting.expectOne('http://localhost:3000/payments/order-123/status').flush({
      orderRef: 'order-123',
      status,
    });
    if (status !== 'pending') {
      httpTesting.expectOne('http://localhost:3000/seats?movieId=movie-001').flush(createSeats());
    }
    returnFixture.detectChanges();

    const confirmation = returnFixture.nativeElement.querySelector('.seat-payment-status');
    expect(confirmation.textContent).toContain(message);
    expect(confirmation.classList.contains('seat-success')).toBe(isSuccess);
  });

  it('should check a pending payment again and confirm it only after it is paid', () => {
    vi.useFakeTimers();
    try {
      routeSnapshot.queryParamMap = convertToParamMap({
        movieId: 'movie-001',
        orderRef: 'order-123',
      });
      const returnFixture = TestBed.createComponent(SeatSelection);
      returnFixture.detectChanges();
      httpTesting.expectOne('http://localhost:3000/movie-prices/movie-001').flush({ ticketPriceHuf: 2500 });
      httpTesting.expectOne('http://localhost:3000/seats?movieId=movie-001').flush(createSeats());
      httpTesting.expectOne('http://localhost:3000/payments/order-123/status').flush({
        orderRef: 'order-123',
        status: 'pending',
      });
      returnFixture.detectChanges();
      expect(returnFixture.nativeElement.querySelector('.seat-success')).toBeNull();
      expect(returnFixture.nativeElement.querySelector('.payment-status-retry')).toBeTruthy();

      vi.advanceTimersByTime(3000);
      httpTesting.expectOne('http://localhost:3000/payments/order-123/status').flush({
        orderRef: 'order-123',
        status: 'paid',
      });
      httpTesting.expectOne('http://localhost:3000/seats?movieId=movie-001').flush(
        createSeats({ A1: 'sold' }),
      );
      returnFixture.detectChanges();
      expect(returnFixture.nativeElement.querySelector('.seat-success').textContent).toContain(
        'Sikeres fizetés',
      );
      expect(returnFixture.nativeElement.querySelector('.payment-status-retry')).toBeNull();
      vi.advanceTimersByTime(6000);
      httpTesting.expectNone('http://localhost:3000/payments/order-123/status');
      returnFixture.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('should send selected seats and email to the SimplePay checkout endpoint', () => {
    const emailInput = fixture.nativeElement.querySelector(
      '.customer-email-field input',
    ) as HTMLInputElement;
    emailInput.value = 'test@example.com';
    emailInput.dispatchEvent(new Event('input'));
    getSeatButton('B1').click();
    fixture.detectChanges();
    (fixture.nativeElement.querySelectorAll('.seat-actions button')[1] as HTMLButtonElement).click();

    const request = httpTesting.expectOne('http://localhost:3000/payments');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({
      movieId: 'movie-001',
      seatIds: ['B1'],
      customerEmail: 'test@example.com',
      expectedTicketPriceHuf: 2500,
      channel: 'online',
    });
    request.flush({ error: 'SimplePay sandbox credentials are not configured.' }, {
      status: 502,
      statusText: 'Bad Gateway',
    });
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain(
      'SIMPLEPAY_SECRET_KEY',
    );
  });

  it('should show SimplePay provider error codes when checkout is rejected', () => {
    const emailInput = fixture.nativeElement.querySelector(
      '.customer-email-field input',
    ) as HTMLInputElement;
    emailInput.value = 'test@example.com';
    emailInput.dispatchEvent(new Event('input'));
    getSeatButton('B2').click();
    fixture.detectChanges();
    (fixture.nativeElement.querySelectorAll('.seat-actions button')[1] as HTMLButtonElement).click();

    httpTesting.expectOne('http://localhost:3000/payments').flush(
      { error: 'SimplePay rejected the request.', providerErrorCodes: ['INVALID_REQUEST'] },
      { status: 502, statusText: 'Bad Gateway' },
    );
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain(
      'INVALID_REQUEST',
    );
  });

  it('should refresh the price instead of starting a payment at an outdated price', () => {
    const emailInput = fixture.nativeElement.querySelector(
      '.customer-email-field input',
    ) as HTMLInputElement;
    emailInput.value = 'test@example.com';
    emailInput.dispatchEvent(new Event('input'));
    getSeatButton('B2').click();
    fixture.detectChanges();
    (fixture.nativeElement.querySelectorAll('.seat-actions button')[1] as HTMLButtonElement).click();

    httpTesting.expectOne('http://localhost:3000/payments').flush(
      { error: 'Ticket price changed.', code: 'PRICE_CHANGED' },
      { status: 409, statusText: 'Conflict' },
    );
    httpTesting.expectOne('http://localhost:3000/movie-prices/movie-001').flush({
      ticketPriceHuf: 3200,
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain(
      'jegyár megváltozott',
    );
    expect(fixture.componentInstance.ticketPriceHuf()).toBe(3200);
    expect(fixture.componentInstance.selectedSeatCount()).toBe(1);
  });
});
