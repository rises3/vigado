import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Logout } from '../logout';

@Component({
  imports: [RouterLink, Logout],
  selector: 'app-employee',
  styleUrl: './employee.css',
  templateUrl: './employee.html',
})
export class Employee {}
