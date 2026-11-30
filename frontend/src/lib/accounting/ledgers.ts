// Ledger names used in the accounting exports. The defaults are generic
// chart-of-accounts names; an agency whose Tally or Busy company uses other
// names overrides the entries it needs. Pure: no React, no network.

export interface LedgerNames {
  /** Account the expense was paid from or the payroll cash-out is booked against. */
  paymentAccount: string
  /** Expense ledger per category. Categories not listed fall back to "Agency expenses - <category>". */
  expenseByCategory: Record<string, string>
  driverSalary: string
  driverPayable: string
  driverAdvances: string
  driverDeductions: string
  driverShortfall: string
}

export const DEFAULT_LEDGER_NAMES: LedgerNames = {
  paymentAccount: 'Cash',
  expenseByCategory: {
    fuel: 'Fuel expense',
    toll: 'Toll expense',
    maintenance: 'Vehicle maintenance',
    driver_allowance: 'Driver allowance',
    insurance: 'Vehicle insurance',
    permit: 'Permits and fees',
    other: 'Other expenses',
  },
  driverSalary: 'Driver salary expense',
  driverPayable: 'Driver payable',
  driverAdvances: 'Driver advances',
  driverDeductions: 'Driver deductions',
  driverShortfall: 'Driver shortfall receivable',
}

export function expenseLedgerName(names: LedgerNames, category: string): string {
  return names.expenseByCategory[category]?.trim() || `Agency expenses - ${category}`
}
