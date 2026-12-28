import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/setup-autofill.js';

export default withLambda(legacy.handler);
