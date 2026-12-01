import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Accounts } from './accounts';

describe('Accounts', () => {
  let fixture: ComponentFixture<Accounts>;
  let component: Accounts;
  let http: HttpTestingController;
  const url = 'http://localhost:3000/admin/accounts';
  const account = { id: 'one', name: 'Teszt Elek', username: 'elek', role: 'cashier' as const, active: true };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Accounts],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    fixture = TestBed.createComponent(Accounts);
    component = fixture.componentInstance;
    http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    http.expectOne(url).flush([account]);
    fixture.detectChanges();
  });

  afterEach(() => http.verify());

  it('creates an administrator and reports duplicate names without clearing the form', () => {
    component.name = ' Példa ';
    component.username = ' Admin ';
    component.role = 'admin';
    component.save();
    const request = http.expectOne(url);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ name: 'Példa', username: 'Admin', role: 'admin' });
    request.flush({}, { status: 409, statusText: 'Conflict' });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('már foglalt');
    expect(component.username).toBe(' Admin ');

    component.save();
    http.expectOne(url).flush({ id: 'two', name: 'Példa', username: 'Admin', role: 'admin', active: true });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.account-table').textContent).toContain('Adminisztrátor');
    expect(component.username).toBe('');
  });

  it('edits an account and toggles activation without discarding its details', () => {
    component.edit(account);
    component.name = 'Új név';
    component.role = 'admin';
    component.save();
    const update = http.expectOne(`${url}/one`);
    expect(update.request.method).toBe('PUT');
    expect(update.request.body).toEqual({ name: 'Új név', username: 'elek', role: 'admin' });
    const updated = { ...account, name: 'Új név', role: 'admin' as const };
    update.flush(updated);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.account-table').textContent).toContain('Új név');

    component.toggleActive(updated);
    const deactivate = http.expectOne(`${url}/one/active`);
    expect(deactivate.request.body).toEqual({ active: false });
    deactivate.flush({ ...updated, active: false });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.account-table').textContent).toContain('Inaktív');
    component.toggleActive({ ...updated, active: false });
    const activate = http.expectOne(`${url}/one/active`);
    expect(activate.request.body).toEqual({ active: true });
    activate.flush(updated);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.account-table').textContent).toContain('Aktív');
  });

  it('reports invalid input and load failures and allows retrying', () => {
    component.name = ' ';
    component.username = 'a';
    component.save();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('Adj meg nevet');
    component.loadAccounts();
    http.expectOne(url).flush({}, { status: 500, statusText: 'Server Error' });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Nem sikerült betölteni');
    component.loadAccounts();
    http.expectOne(url).flush([]);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Még nincs létrehozott fiók');
  });

  it('sets passwords without storing or displaying them after success', () => {
    component.setPasswordTarget(account);
    component.password = 'long-test-password';
    component.savePassword();
    const request = http.expectOne(`${url}/one/password`);
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toEqual({ password: 'long-test-password' });
    request.flush({ signedOut: false });
    fixture.detectChanges();
    expect(component.password).toBe('');
    expect(fixture.nativeElement.textContent).toContain('jelszó beállítva');
    expect(fixture.nativeElement.textContent).not.toContain('long-test-password');
  });
});
