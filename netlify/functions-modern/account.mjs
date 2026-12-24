import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/account.js';

export default withLambda(legacy.handler);
