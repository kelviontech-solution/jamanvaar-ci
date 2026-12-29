// Interactive owner-operated OTP/session check; preserves earlier release evidence.
const path=require('path');
process.env.JAMANVAAR_LIVE_AUTH_REPORT=path.resolve(__dirname,'../../docs/reports/owner-login-deployment-2026-12-29/post-deployment-auth.json');
require('./security-readiness-live-auth.cjs');
