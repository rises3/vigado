import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { Login } from './login';

@Component({ template: '' })
class Destination {}

describe('Login', () => {
  it('submits the selected area and reports invalid credentials', async () => {
    await TestBed.configureTestingModule({
      imports: [Login],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([{ path: 'employee', component: Destination }]),
        { provide: ActivatedRoute, useValue: { snapshot: { data: { area: 'employee' }, queryParamMap: convertToParamMap({}) } } },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(Login);
    const http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    fixture.componentInstance.username = ' cashier ';
    fixture.componentInstance.password = 'incorrect-password';
    fixture.componentInstance.login();
    const request = http.expectOne('http://localhost:3000/auth/login');
    expect(request.request.body).toEqual({ username: 'cashier', password: 'incorrect-password', area: 'employee' });
    request.flush({}, { status: 401, statusText: 'Unauthorized' });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('Hibás');
    expect(fixture.componentInstance.password).toBe('');
    http.verify();
  });
});
