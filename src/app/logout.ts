import { Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { Auth } from './auth';

@Component({
  selector: 'app-logout',
  template: `
    <button class="book-btn" type="button" [disabled]="loading()" (click)="logout()">Kijelentkezés</button>
    @if (error()) { <p role="alert" class="logout-error">{{ error() }}</p> }
  `,
  styles: `.logout-error { color: #ff858a; }`,
})
export class Logout {
  private readonly auth = inject(Auth);
  private readonly router = inject(Router);
  readonly loading = signal(false);
  readonly error = signal('');

  logout(): void {
    if (this.loading()) return;
    this.loading.set(true);
    this.error.set('');
    this.auth.logout().subscribe({
      next: () => {
        this.loading.set(false);
        void this.router.navigate(['/homepage']);
      },
      error: () => {
        this.loading.set(false);
        this.error.set('Nem sikerült kijelentkezni. Ellenőrizd az API-t, majd próbáld újra.');
      },
    });
  }
}
