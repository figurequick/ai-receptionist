import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/plan-draft-background.js';

export default withLambda(legacy.handler);
