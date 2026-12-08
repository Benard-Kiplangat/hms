const KENYA_TIME_ZONE = "Africa/Nairobi";
const KENYA_DATE_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: KENYA_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function getKenyanDateKey(date = new Date()) {
  const parts = KENYA_DATE_FORMATTER.formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function getKenyanDayRange(dateKey) {
  const start = new Date(`${dateKey}T00:00:00.000+03:00`);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return {
    start: start.toISOString(),
    end: end.toISOString(),
  };
}

export function getTicketReportingTimestamp(ticketId, actualDate = new Date()) {
  const actualTime = actualDate.getTime();
  const ticketStartTime = Date.parse(ticketId || "");
  if (!Number.isFinite(actualTime)) throw new TypeError("actualDate must be valid");
  if (!Number.isFinite(ticketStartTime)) return actualDate.toISOString();

  const ticketDate = getKenyanDateKey(new Date(ticketStartTime));
  const actualDateKey = getKenyanDateKey(actualDate);
  if (actualDateKey <= ticketDate) return actualDate.toISOString();

  const { end } = getKenyanDayRange(ticketDate);
  return new Date(Date.parse(end) - 60_000).toISOString();
}
