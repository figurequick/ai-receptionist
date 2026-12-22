import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/call-reconcile.js';

export default withLambda(legacy.handler);
