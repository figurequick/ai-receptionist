import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/terms-accept.js';

export default withLambda(legacy.handler);
