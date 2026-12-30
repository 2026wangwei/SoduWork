// Explicit operator command only. Do not print the input, the page, any
// redirect or the browser error, even when verification cannot complete.
import { verifyLoginBoundary } from './lab.mjs';

const controller = new AbortController();
const stop = () => controller.abort();
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
const deadline = setTimeout(stop, 30000);
try {
  const evidence = await verifyLoginBoundary(process.env.SW_VERIFY_LOGIN_PAGE, controller.signal);
  console.log(JSON.stringify(evidence));
} catch (error) {
  const reason = ['INVALID_LOGIN_PAGE', 'LOGIN_UNAVAILABLE', 'UNVERIFIED_BOUNDARY'].includes(error.message)
    ? error.message : 'INCONCLUSIVE';
  console.error(JSON.stringify({ reason }));
  process.exitCode = 1;
} finally {
  clearTimeout(deadline);
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
}
