import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/demo-line-check.js';

export default withLambda(legacy.handler);
