import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Admin } from './admin';

describe('Admin', () => {
  let fixture: ComponentFixture<Admin>;
  let httpTesting: HttpTestingController;

  const createSeats = (movieId: string) =>
    Array.from({ length: 8 }, (_, row) =>
      Array.from({ length: 10 }, (_, index) => ({
        movieId,
        seatId: `${String.fromCharCode(65 + row)}${index + 1}`,
        status: row === 0 && index === 0 ? 'reserved' : 'available',
      })),
    ).flat();

  const selectMovie = (movieId: string) => {
    const select = fixture.nativeElement.querySelector('select') as HTMLSelectElement;
    select.value = movieId;
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
  };

  const loadMovie = (movieId: string, price = 2500) => {
    httpTesting.expectOne(`http://localhost:3000/movie-prices/${movieId}`).flush({
      ticketPriceHuf: price,
    });
    httpTesting.expectOne(`http://localhost:3000/seats?movieId=${movieId}`).flush(
      createSeats(movieId),
    );
    fixture.detectChanges();
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Admin],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    httpTesting = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(Admin);
    fixture.detectChanges();
    httpTesting.expectOne('http://localhost:3000/movies').flush([
      { id: 'movie-001', title: 'Első film' },
      { id: 'movie-002', title: 'Második film' },
    ]);
    httpTesting.expectOne('http://localhost:3000/admin/bookings').flush([]);
    httpTesting.expectOne('http://localhost:3000/admin/accounts').flush([]);
    fixture.detectChanges();
  });

  afterEach(() => {
    httpTesting.verify();
  });

  it('shows bookings and payment statuses in the compact list', () => {
    (fixture.nativeElement.querySelector('.bookings-panel button') as HTMLButtonElement).click();
    httpTesting.expectOne('http://localhost:3000/admin/bookings').flush([
      { id: 'booking-1', movieId: 'movie-001', movieTitle: 'Első film', seatIds: ['A1', 'A2'],
        type: 'reserve', status: 'reserved', channel: 'online', createdAt: '2026-01-01T10:00:00Z' },
      { id: 'payment-1', movieId: 'movie-002', movieTitle: 'Második film', seatIds: ['B1'],
        type: 'purchase', status: 'paid', channel: null, createdAt: '2026-01-02T10:00:00Z' },
      { id: 'payment-2', movieId: 'movie-002', movieTitle: 'Második film', seatIds: ['B2'],
        type: 'purchase', status: 'pending', channel: null, createdAt: null },
    ]);
    fixture.detectChanges();
    const rows = fixture.nativeElement.querySelectorAll('.bookings-table tbody tr') as NodeListOf<HTMLTableRowElement>;
    expect(rows.length).toBe(3);
    expect(rows[0].textContent).toContain('booking-1');
    expect(rows[0].textContent).toContain('Első film');
    expect(rows[0].textContent).toContain('A1, A2');
    expect(rows[0].textContent).toContain('Foglalás: Foglalt');
    expect(rows[1].textContent).toContain('Vásárlás: Megvásárolt');
    expect(rows[2].textContent).toContain('Fizetés folyamatban');
    expect(fixture.nativeElement.querySelectorAll('.bookings-table th').length).toBe(4);
  });

  it('shows a loading error and allows retrying the booking list', () => {
    (fixture.nativeElement.querySelector('.bookings-panel button') as HTMLButtonElement).click();
    httpTesting.expectOne('http://localhost:3000/admin/bookings').flush(
      {}, { status: 500, statusText: 'Server Error' },
    );
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.bookings-panel [role="alert"]').textContent)
      .toContain('Nem sikerült betölteni');
    (fixture.nativeElement.querySelector('.bookings-panel button') as HTMLButtonElement).click();
    httpTesting.expectOne('http://localhost:3000/admin/bookings').flush([]);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.bookings-panel').textContent).toContain('Nincs rögzített');
  });

  it('filters by film and status together, including both sold and paid bookings', () => {
    (fixture.nativeElement.querySelector('.bookings-panel button') as HTMLButtonElement).click();
    httpTesting.expectOne('http://localhost:3000/admin/bookings').flush([
      { id: '1', movieId: 'movie-001', movieTitle: 'Első film', seatIds: ['A1'], type: 'purchase', status: 'paid' },
      { id: '2', movieId: 'movie-001', movieTitle: 'Első film', seatIds: ['A2'], type: 'purchase', status: 'sold' },
      { id: '3', movieId: 'movie-001', movieTitle: 'Első film', seatIds: ['A3'], type: 'reserve', status: 'reserved' },
      { id: '4', movieId: 'movie-002', movieTitle: 'Második film', seatIds: ['B1'], type: 'purchase', status: 'paid' },
    ]);
    fixture.detectChanges();

    const search = fixture.nativeElement.querySelector('.booking-filters input') as HTMLInputElement;
    const status = fixture.nativeElement.querySelector('.booking-filters select') as HTMLSelectElement;
    search.value = '  ELSŐ  ';
    search.dispatchEvent(new Event('input'));
    status.value = 'Megvásárolt';
    status.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    let rows = fixture.nativeElement.querySelectorAll('.bookings-table tbody tr') as NodeListOf<HTMLTableRowElement>;
    expect(rows.length).toBe(2);
    expect(rows[0].textContent).toContain('A1');
    expect(rows[1].textContent).toContain('A2');

    search.value = 'nem létező';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.bookings-panel').textContent).toContain('Nincs a keresésnek megfelelő');

    search.value = '';
    search.dispatchEvent(new Event('input'));
    status.value = '';
    status.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    rows = fixture.nativeElement.querySelectorAll('.bookings-table tbody tr');
    expect(rows.length).toBe(4);
  });

  it('keeps the active status filter when refreshing changes the available statuses', () => {
    const refresh = fixture.nativeElement.querySelector('.bookings-panel button') as HTMLButtonElement;
    refresh.click();
    httpTesting.expectOne('http://localhost:3000/admin/bookings').flush([
      { id: '1', movieId: 'movie-001', movieTitle: 'Első film', seatIds: ['A1'], type: 'purchase', status: 'pending' },
    ]);
    fixture.detectChanges();
    const status = fixture.nativeElement.querySelector('.booking-filters select') as HTMLSelectElement;
    status.value = 'Fizetés folyamatban';
    status.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    refresh.click();
    httpTesting.expectOne('http://localhost:3000/admin/bookings').flush([
      { id: '1', movieId: 'movie-001', movieTitle: 'Első film', seatIds: ['A1'], type: 'purchase', status: 'paid' },
    ]);
    fixture.detectChanges();
    expect(status.value).toBe('Fizetés folyamatban');
    expect(fixture.nativeElement.querySelector('.bookings-panel').textContent).toContain('Nincs a keresésnek megfelelő');
    status.value = '';
    status.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.bookings-table tbody').textContent).toContain('Megvásárolt');
  });

  it('should save the price only for the selected movie', () => {
    selectMovie('movie-002');
    loadMovie('movie-002', 2700);
    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    expect(input.value).toBe('2700');
    input.value = '3200';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    (fixture.nativeElement.querySelector('.admin-section .book-btn') as HTMLButtonElement).click();

    const request = httpTesting.expectOne('http://localhost:3000/movie-prices/movie-002');
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toEqual({ ticketPriceHuf: 3200 });
    request.flush({ ticketPriceHuf: 3200 });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="status"]').textContent).toContain(
      'mentése sikerült',
    );
  });

  it('should block and unblock a reserved seat without changing its status', () => {
    selectMovie('movie-001');
    loadMovie('movie-001');
    const seat = fixture.nativeElement.querySelector('.admin-seat') as HTMLButtonElement;
    seat.click();
    const request = httpTesting.expectOne('http://localhost:3000/seat-blocks');
    expect(request.request.body).toEqual({ movieId: 'movie-001', seatId: 'A1', blocked: true });
    request.flush({ movieId: 'movie-001', seatId: 'A1', status: 'reserved', blocked: true });
    fixture.detectChanges();
    expect(seat.getAttribute('aria-pressed')).toBe('true');
    expect(seat.getAttribute('aria-label')).toContain('foglalt');

    seat.click();
    const unblock = httpTesting.expectOne('http://localhost:3000/seat-blocks');
    expect(unblock.request.body.blocked).toBe(false);
    unblock.flush({ movieId: 'movie-001', seatId: 'A1', status: 'reserved', blocked: false });
    fixture.detectChanges();
    expect(seat.getAttribute('aria-pressed')).toBe('false');
    expect(seat.getAttribute('aria-label')).toContain('foglalt');
  });

  it('should ignore a late response from a previously selected movie', () => {
    selectMovie('movie-001');
    selectMovie('movie-002');
    loadMovie('movie-002', 3200);
    loadMovie('movie-001', 2500);
    expect((fixture.nativeElement.querySelector('input') as HTMLInputElement).value).toBe('3200');
  });
});
