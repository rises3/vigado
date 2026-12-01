import { HttpClient } from '@angular/common/http';
import { Component, inject, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

@Component({
  imports: [RouterLink],
  selector: 'app-admin',
  styleUrl: './admin.css',
  templateUrl: './admin.html',
})
export class Admin implements OnInit {
  private readonly http = inject(HttpClient);

  readonly ticketPriceHuf = signal<number | null>(null);
  readonly priceInput = signal('');
  readonly isLoading = signal(true);
  readonly isSaving = signal(false);
  readonly errorMessage = signal('');
  readonly successMessage = signal('');

  ngOnInit(): void {
    this.http.get<{ ticketPriceHuf: number }>('http://localhost:3000/settings').subscribe({
      next: (settings) => {
        this.ticketPriceHuf.set(settings.ticketPriceHuf);
        this.priceInput.set(String(settings.ticketPriceHuf));
        this.isLoading.set(false);
      },
      error: () => {
        this.errorMessage.set('Nem sikerült betölteni az árat. Ellenőrizd, hogy fut-e az API.');
        this.isLoading.set(false);
      },
    });
  }

  updatePriceInput(event: Event): void {
    if (event.target instanceof HTMLInputElement) {
      this.priceInput.set(event.target.value);
    }
  }

  savePrice(): void {
    const ticketPriceHuf = Number(this.priceInput());
    if (!Number.isSafeInteger(ticketPriceHuf) || ticketPriceHuf < 1 || ticketPriceHuf > 1000000) {
      this.errorMessage.set('Az ár 1 és 1 000 000 Ft közötti egész szám legyen.');
      this.successMessage.set('');
      return;
    }

    this.errorMessage.set('');
    this.successMessage.set('');
    this.isSaving.set(true);
    this.http
      .put<{ ticketPriceHuf: number }>('http://localhost:3000/settings/ticket-price', {
        ticketPriceHuf,
      })
      .subscribe({
        next: (settings) => {
          this.ticketPriceHuf.set(settings.ticketPriceHuf);
          this.priceInput.set(String(settings.ticketPriceHuf));
          this.successMessage.set('A jegyár mentése sikerült.');
          this.isSaving.set(false);
        },
        error: () => {
          this.errorMessage.set('Nem sikerült elmenteni az árat. Próbáld újra.');
          this.isSaving.set(false);
        },
      });
  }
}
