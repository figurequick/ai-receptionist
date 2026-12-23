import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/client-admin.js';

export default withLambda(legacy.handler);
