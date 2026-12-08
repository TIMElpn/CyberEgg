const chinaDay = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export function day(value: string | Date) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "官方未注明";
  return typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) ? value : chinaDay.format(date);
}
