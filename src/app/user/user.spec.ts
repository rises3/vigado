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
      expect(buttons).toHaveLength(1);
      expect(buttons[0].textContent?.trim()).toBe('Ülőhely foglalása');
    }
  });

  it('should send the movie action to the seat-selection page', async () => {
    const button = fixture.nativeElement.querySelector('.card button') as HTMLButtonElement;
    const router = TestBed.inject(Router);

    button.click();
    await fixture.whenStable();

    expect(router.url).toContain('/seats?movieId=movie-001');
  });

  it('should navigate back to the homepage', async () => {
    const link = fixture.nativeElement.querySelector('.home-link') as HTMLAnchorElement;
    const router = TestBed.inject(Router);

    link.click();
    await fixture.whenStable();

    expect(router.url).toBe('/homepage');
  });
});
