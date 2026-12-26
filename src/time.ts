const ZONE = 'Asia/Tokyo';
const clockFormat = new Intl.DateTimeFormat('ja-JP', { timeZone: ZONE, hour: '2-digit', minute: '2-digit' });
const dayFormat = new Intl.DateTimeFormat('ja-JP', { timeZone: ZONE, month: 'numeric', day: 'numeric' });
const monthFormat = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, month: '2-digit' });
const fullFormat = new Intl.DateTimeFormat('ja-JP', {
  timeZone: ZONE, month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit',
});

/** 日本時間の月。01 から 12。 */
export const monthOf = (at: number): string => monthFormat.format(at).slice(0, 2);

export const clock = (at: number): string => clockFormat.format(at);
export const fullClock = (at: number): string => fullFormat.format(at);

/** 予測の時刻だけは future を true にして「72分後」のように書く。提供元の時計のずれは「たった今」とする。 */
export function elapsed(at: number, now: number, future = false): string {
  const seconds = Math.round((now - at) / 1000);
  if (future && seconds < -59) return `${Math.round(-seconds / 60)}分後`;
  if (seconds < 60) return 'たった今';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}分前`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours}時間前` : `${Math.floor(hours / 24)}日前`;
}

/** 例：「21:13（3分前）」。日本時間で日付が違うときは日付も付ける。 */
export function stamp(at: number, now: number, future = false): string {
  const sameDay = dayFormat.format(at) === dayFormat.format(now);
  return `${sameDay ? '' : `${dayFormat.format(at)} `}${clock(at)}（${elapsed(at, now, future)}）`;
}

/** 例：「21:13」。日本時間で今日と日付が違うときは「12/24 21:13」。 */
export const moment = (at: number, now: number): string => `${dayFormat.format(at) === dayFormat.format(now) ? '' : `${dayFormat.format(at)} `}${clock(at)}`;
/** 例：「12/24 23:50〜12/25 0:10」 */
export const span = (from: number, to: number, now: number): string => `${moment(from, now)}〜${dayFormat.format(from) === dayFormat.format(to) ? clock(to) : moment(to, now)}`;

/** 太陽が真上にある地点（度）。NOAA の略算式。 */
export function subsolarPoint(at: number): { lat: number; lon: number } {
  const rad = Math.PI / 180;
  const days = at / 86_400_000 + 2_440_587.5 - 2_451_545;
  const mean = (357.529 + 0.98560028 * days) * rad;
  const meanLon = 280.459 + 0.98564736 * days;
  const lambda = (meanLon + 1.915 * Math.sin(mean) + 0.02 * Math.sin(2 * mean)) * rad;
  const tilt = (23.439 - 0.00000036 * days) * rad;
  const lat = Math.asin(Math.sin(tilt) * Math.sin(lambda)) / rad;
  const ascension = Math.atan2(Math.cos(tilt) * Math.sin(lambda), Math.cos(lambda)) / rad;
  const sidereal = 280.46061837 + 360.98564736629 * days;
  const lon = ((((ascension - sidereal) % 360) + 540) % 360) - 180;
  return { lat, lon };
}
