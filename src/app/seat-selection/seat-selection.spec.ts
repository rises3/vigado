import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SeatSelection } from './seat-selection';

describe('SeatSelection', () => {
  let fixture: ComponentFixture<SeatSelection>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SeatSelection],
      providers: [provideRouter([])],
    }).compileComponents();

    fixture = TestBed.createComponent(SeatSelection);
    fixture.detectChanges();
  });

  it('should render a screen and 80 clickable seats', () => {
    expect(fixture.nativeElement.querySelector('.cinema-screen')).toBeTruthy();
    expect(fixture.nativeElement.querySelectorAll('.seat')).toHaveLength(80);
  });

  it('should toggle a seat selection on and off', () => {
    const seat = fixture.nativeElement.querySelector('.seat') as HTMLButtonElement;

    seat.click();
    fixture.detectChanges();

    expect(seat.classList).toContain('seat-selected');
    expect(seat.getAttribute('aria-pressed')).toBe('true');

    seat.click();
    fixture.detectChanges();

    expect(seat.classList).not.toContain('seat-selected');
    expect(seat.getAttribute('aria-pressed')).toBe('false');
  });
});
