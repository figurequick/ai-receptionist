import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/alert-escalation.js';

export default withLambda(legacy.handler);
