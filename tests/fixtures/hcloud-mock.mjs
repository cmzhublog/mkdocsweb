#!/usr/bin/env node
// Disposable runtime test binary. No cloud endpoint is contacted.
const args = process.argv.slice(2);
if (args[0] === 'configure') {
  process.exit(0);
}
if (args[0] === 'version' || args[0] === '--version') {
  console.log('KooCLI 7.3.12');
  process.exit(0);
}
if (args[0] !== 'BSS') {
  console.log('{}');
  process.exit(0);
}
if (
  ![
    'ShowCustomerMonthlySum',
    'ListCustomerselfResourceRecordDetails',
    'ListCustomerBillsFeeRecords',
    'ListCustomerselfResourceRecords',
  ].includes(args[1])
)
  process.exit(2);
const profile = args.find((s) => s.startsWith('--cli-profile='))?.split('=')[1];
const limit = Number(args.find((s) => s.startsWith('--limit='))?.split('=')[1] || 10);
console.log(
  JSON.stringify({
    bill_sums: [
      {
        service_type_name: profile,
        consume_amount: '0.1',
        note: limit > 1 ? 'x'.repeat(60000) : 'complete',
      },
    ],
    total_count: 1,
    currency: 'CNY',
  }),
);
