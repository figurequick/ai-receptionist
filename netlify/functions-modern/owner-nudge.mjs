import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/owner-nudge.js';

export default withLambda(legacy.handler);
