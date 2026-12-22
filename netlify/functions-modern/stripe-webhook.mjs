import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/stripe-webhook.js';

export default withLambda(legacy.handler);
