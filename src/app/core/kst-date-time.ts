/** User-facing absolute time; stored/API timestamps and elapsed durations stay unchanged. */
const kstFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

export function formatKstDateTime(value: unknown): string {
  const time = value instanceof Date ? value.getTime()
    : typeof value === 'number' ? value
    : typeof value === 'string' && /(?:Z|[+-]\d{2}:?\d{2}|GMT|UTC)$/i.test(value.trim()) ? Date.parse(value) : NaN;
  if (!Number.isFinite(time) || !Number.isFinite(new Date(time).getTime())) return '—';
  const parts: Record<string, string> = Object.fromEntries(
    kstFormatter.formatToParts(time).map(part => [part.type, part.value]),
  );
  return `${parts['year']}-${parts['month']}-${parts['day']} ${parts['hour']}:${parts['minute']}:${parts['second']} KST`;
}
