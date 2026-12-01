import { HttpClient } from '@angular/common/http';
import { Component, OnInit, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

interface Movie {
  id: string;
  title: string;
  genre: string;
  durationMinutes: number;
  releaseYear: number;
  posterUrl: string | null;
  isActive: boolean;
}

@Component({
  imports: [RouterLink],
  selector: 'app-user',
  styleUrl: './user.css',
  templateUrl: './user.html',
})
export class User implements OnInit {
  private readonly http = inject(HttpClient);

  readonly movies = signal<Movie[]>([]);
  readonly isLoading = signal(true);
  readonly errorMessage = signal('');

  ngOnInit(): void {
    this.http.get<Movie[]>('http://localhost:3000/movies').subscribe({
      next: (movies) => {
        this.movies.set(movies.filter((movie) => movie.isActive));
        this.isLoading.set(false);
      },
      error: () => {
        this.errorMessage.set(
          'Nem sikerült betölteni a filmeket. Ellenőrizd, hogy a JSON Server fut-e a http://localhost:3000 címen.',
        );
        this.isLoading.set(false);
      },
    });
  }
}
