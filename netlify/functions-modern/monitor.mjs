import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/monitor.js';

export default withLambda(legacy.handler);
