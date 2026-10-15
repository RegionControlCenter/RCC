import { Pipe, PipeTransform } from '@angular/core';
import { formatKstDateTime } from './kst-date-time';

@Pipe({ name: 'kstDateTime', standalone: true, pure: true })
export class KstDateTimePipe implements PipeTransform {
  transform(value: unknown): string { return formatKstDateTime(value); }
}
