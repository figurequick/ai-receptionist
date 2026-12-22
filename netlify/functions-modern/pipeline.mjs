import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/pipeline.js';

export default withLambda(legacy.handler);
