import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/owner-ack.js';

export default withLambda(legacy.handler);
