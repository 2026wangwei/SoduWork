'use strict';

// Run in the independent application's server, after business authorization.
// The application chooses whether to submit this one business operation.
const { connect } = require('./index.cjs');

function shippingService(file, python) {
  const orders = connect({
    provider: 'sqlite',
    env: { SQLITE_PATH: file },
  }, python === undefined ? {} : { python });

  return {
    async submit(orderId, decision) {
      if (decision === 'cancel') return { saved: false };
      if (decision !== 'save' || !Number.isSafeInteger(orderId) || orderId < 1) throw Error('Invalid submission');
      const tx = await orders.begin();
      try {
        await tx.call('database_change', {
          operation: 'update', table: 'orders', where: { id: orderId }, values: { status: 'shipped' },
        });
        await tx.commit();
        return { saved: true };
      } finally {
        await tx.rollback(); // Safe after commit. Releases an unfinished transaction on error.
      }
    },
  };
}

module.exports = { shippingService };

// Local demonstration only. The fixture location comes from example.py.
if (require.main === module) {
  const [file, python, decision] = process.argv.slice(2);
  shippingService(file, python).submit(42, decision)
    .then(value => console.log(JSON.stringify(value)))
    .catch(() => { console.error('Check the order before retrying.'); process.exitCode = 1; });
}
