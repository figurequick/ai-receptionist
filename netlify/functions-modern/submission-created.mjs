import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/submission-created.js';

export default withLambda(legacy.handler);
