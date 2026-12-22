import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/sms-recovery.js';

export default withLambda(legacy.handler);
