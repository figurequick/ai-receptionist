import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/ops-watchdog.js';

export default withLambda(legacy.handler);
