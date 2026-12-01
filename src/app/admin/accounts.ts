import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Component, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';

type AccountRole = 'admin' | 'cashier';

interface Account {
  id: string;
  name: string;
  username: string;
  role: AccountRole;
  active: boolean;
}

@Component({
  selector: 'app-accounts',
  imports: [FormsModule],
  templateUrl: './accounts.html',
  styleUrl: './accounts.css',
})
export class Accounts implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly apiUrl = 'http://localhost:3000/admin/accounts';

  readonly accounts = signal<Account[]>([]);
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly loadError = signal('');
  readonly error = signal('');
  readonly success = signal('');
  readonly editingId = signal<string | null>(null);
  readonly passwordAccount = signal<Account | null>(null);

  name = '';
  username = '';
  role: AccountRole = 'cashier';
  password = '';

  ngOnInit(): void {
    this.loadAccounts();
  }

  loadAccounts(): void {
    if (this.loading() || this.saving()) {
      return;
    }
    this.loading.set(true);
    this.loadError.set('');
    this.http.get<Account[]>(this.apiUrl).subscribe({
      next: (accounts) => {
        this.accounts.set(accounts);
        this.loading.set(false);
      },
      error: () => {
        this.loadError.set('Nem sikerült betölteni a fiókokat. Ellenőrizd az API-t, majd próbáld újra.');
        this.loading.set(false);
      },
    });
  }

  edit(account: Account): void {
    if (this.loading() || this.saving()) {
      return;
    }
    this.editingId.set(account.id);
    this.name = account.name;
    this.username = account.username;
    this.role = account.role;
    this.error.set('');
    this.success.set('');
  }

  cancelEdit(): void {
    this.editingId.set(null);
    this.name = '';
    this.username = '';
    this.role = 'cashier';
    this.error.set('');
  }

  save(): void {
    if (this.loading() || this.saving()) {
      return;
    }
    const name = this.name.trim();
    const username = this.username.trim();
    if (!name || name.length > 100 || !/^[a-zA-Z0-9._-]{3,40}$/.test(username)) {
      this.error.set('Adj meg nevet és 3–40 karakteres felhasználónevet (angol betű, szám, pont, kötőjel vagy aláhúzás).');
      this.success.set('');
      return;
    }

    const id = this.editingId();
    const data = { name, username, role: this.role };
    const request = id
      ? this.http.put<Account>(`${this.apiUrl}/${encodeURIComponent(id)}`, data)
      : this.http.post<Account>(this.apiUrl, data);
    this.error.set('');
    this.success.set('');
    this.saving.set(true);
    request.subscribe({
      next: (account) => {
        if (id) {
          this.accounts.update((accounts) => accounts.map((item) => item.id === id ? account : item));
        } else {
          this.accounts.update((accounts) => [...accounts, account]);
        }
        this.cancelEdit();
        this.success.set(id ? 'A fiók módosítása sikerült.' : 'A fiók létrehozása sikerült.');
        this.saving.set(false);
      },
      error: (error: HttpErrorResponse) => {
        this.error.set(error.status === 409
          ? 'Ez a felhasználónév már foglalt.'
          : 'Nem sikerült menteni a fiókot. Ellenőrizd az adatokat és az API-t.');
        this.saving.set(false);
      },
    });
  }

  toggleActive(account: Account): void {
    if (this.loading() || this.saving()) {
      return;
    }
    this.error.set('');
    this.success.set('');
    this.saving.set(true);
    this.http.patch<Account>(`${this.apiUrl}/${encodeURIComponent(account.id)}/active`, {
      active: !account.active,
    }).subscribe({
      next: (updated) => {
        this.accounts.update((accounts) =>
          accounts.map((item) => item.id === updated.id ? updated : item),
        );
        this.success.set(updated.active ? 'A fiók újra aktív.' : 'A fiók inaktiválva.');
        this.saving.set(false);
      },
      error: () => {
        this.error.set('Nem sikerült módosítani a fiók állapotát. Próbáld újra.');
        this.saving.set(false);
      },
    });
  }

  setPasswordTarget(account: Account): void {
    this.passwordAccount.set(account);
    this.password = '';
    this.error.set('');
    this.success.set('');
  }

  cancelPassword(): void {
    this.passwordAccount.set(null);
    this.password = '';
    this.error.set('');
  }

  savePassword(): void {
    const account = this.passwordAccount();
    if (!account || this.loading() || this.saving()) return;
    if (this.password.length < 12 || new TextEncoder().encode(this.password).length > 256) {
      this.error.set('A jelszó legalább 12 karakter, legfeljebb 256 UTF-8 bájt legyen.');
      return;
    }
    this.error.set('');
    this.success.set('');
    this.saving.set(true);
    this.http.put<{ signedOut: boolean }>(
      `${this.apiUrl}/${encodeURIComponent(account.id)}/password`,
      { password: this.password },
    ).subscribe({
      next: ({ signedOut }) => {
        this.cancelPassword();
        this.saving.set(false);
        if (signedOut) {
          void this.router.navigate(['/login/admin']);
        } else {
          this.success.set('A jelszó beállítva. A fiók korábbi bejelentkezései megszűntek.');
        }
      },
      error: () => {
        this.password = '';
        this.error.set('Nem sikerült beállítani a jelszót. Próbáld újra.');
        this.saving.set(false);
      },
    });
  }
}
