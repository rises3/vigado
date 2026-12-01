import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { routes } from '../app.routes';
import { User } from './user';

describe('User', () => {
  let component: User;
  let fixture: ComponentFixture<User>;
  let httpTesting: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [User],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter(routes)],
    }).compileComponents();

    httpTesting = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(User);
    component = fixture.componentInstance;
    fixture.detectChanges();
    httpTesting.expectOne('http://localhost:3000/movies').flush([
      {
        id: 'movie-001',
        title: 'Dűne: Második rész',
        genre: 'Sci-fi, kaland',
        durationMinutes: 166,
        releaseYear: 2024,
        posterUrl: null,
        isActive: true,
      },
      {
        id: 'movie-002',
        title: 'Oppenheimer',
        genre: 'Életrajzi dráma',
        durationMinutes: 180,
        releaseYear: 2023,
        posterUrl: null,
        isActive: true,
      },
      {
        id: 'movie-003',
        title: 'Agymanók 2',
        genre: 'Animáció, családi',
        durationMinutes: 96,
        releaseYear: 2024,
        posterUrl: null,
        isActive: true,
      },
    ]);
    await fixture.whenStable();
    fixture.detectChanges();
  });

  afterEach(() => {
    httpTesting.verify();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should render movie posters and metadata without a description disclosure', () => {
    expect(component.isLoading()).toBe(false);
    expect(component.movies()).toHaveLength(3);
    expect(fixture.nativeElement.textContent).toContain('Dűne: Második rész');
    expect(fixture.nativeElement.textContent).toContain('Sci-fi, kaland · 2024 · 166 perc');
    expect(fixture.nativeElement.querySelectorAll('.card')).toHaveLength(3);
    expect(fixture.nativeElement.querySelector('details')).toBeNull();

    const cards = fixture.nativeElement.querySelectorAll('.card') as NodeListOf<HTMLElement>;
    for (const card of cards) {
      const buttons = card.querySelectorAll('button');
      expect(buttons).toHaveLength(2);
      expect(Array.from(buttons).map((button) => button.textContent?.trim())).toEqual([
        'Foglalás',
        'Jegyvásárlás',
      ]);
    }
  });

  it('should send both movie actions to the same seat-selection page', async () => {
    const buttons = fixture.nativeElement
      .querySelector('.card')
      .querySelectorAll('button') as NodeListOf<HTMLButtonElement>;
    const router = TestBed.inject(Router);

    buttons[0].click();
    await fixture.whenStable();
    const destination = router.url;

    buttons[1].click();
    await fixture.whenStable();

    expect(destination).toContain('/seats?movieId=movie-001');
    expect(router.url).toBe(destination);
  });
});
