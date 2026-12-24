import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/jobber-oauth.js';

export default withLambda(legacy.handler);
