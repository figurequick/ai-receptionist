import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/lead-outcome.js';

export default withLambda(legacy.handler);
