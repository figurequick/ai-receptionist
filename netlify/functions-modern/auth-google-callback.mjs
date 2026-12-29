import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/auth-google-callback.js';

export default withLambda(legacy.handler);
