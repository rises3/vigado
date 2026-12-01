import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Employee } from './employee';

describe('Employee cashier', () => {
  let fixture: ComponentFixture<Employee>;
  let http: HttpTestingController;

  const seats = (movieId: string) => Array.from({ length: 8 }, (_, row) =>
    Array.from({ length: 10 }, (_, index) => ({
      movieId,
      seatId: `${String.fromCharCode(65 + row)}${index + 1}`,
      status: row === 0 && index === 1 ? 'reserved' : 'available',
      blocked: row === 0 && index === 2,
    })),
  ).flat();

  function chooseMovie(id: string) {
    const select = fixture.nativeElement.querySelector('.cashier-field select') as HTMLSelectElement;
    select.value = id;
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
  }

  function flushDetails(id: string, reservations: object[] = []) {
    http.expectOne(`http://localhost:3000/seats?movieId=${id}`).flush(seats(id));
    http.expectOne(`http://localhost:3000/movie-prices/${id}`).flush({ ticketPriceHuf: 2500 });
    http.expectOne(`http://localhost:3000/employee/reservations?movieId=${id}`).flush(reservations);
    fixture.detectChanges();
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Employee],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    fixture = TestBed.createComponent(Employee);
    http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    http.expectOne('http://localhost:3000/movies').flush([
      { id: 'm1', title: 'Első film', isActive: true },
      { id: 'm2', title: 'Második film', isActive: true },
      { id: 'm3', title: 'Inaktív film', isActive: false },
    ]);
    fixture.detectChanges();
  });

  afterEach(() => http.verify());

  it('reserves seats at the current price and reloads the shared state', () => {
    chooseMovie('m1');
    flushDetails('m1');
    const available = fixture.nativeElement.querySelector('button[aria-label="A1: szabad"]') as HTMLButtonElement;
    expect((fixture.nativeElement.querySelector('button[aria-label="A2: nem választható"]') as HTMLButtonElement).disabled).toBe(true);
    expect((fixture.nativeElement.querySelector('button[aria-label="A3: nem választható"]') as HTMLButtonElement).disabled).toBe(true);
    available.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(new Intl.NumberFormat('hu-HU').format(2500));
    (fixture.nativeElement.querySelector('.seat-actions button') as HTMLButtonElement).click();
    const request = http.expectOne('http://localhost:3000/employee/seat-actions');
    expect(request.request.body).toEqual({ movieId: 'm1', seatIds: ['A1'], action: 'reserve', expectedTicketPriceHuf: 2500 });
    request.flush({ transaction: { id: 'booking-123', total: 2500 } });
    flushDetails('m1');
    expect(fixture.nativeElement.textContent).toContain('booking-123');
  });

  it('issues a complete reservation at its stored price', () => {
    chooseMovie('m1');
    flushDetails('m1', [{ id: 'booking-1', seatIds: ['A2', 'B1'], ticketPriceHuf: 1900, total: 3800, priceLocked: true }]);
    const select = fixture.nativeElement.querySelector('.reservation-section select') as HTMLSelectElement;
    select.value = 'booking-1';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.reservation-section').textContent).toContain('foglaláskori ár');
    expect(fixture.nativeElement.querySelector('.reservation-section').textContent).toContain(new Intl.NumberFormat('hu-HU').format(3800));
    (fixture.nativeElement.querySelector('.reservation-section button') as HTMLButtonElement).click();
    const request = http.expectOne('http://localhost:3000/employee/reservations/booking-1/issue');
    expect(request.request.body).toEqual({ expectedTicketPriceHuf: 1900 });
    request.flush({ transaction: { id: 'sale-1', total: 3800 } });
    flushDetails('m1');
    expect(fixture.nativeElement.textContent).toContain('sale-1');
  });

  it('refreshes after a price conflict and ignores an older movie response', () => {
    chooseMovie('m1');
    chooseMovie('m2');
    flushDetails('m2');
    flushDetails('m1');
    (fixture.nativeElement.querySelector('button[aria-label="A1: szabad"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    (fixture.nativeElement.querySelectorAll('.seat-actions button')[1] as HTMLButtonElement).click();
    const request = http.expectOne('http://localhost:3000/employee/seat-actions');
    expect(request.request.body).toEqual({ movieId: 'm2', seatIds: ['A1'], action: 'purchase', expectedTicketPriceHuf: 2500 });
    request.flush({ code: 'PRICE_CHANGED' }, { status: 409, statusText: 'Conflict' });
    flushDetails('m2');
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('ár megváltozott');
    expect(fixture.componentInstance.selectedSeats().size).toBe(0);
  });
});
