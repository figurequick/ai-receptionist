import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/outreach-sms.js';

export default withLambda(legacy.handler);
