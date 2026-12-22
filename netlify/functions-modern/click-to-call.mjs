import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/click-to-call.js';

export default withLambda(legacy.handler);
