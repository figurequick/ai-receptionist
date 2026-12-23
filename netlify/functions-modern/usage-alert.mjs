import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/usage-alert.js';

export default withLambda(legacy.handler);
