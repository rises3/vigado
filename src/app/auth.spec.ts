import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRouteSnapshot, provideRouter, Router, RouterStateSnapshot } from '@angular/router';
import { isObservable } from 'rxjs';
import { authGuard, credentialsInterceptor } from './auth';

describe('authGuard', () => {
  let http: HttpTestingController;
  let router: Router;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptors([credentialsInterceptor])),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    router = TestBed.inject(Router);
  });

  afterEach(() => http.verify());

  function check(area: 'admin' | 'employee', session: { role: string; name: string } | null) {
    const route = new ActivatedRouteSnapshot();
    route.data = { area };
    const result = TestBed.runInInjectionContext(() => authGuard(route, {} as RouterStateSnapshot));
    if (!isObservable(result)) throw new Error('Expected asynchronous guard');
    let destination: unknown;
    result.subscribe((value) => destination = value);
    const request = http.expectOne('http://localhost:3000/auth/session');
    expect(request.request.withCredentials).toBe(true);
    if (session) request.flush(session);
    else request.flush({}, { status: 401, statusText: 'Unauthorized' });
    return destination;
  }

  it('redirects unauthenticated users to the appropriate login', () => {
    expect(router.serializeUrl(check('admin', null) as ReturnType<Router['createUrlTree']>)).toBe('/login/admin');
    expect(router.serializeUrl(check('employee', null) as ReturnType<Router['createUrlTree']>)).toBe('/login/employee');
  });

  it('allows admins on both pages but rejects cashier access to admin', () => {
    expect(check('admin', { name: 'Admin', role: 'admin' })).toBe(true);
    expect(check('employee', { name: 'Admin', role: 'admin' })).toBe(true);
    expect(check('employee', { name: 'Cashier', role: 'cashier' })).toBe(true);
    expect(router.serializeUrl(check('admin', { name: 'Cashier', role: 'cashier' }) as ReturnType<Router['createUrlTree']>))
      .toBe('/login/admin?reason=forbidden');
  });
});
