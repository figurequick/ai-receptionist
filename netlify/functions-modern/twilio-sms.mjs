import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/twilio-sms.js';

export default withLambda(legacy.handler);
