import { HttpErrorResponse } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Auth } from '../auth';

@Component({
  selector: 'app-login',
  imports: [FormsModule, RouterLink],
  templateUrl: './login.html',
  styleUrl: './login.css',
})
export class Login {
  private readonly auth = inject(Auth);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  readonly area: 'admin' | 'employee' = this.route.snapshot.data['area'];
  readonly error = signal(this.route.snapshot.queryParamMap.get('reason') === 'forbidden'
    ? 'Az adminoldalhoz adminisztrátori szerepkör szükséges.'
    : this.route.snapshot.queryParamMap.get('reason') === 'unavailable'
      ? 'Nem sikerült ellenőrizni a bejelentkezést. Ellenőrizd az API-t.'
      : '');
  readonly loading = signal(false);
  username = '';
  password = '';

  login(): void {
    if (this.loading()) return;
    if (!this.username.trim() || !this.password) {
      this.error.set('Add meg a felhasználónevet és a jelszót.');
      return;
    }
    this.error.set('');
    this.loading.set(true);
    this.auth.login(this.username.trim(), this.password, this.area).subscribe({
      next: () => {
        this.password = '';
        this.loading.set(false);
        void this.router.navigate([this.area === 'admin' ? '/admin' : '/employee']);
      },
      error: (error: HttpErrorResponse) => {
        this.loading.set(false);
        this.password = '';
        this.error.set(error.status === 401
          ? 'Hibás felhasználónév vagy jelszó, inaktív fiók, vagy nincs jogosultságod ehhez az oldalhoz.'
          : error.status === 429
            ? 'Túl sok sikertelen próbálkozás. Próbáld újra később.'
            : 'Nem sikerült bejelentkezni. Ellenőrizd, hogy fut-e az API.');
      },
    });
  }
}
