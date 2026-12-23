import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/sms-status.js';

export default withLambda(legacy.handler);
