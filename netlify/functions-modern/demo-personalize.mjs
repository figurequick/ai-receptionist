import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/demo-personalize.js';

export default withLambda(legacy.handler);
