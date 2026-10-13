import { inject } from '@angular/core';
import { Router, type CanActivateFn } from '@angular/router';
import { PerspectiveService } from './perspective.service';

// Backend authorization remains authoritative for every request.
export const consoleAdminGuard: CanActivateFn = () =>
  inject(PerspectiveService).isAdmin() ? true : inject(Router).parseUrl('/');
