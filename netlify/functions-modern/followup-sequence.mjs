import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/followup-sequence.js';

export default withLambda(legacy.handler);
