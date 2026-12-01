import { Routes } from '@angular/router';
import { Homepage } from './homepage/homepage';
import { User } from './user/user';
import { Employee } from './employee/employee';
import { Admin } from './admin/admin';
import { SeatSelection } from './seat-selection/seat-selection';
import { authGuard } from './auth';
import { Login } from './login/login';

export const routes: Routes = [
  { path: '', redirectTo: 'homepage', pathMatch: 'full' },
  { path: 'homepage', component: Homepage },
  { path: 'user', component: User },
  { path: 'login/admin', component: Login, data: { area: 'admin' } },
  { path: 'login/employee', component: Login, data: { area: 'employee' } },
  { path: 'employee', component: Employee, canActivate: [authGuard], data: { area: 'employee' } },
  { path: 'admin', component: Admin, canActivate: [authGuard], data: { area: 'admin' } },
  { path: 'seats', component: SeatSelection },
];