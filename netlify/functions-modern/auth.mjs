import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/auth.js';

export default withLambda(legacy.handler);
