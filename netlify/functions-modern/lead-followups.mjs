import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/lead-followups.js';

export default withLambda(legacy.handler);
