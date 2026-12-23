import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/followup-partials.js';

export default withLambda(legacy.handler);
