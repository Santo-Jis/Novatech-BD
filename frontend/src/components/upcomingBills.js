// আগামী `days` দিনে যে নিয়মিত খরচ বকেয়া হিসেবে উঠবে (এখনো ওঠেনি)। তারিখ 'YYYY-MM-DD'।
export const addDays = (ymd, n) => new Date(Date.parse(ymd) + n * 86400000).toISOString().slice(0, 10)

export function upcomingBills(templates, today, days = 7) {
  const out = []
  for (const t of templates) {
    if (!t.is_active) continue
    for (let i = 0; i <= days; i++) {
      const d = addDays(today, i)
      const month = d.slice(0, 7)
      if (Number(d.slice(8)) !== Number(t.day_of_month)) continue
      if (d < String(t.start_date).slice(0, 10)) continue
      if (t.end_date && d > String(t.end_date).slice(0, 10)) continue
      if ((t.skip_months || []).includes(month)) continue
      if (String(t.last_generated_date || '').slice(0, 7) === month) continue
      out.push({ expense_type: t.expense_type, amount: Number(t.amount), date: d })
    }
  }
  return out
}
