// Work with the shop's date as an ISO day. UTC day arithmetic keeps weekend
// boundaries independent of the browser's time zone and daylight saving.
export function shopDate(now = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', {timeZone:'America/New_York'}).format(now);
}

export function nextBusinessDay(today) {
  const date = new Date(today);
  do {
    date.setUTCDate(date.getUTCDate() + 1);
  } while (date.getUTCDay() === 0 || date.getUTCDay() === 6);
  return date.toISOString().slice(0,10);
}

// A request before Monday (e.g. Saturday pickup) still needs rush review.
export function shopRushDays(today, needed, standardDays) {
  if (!needed || needed > nextBusinessDay(today)) return 0;
  return needed <= today ? standardDays : Math.max(1, standardDays - 1);
}
