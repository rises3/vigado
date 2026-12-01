import { HttpClient, HttpInterceptorFn } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { catchError, map, of } from 'rxjs';

export interface AuthSession {
  name: string;
  role: 'admin' | 'cashier';
}

@Injectable({ providedIn: 'root' })
export class Auth {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = 'http://localhost:3000/auth';

  session() {
    return this.http.get<AuthSession>(`${this.apiUrl}/session`);
  }

  login(username: string, password: string, area: 'admin' | 'employee') {
    return this.http.post<AuthSession>(`${this.apiUrl}/login`, { username, password, area });
  }

  logout() {
    return this.http.post<void>(`${this.apiUrl}/logout`, {});
  }
}

export const credentialsInterceptor: HttpInterceptorFn = (req, next) =>
  next(req.url.startsWith('http://localhost:3000/') ? req.clone({ withCredentials: true }) : req);

export const authGuard: CanActivateFn = (route) => {
  const auth = inject(Auth);
  const router = inject(Router);
  const area: 'admin' | 'employee' = route.data['area'];
  return auth.session().pipe(
    map((session) => area === 'admin' && session.role !== 'admin'
      ? router.createUrlTree(['/login', area], { queryParams: { reason: 'forbidden' } })
      : true),
    catchError((error: { status?: number }) =>
      of(router.createUrlTree(['/login', area], {
        queryParams: error.status === 401 ? {} : { reason: 'unavailable' },
      })),
    ),
  );
};
