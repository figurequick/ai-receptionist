import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/review-requests.js';

export default withLambda(legacy.handler);
