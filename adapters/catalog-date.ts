// The query host provides the calendar date. The comparison layer stays deterministic.
const civilDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});
export function catalogDate(now = new Date()) { return civilDate.format(now); }
